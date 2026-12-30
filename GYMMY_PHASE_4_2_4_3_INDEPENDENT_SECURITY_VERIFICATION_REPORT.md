# GYMMY — PHASE 4.2 + PHASE 4.3 INDEPENDENT SECURITY VERIFICATION REPORT

**Project:** GYMMY (`gymmy-backend`)  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Base Commit Inspected:** `12c47cc` (`main`)  
**Production Reference URL:** `https://gymmy-backend.vercel.app`  
**Verification Mode:** Adversarial source-level audit, targeted remediation, isolated in-memory MongoDB + jsdom test verification, and read-only `gymmy_dev` database compatibility inspection

---

## 1. Executive Verdict

**Verdict:** **PASS WITH DOCUMENTED TRADEOFFS AND PRODUCTION VERIFICATION GAPS** (after applying 4 audit-driven remediations and re-running full automated validation).

During this independent adversarial review of the Phase 4.2 (Email Verification & Password Recovery) and Phase 4.3 (Authentication Security) changes built atop commit `12c47cc`, **one Medium-severity concurrency/availability bug** and **three Low / Defense-in-Depth gaps** were identified and fixed in the local workspace:

1. **Medium (`auth.service.ts`):** `resendVerification()` and `forgotPassword()` previously enforced resend cooldowns in application memory before executing `UserModel.updateOne()`, permitting concurrent requests to race, overwrite each other's newly generated token hash, and dispatch multiple emails (rendering the earlier email link invalid). Additionally, Resend delivery failure rollbacks unconditionally cleared the verification/reset token hash to `null`, destroying an existing unconsumed valid token if the user still had one prior to the failed resend. **Remediated** with an atomic MongoDB `findOneAndUpdate` cooldown claim (`returnDocument: 'before'`) and unexpired prior-token restoration on provider failure.
2. **Low (`email.service.ts`):** `sendAdminInvitation()` lacked a Resend `Idempotency-Key`, unlike verification and password-reset dispatches. **Remediated** using a hashed `invite:<sha256_24>` key so raw invitation tokens never leave the application in HTTP retry headers.
3. **Low (`invitation.service.ts`):** `acceptInvitation()` set `emailVerified: true` without populating `emailVerifiedAt: now`. **Remediated** across both transactional and standalone database execution paths.
4. **Low / Defense-in-Depth (`reset-password/page.tsx`, `verify-email/page.tsx`):** URL query tokens (`?token=`) remained visible in browser history/address bar after client-side capture. **Remediated** via `window.history.replaceState(null, '', window.location.pathname)`.

All post-remediation checks passed with **exit code 0**: TypeScript (`tsc --noEmit`), ESLint (`eslint .`), Prettier (`prettier --check .`), the complete Vitest suite (**24/24 test files, 205/205 tests**), and Next.js production build (`next build`).

---

## 2. Verification Scope & Explicit Boundaries

To distinguish verified evidence from code-review conclusions and external runtime dependencies:

- **Verified by execution (local workspace + isolated test DBs):**
  - Token entropy, domain-separated HMAC hashing, constant-time checks where applicable, atomic single-use consumption, replay rejection, and concurrent cooldown claims under `mongodb-memory-server` / `MongoMemoryReplSet`.
  - Complete session revocation (`tokenVersion` increment, `SessionRepository.revokeAllForUser`, `RefreshRecovery` cleanup, and cookie clearing) across `resetPassword` and authenticated `changePassword`.
  - Resend client retry/timeout/429/5xx rollback behavior with mocked `fetch` transport and pino log capture verification.
  - Read-only `gymmy_dev` database compatibility inspection (`dbName: gymmy_dev`, `userCount: 1`, existing active verified `super_admin` intact, existing 5 `users` indexes intact).
  - Full `typecheck`, `lint`, `format:check`, `vitest run` (205 tests), and `next build` (Next.js 16.5.3 Turbopack).
- **Verified by adversarial source inspection:**
  - Route handlers, middleware/proxy pipeline (`src/proxy.ts`), origin validation (`validateOriginHeader`), CSRF verification (`validateCsrfProtection` using `timingSafeEqual`), rate limiting ordering, Zod environment/schema validation (`src/lib/config/env.ts`, `src/lib/validation/auth.validation.ts`), and log redaction configuration (`LOG_REDACT_PATHS`).
- **Not executed / Out of scope in this local verification:**
  - Live outbound Resend inbox delivery and Resend sender-domain (`SPF`/`DKIM`/`DMARC`) DNS checks in production.
  - External black-box penetration testing against `https://gymmy-backend.vercel.app`.
  - Any writes to Vercel environment variables, production MongoDB, or creation of new indexes in `gymmy_dev` (explicitly left read-only).

---

## 3. Domain-by-Domain Adversarial Security Findings

