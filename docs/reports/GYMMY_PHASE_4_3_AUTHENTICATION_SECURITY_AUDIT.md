# GYMMY — Phase 4.3 Complete Authentication Lifecycle Security Audit

| Field             | Value                                                                                                                                                                                        |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope             | Full Authentication Lifecycle (Login, Register, Setup, Invitations, Verify/Resend, Forgot/Reset, Change Password, Refresh Rotation, Logout, RBAC, CORS, CSRF, Rate Limits, Headers, Logging) |
| Audit Method      | Source-code inspection + automated Vitest security & UI integration suites (not an external penetration test)                                                                                |
| Production Impact | Zero production DB mutations, zero Super Admin resets, zero secret rotations, zero deploys                                                                                                   |

---

## 1. Lifecycle Verification Matrix

| Area                          | Control Audited                                                                                                                                                                                                                                                        | Evidence / Status                                                                                                                                    |
| :---------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Account Lifecycle**         | Registration forces `role: 'member'`, `accountStatus: 'pending_verification'`; `/auth/initial-setup` permanently locked after first Super Admin (`unique_single_super_admin_role`); existing active admins/Super Admin preserved                                       | Verified (`tests/auth.security.test.ts`, `tests/super-admin-web-setup.security.test.ts`, `tests/phase42-verification-and-recovery.security.test.ts`) |
| **Email Verification**        | 32-byte CSPRNG tokens stored only as domain-separated HMAC-SHA256 (`email-verify:v1:`); atomic `findOneAndUpdate` blocks concurrency double-spend & replay; `suspended` users rejected `403`; React 19 StrictMode client dedup prevents double-call failures           | Verified (`auth.service.ts`, `phase42-verification-and-recovery.security.test.ts`, `phase42-recovery-ui.test.tsx`)                                   |
| **Resend & Forgot-Password**  | Generic `200` messages; per-account-hash MongoDB hourly limit runs **before** DB user lookup; 60 s cooldown; failed provider sends clear cooldown timestamp so users are never locked out                                                                              | Verified (`auth.service.ts`, `phase42-verification-and-recovery.security.test.ts`)                                                                   |
| **Password Reset & Change**   | Argon2id (`64 MiB`, `t=3`, `p=1`); reset enforces >= 12 chars + common-password rejection + diversity check; atomic token consume + `tokenVersion` `$inc` + `SessionModel.revokeAllForUser` + `RefreshRecoveryModel` cleanup + cookie clear + security notification    | Verified (`authenticateRequest` checks both `user.tokenVersion === claims.tv` and active `Session`)                                                  |
| **Auth & Authorisation**      | HS256 JWT with `iss`/`aud`/`sub`/`sid`/`tv`; role always loaded from MongoDB on every request (`requireRole` hierarchy prevents privilege escalation); `HttpOnly`, `Secure` (prod), `SameSite=lax` cookies                                                             | Verified (`security.ts`, `admin.security.test.ts`, `auth.security.test.ts`)                                                                          |
| **Refresh Token Rotation**    | Atomic `active -> rotating` CAS, lease expiry recovery, AES-256-GCM AEAD crash recovery bound via AAD, replay family revocation (`REFRESH_TOKEN_REUSED`), post-logout `SESSION_REVOKED`                                                                                | Verified (`tests/refresh-*.test.ts`)                                                                                                                 |
| **CORS & CSRF**               | Strict origin allowlist (`never *`), Origin/Referer validation on unsafe methods, timing-safe double-submit CSRF cookie + `X-CSRF-Token`, canonical `https://gymmy-backend.vercel.app` & dev `http://localhost:3000` verified                                          | Verified (`tests/production-cors-auth.security.test.ts`, `tests/http-security.test.ts`)                                                              |
| **Abuse Prevention**          | Distributed **MongoDB-backed** atomic fixed-window limiter (`rate_limits` collection with TTL index) shared across serverless instances; fails closed with `503 RATE_LIMIT_UNAVAILABLE` if DB unreachable (NO in-memory bypass)                                        | Verified (`tests/rate-limit-concurrency.security.test.ts`, `src/lib/http/rateLimit.ts`)                                                              |
| **Data Protection & Logging** | `select: false` + schema `stripSensitiveUserFields` on `passwordHash`, `bootstrapState`, `emailVerificationTokenHash`, `passwordResetTokenHash`; `LOG_REDACT_PATHS` redacts raw tokens, hashes, headers, cookies, `MONGODB_URI`, and `RESEND_API_KEY`                  | Verified (`logger.ts`, `user.model.ts`, `phase42-verification-and-recovery.security.test.ts`)                                                        |
| **Security Headers**          | `next.config.ts` applies CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), HSTS (`max-age=63072000; includeSubDomains; preload` in prod), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` | Verified (`next.config.ts`, `tests/http-security.test.ts`)                                                                                           |

---

## 2. Vulnerabilities / Edge Cases Found & Remediated During Cycle

1. **Duplicate Resend/Verify Cooldown Burn on Email Outage (Medium — Remediated):**
   - _Finding:_ Persisting `emailVerificationSentAt` / `passwordResetSentAt` before calling Resend would lock a user behind the 60 s cooldown if Resend rejected/timed out transiently.
   - _Fix:_ Clear `emailVerificationSentAt` / `passwordResetSentAt` (and undelivered resend/reset token hash) cleanly when `delivery.configured && !delivery.accepted`, plus record `AUTH_*_EMAIL_FAILED` audit event.
2. **Per-Account Rate Limit Enumeration Side-Channel (Medium — Remediated):**
   - _Finding:_ Running per-account rate limiting _after_ checking whether an email exists lets attackers detect registered addresses by observing `429` vs perpetual `200`.
   - _Fix:_ Compute `hashAccountIdentifier(normalizedEmail, REFRESH_TOKEN_SECRET)` and call `enforceRateLimit` **before** querying MongoDB in both `resendVerification` and `forgotPassword`.
3. **React 19 StrictMode One-Time Token Burn on `/admin/verify-email` (Low/UX-Security — Remediated):**
   - _Finding:_ With `reactStrictMode: true`, double-invoked `useEffect` on `/admin/verify-email?token=...` would fire two `POST /verify-email` calls, causing the second call to fail with `INVALID_OR_EXPIRED_VERIFICATION_TOKEN` after the first call already consumed the token.
   - _Fix:_ Deduplicate in-flight/settled verification promises per token in `src/lib/auth/verifyEmailDedup.ts`.
4. **Expired `emailVerificationTokenHash` / `passwordResetTokenHash` Index Collisions on Existing Users (High Prevented):**
   - _Finding:_ Standard `unique: true` on nullable fields causes `E11000` duplicate key errors across users whose token field is `null`.
   - _Fix:_ Declared partial unique indexes with `partialFilterExpression: { <field>: { $type: 'string' } }` and no TTL index on `users`.

---

## 3. Remaining Risks & Documented Limitations

1. **Synchronous Outbound Email Response Timing (Low — Accepted Tradeoff):** Resend API latency (`~100-350 ms`) occurs before HTTP `200` on valid `forgot-password` / `resend-verification` requests so failed sends can cleanly roll back cooldowns in serverless execution without holding open background lambdas. Future iteration could adopt a durable queue (e.g., Mongo outbox worker or Vercel Queues) for constant-time `202 Accepted` dispatch.
2. **Password Policy Split for Legacy Forms (Informational):** Password recovery (`resetPasswordSchema`) enforces `>= 12` characters + common-password checks, whereas existing `register` / `initialSetup` / admin `changePassword` preserve `strongPasswordSchema` (`>= 8` characters) to avoid breaking existing admin forms and regression expectations; consider raising `PASSWORD_MIN_LENGTH` to `12` uniformly in a future planned release.
3. **CSP `unsafe-inline` Scripts (Informational — Pre-existing):** `next.config.ts` permits `'unsafe-inline'` in `script-src`/`style-src` for Next.js App Router hydration compatibility; CSP was intentionally not loosened for `vercel.live`.
4. **No External Penetration Test or Live Resend Production Inbox Test Executed:** Verification relies on code audit, isolated `mongodb-memory-server` tests, Vitest + React Testing Library UI tests, and mocked `fetch` Resend responses.

---

## 4. Final Security Assessment

- **Overall Result:** **PASS (Production-Ready Codebase)** — All Critical and High lifecycle requirements are met with zero regressions (`24/24` suites, `205/205` tests passing).