### 3.1 Token Security

| Security Control                | Inspected Mechanism                                                                                                                               | Result   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| CSPRNG entropy                  | 32-byte `randomBytes(32).toString('base64url')` action tokens                                                                                     | Verified |
| Domain separation & storage     | HMAC-SHA256 keyed with `REFRESH_TOKEN_SECRET` using distinct prefixes (`email-verify:v1:`, `password-reset:v1:`, `acct-rl:v1:`, `invite:v1:`)     | Verified |
| Secret isolation                | `REFRESH_TOKEN_SECRET` validated via `env.ts`; never exposed client-side or in responses                                                          | Verified |
| Expiration & atomic consumption | Single-document `findOneAndUpdate` filters on non-expired `$gt: now` and token hash, clearing hash/expiry on match                                | Verified |
| Replay & concurrency protection | Second/concurrent verify or reset call cannot match cleared hash; returns generic invalid/expired error                                           | Verified |
| Raw token hygiene               | Raw tokens excluded from MongoDB documents (`UserModel` stores only `*TokenHash`), excluded from API responses, and covered by `LOG_REDACT_PATHS` | Verified |

### 3.2 Password Recovery

- **Enumeration resistance:** `forgotPassword()` returns a generic `200` message for existing, suspended, unverified, and nonexistent email addresses.
- **Pre-lookup rate limiting:** Per-account-hash hourly quota (`hashAccountIdentifier` -> `acct-rl:v1:` prefix) executes in MongoDB _before_ user lookup so nonexistent vs existing emails traverse rate limiting symmetrically.
- **Password policy (`recoveryPasswordSchema`):** Enforces 12–128 characters (explicitly avoiding bcrypt-style 72-byte truncation and supporting full Argon2id input length), character-class diversity (`>= 4` categories), whitespace rules, and rejection against `COMMON_COMPROMISED_PASSWORDS`.
- **Atomic reset & privilege preservation:** `resetPassword()` atomically consumes the non-expired `passwordResetTokenHash`, stores the new Argon2id hash, increments `tokenVersion`, and does **not** permit `role`, `accountStatus`, or `emailVerified` modification via request payload.

### 3.3 Session Invalidation

Traced end-to-end across `resetPassword()`, authenticated `changePassword()`, `logoutAll()`, and `authenticateRequest()`:

1. `tokenVersion` is atomically incremented on password change/reset.
2. `authenticateRequest()` in `src/lib/http/security.ts` checks `accountStatus === 'active'`, validates `user.tokenVersion === claims.tv`, and verifies an active session via `sessionRepo.findActiveById`. Thus existing JWT access tokens are rejected immediately without waiting for TTL expiry.
3. All refresh sessions for the user are revoked via `revokeAllForUser`, `RefreshRecoveryModel` entries are deleted, and auth cookies are cleared in HTTP responses where applicable.
4. Any subsequent attempt to replay an old refresh token or recovery record is rejected and cannot mint a replacement session.

### 3.4 Email Delivery & Failure Handling

- **Resend integration (`src/services/email.service.ts`):** Validates `EMAIL_FROM` format, applies bounded retries with `Idempotency-Key` headers across verification (`verify-resend:*`), password reset (`pwd-reset:*`), and admin invitations (`invite:*` — added during audit remediation), enforces request timeouts, and logs only safe redacted metadata.
- **Rollback safety (Remediated):** Prior to audit remediation, a transient Resend 5xx/429 failure after generating a new resend token wiped `emailVerificationTokenHash` or `passwordResetTokenHash` to `null`, invalidating an earlier unconsumed email token the user still held. After remediation in `src/services/auth.service.ts`, failed Resend delivery restores an unexpired `previousDoc` token hash/expiry (or `null` when none existed) and resets `sentAt: null` so the user is neither locked out by cooldown nor left with a broken prior link.

### 3.5 Registration & Existing Account Compatibility

- **Registration & verification policy:** New signups normalize email consistently, reject duplicates cleanly, store only hashed verification tokens, and block unverified login without changing existing verified accounts.
- **Existing Super Admin & Admins:** Confirmed unaffected. On `resetPassword()`, existing accounts remain subject only to password/session updates; `role` and `emailVerified` are never downgraded or escalated.
- **Invitations (`src/services/invitation.service.ts`):** Verified invitation acceptance sets both `emailVerified: true` and `emailVerifiedAt: now` consistently across replica-set and standalone DB branches.

### 3.6 Database Safety & Read-Only `gymmy_dev` Verification

- **Schema & index definitions (`src/models/user.model.ts`):** `emailVerificationTokenHash` and `passwordResetTokenHash` use `select: false`, are stripped in `stripSensitiveUserFields`, and are backed by partial unique indexes (`unique_email_verification_token_hash` and `unique_password_reset_token_hash` filtered with `{ $type: 'string' }`).
- **Live read-only `gymmy_dev` inspection result:**
  - Database name confirmed: `gymmy_dev`
  - Existing user count: `1` (`role: 'super_admin'`, `accountStatus: 'active'`, `emailVerified: true`, pre-Phase-4.2 record with `hasVerifiedAt: false`)
  - Existing indexes on `users`: `_id_`, `email_1`, `role_1_accountStatus_1`, `accountStatus_1`, `unique_single_super_admin_role`
  - **Deployment note:** The two new partial unique token-hash indexes (`unique_email_verification_token_hash`, `unique_password_reset_token_hash`) do **not** exist in `gymmy_dev` yet because no writes or `ensure-indexes` runs were executed during this read-only check; they are created idempotently on first cold start (`createCoreIndexes()`) or when running `npm run db:ensure-indexes`. Confirmed safe against the existing `super_admin` document because `{ $type: 'string' }` ignores missing/`null` token hash fields.

### 3.7 Frontend Verification

Reviewed `/admin/login`, `/admin/forgot-password`, `/admin/reset-password`, `/admin/verify-email`, and associated client handlers (`src/lib/api/client.ts`, `src/lib/api/admin.ts`):

- Client-side validation runs before network calls (`recoveryPasswordSchema` / `12`-char minimum displayed clearly on `/admin/reset-password`).
- Token deduplication helper (`verifyEmailDedup.ts`) prevents React StrictMode double-POSTs from self-invalidating a valid one-time verification token.
- Audit remediation added `window.history.replaceState(null, '', window.location.pathname)` in `/admin/reset-password` and `/admin/verify-email` so captured `?token=` parameters are cleared from browser history.
- Generic success messaging is shown on `/admin/forgot-password` and inline verification-resend feedback works cleanly on `/admin/login`, verified in jsdom tests (`tests/phase42-recovery-ui.test.tsx`).

### 3.8 Complete Authentication Regression

Full regression suite confirmed that Phase 4.2/4.3 changes did not regress any prior controls:

- Production/development strict origin allowlist (`validateOriginHeader`), OPTIONS preflight, and `proxy.ts` request-ID propagation (`tests/production-cors-auth.security.test.ts`).
- Double-submit CSRF cookie + header `timingSafeEqual` verification (`tests/csrf-endpoint.security.test.ts`, `tests/http-security.test.ts`).
- Atomic refresh-token rotation, family reuse revocation, AEAD `RefreshRecovery` crash recovery, and logout/suspension race protection (`tests/refresh-rotation.security.test.ts`, `tests/refresh-recovery.security.test.ts`, `tests/refresh-orphan-consistency.security.test.ts`).
- RBAC hierarchy (`super_admin`-only admin invitations, user creation/deletion/role mutations, and last-`super_admin` protection in `tests/admin.security.test.ts`, `tests/invitations.security.test.ts`, `tests/super-admin-web-setup.security.test.ts`).

---

## 4. Confirmed Findings & Remediations Applied

| ID           | Severity     | Location                                                                                                                                                                                                                                 | Issue Found                                                                                                                                                    | Remediation Applied                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUD-4.2-01` | **Medium**   | [`auth.service.ts`](file:///C:/Users/pc/Desktop/gymmy-backend/src/services/auth.service.ts)                                                                                                                                              | Non-atomic resend cooldown check allowed concurrent race overwriting valid token hashes; failed Resend rollback wiped prior valid unconsumed tokens to `null`. | Replaced with atomic `UserModel.findOneAndUpdate` cooldown claim (`returnDocument: 'before'`) and restored unexpired `previousDoc` token hash/expiry on Resend failure in both `resendVerification()` and `forgotPassword()`. Expanded `tests/phase42-verification-and-recovery.security.test.ts` to test prior-token preservation and concurrent cooldown atomicity. |
| `AUD-4.2-02` | **Low**      | [`email.service.ts`](file:///C:/Users/pc/Desktop/gymmy-backend/src/services/email.service.ts)                                                                                                                                            | `sendAdminInvitation()` omitted an `Idempotency-Key` header on outbound Resend requests.                                                                       | Added hashed `idempotencyKey: invite:<sha256_24>` so Resend retry headers cannot leak raw invitation tokens.                                                                                                                                                                                                                                                          |
| `AUD-4.2-03` | **Low**      | [`invitation.service.ts`](file:///C:/Users/pc/Desktop/gymmy-backend/src/services/invitation.service.ts)                                                                                                                                  | `acceptInvitation()` set `emailVerified: true` without setting `emailVerifiedAt: now`.                                                                         | Added `emailVerifiedAt: now` to both transaction and standalone execution paths in `acceptInvitation()`.                                                                                                                                                                                                                                                              |
| `AUD-4.2-04` | **Low**      | [`reset-password/page.tsx`](<file:///C:/Users/pc/Desktop/gymmy-backend/src/app/(auth)/admin/reset-password/page.tsx>), [`verify-email/page.tsx`](<file:///C:/Users/pc/Desktop/gymmy-backend/src/app/(auth)/admin/verify-email/page.tsx>) | Query string `?token=` remained in URL / browser history after component mount captured the token.                                                             | Added `window.history.replaceState(null, '', window.location.pathname)` inside `useEffect` after capturing URL token.                                                                                                                                                                                                                                                 |
| `AUD-4.2-05` | **Coverage** | [`model-indexes.integration.test.ts`](file:///C:/Users/pc/Desktop/gymmy-backend/tests/model-indexes.integration.test.ts)                                                                                                                 | Partial unique indexes for `emailVerificationTokenHash` and `passwordResetTokenHash` were not explicitly asserted in index integration tests.                  | Added assertions for `unique_email_verification_token_hash` and `unique_password_reset_token_hash` with `{ $type: 'string' }` partial filter expressions.                                                                                                                                                                                                             |

---

## 5. Remaining Risks, Design Tradeoffs & Production Assumptions

1. **Low — Synchronous outbound email timing side-channel (`forgot-password` / `resend-verification`):**  
   Waiting synchronously for Resend before returning `200` enables immediate atomic cooldown/token rollback on provider failure without background queues, at the cost of a measurable response-time difference (`~100–350ms` network RTT) for eligible active accounts vs nonexistent accounts. Acceptable tradeoff for current serverless Next.js deployment without external queues; future hardening can move email dispatch onto durable queues if strict constant-time network latency is required.
2. **Informational — Password policy divergence (`8`-char vs `12`-char):**  
   `resetPasswordSchema` enforces `recoveryPasswordSchema` (`12–128` chars + common-password blocklist + diversity), whereas `register`, `initialSetup`, and `changePassword` continue using `strongPasswordSchema` (`8–128` chars) for backwards compatibility with existing non-recovery workflows. Documented deliberately; consider harmonizing all entrypoints to 12+ chars in a future policy update if desired.
3. **Production Deployment Assumptions (Untested Live):**
   - Verified production/staging Resend sender domain (`EMAIL_FROM`), valid `RESEND_API_KEY`, and `FRONTEND_URL` matching `https://gymmy-backend.vercel.app` must be configured before expecting live verification/reset emails to reach external inboxes.
   - `createCoreIndexes()` (or `npm run db:ensure-indexes` on `gymmy_dev`) must run once during startup/deployment to materialize `unique_email_verification_token_hash` and `unique_password_reset_token_hash`.

---

## 6. Post-Remediation Validation Results

All checks below were executed cleanly **after** the final code/test edit (`exit code 0` on every step):

| Command                        | Scope                                                                                                                     | Result     | Exact Details                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------- |
| `npm run format`               | Full workspace Prettier formatting                                                                                        | **Passed** | Exit `0`                                                                   |
| `npm run typecheck`            | `tsc --noEmit` (strict mode)                                                                                              | **Passed** | Exit `0`                                                                   |
| `npm run lint`                 | `eslint .`                                                                                                                | **Passed** | Exit `0`                                                                   |
| `npm run format:check`         | `prettier --check .`                                                                                                      | **Passed** | Exit `0`; all matched files use Prettier code style                        |
| Targeted `npx vitest run`      | `phase42-recovery-ui.test.tsx`, `phase42-verification-and-recovery.security.test.ts`, `model-indexes.integration.test.ts` | **Passed** | **3/3 files**, **21/21 tests passed** (`20.23s`)                           |
| `npm test` (`vitest run`)      | Complete unit, integration, security, and UI test suite                                                                   | **Passed** | **24/24 files**, **205/205 tests passed**, 0 failed, 0 skipped (`100.79s`) |
| `npm run build` (`next build`) | Next.js 16.5.3 (Turbopack) production build + TypeScript + page prerender                                                 | **Passed** | Exit `0`; 14/14 static pages generated, all API routes compiled            |

---

## 7. Scope Compliance Confirmation

- **No Git commits or pushes** were performed (`main` remains at `12c47cc`).
- **No Vercel deployments or environment variable edits** were performed.
- **No production MongoDB writes** or Super Admin resets were executed; `gymmy_dev` was inspected strictly read-only.
- **Pre-existing local files preserved:** `.gitignore` (`M`) and `GYMMY_LOCAL_ENV_SYNC_AND_GITHUB_PUSH_REPORT.md` (`??`) were preserved untouched.
- **No secrets or credentials** appear in logs, code, tests, or this verification report.
