# GYMMY — PHASE 1 / STAGE 4.1

# Secure Authentication Foundation — Implementation Report

**Date:** 2026-12-29  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Stack:** Node.js `v22.20.0`, Express `4.22.3`, TypeScript `5.9.3`, Mongoose `9.13.7` (`mongodb@7.9.1`), Zod `4.6.7`, Vitest `5.1.2`  
**Classification:** **PASS — Ready for Stage 4.2 (Email Verification & Password Recovery)**

---

## 1. Executive Summary

Implemented the Stage 4.1 production-grade authentication foundation in `gymmy-backend`:

- Argon2id password hashing with constant-cost dummy verification on unknown emails.
- Member registration (`POST /api/v1/auth/register`) creating `pending_verification` accounts with server-assigned `member` role and a clean `EmailVerificationHook` boundary for Stage 4.2.
- Account-status-enforced login (`POST /api/v1/auth/login`) rejecting invalid credentials generically, and blocking `suspended` and `pending_verification` accounts.
- Short-lived `HS256` JWT access tokens + opaque 384-bit CSPRNG refresh tokens stored strictly as `HMAC-SHA256` hashes in `sessions`.
- Atomic refresh-token rotation (`POST /api/v1/auth/refresh`) with concurrent-race protection and family-wide reuse revocation.
- Idempotent single-session logout (`POST /api/v1/auth/logout`) and full-device revocation (`POST /api/v1/auth/logout-all`) incrementing `tokenVersion`.
- Safe profile retrieval (`GET /api/v1/auth/me`) using an explicit `UserPublicDto` mapper.
- Reusable `requireAuth` and `requireRole` middleware, CSRF double-submit + Origin/Referer validation, authentication rate limiting, audit logging, and OpenAPI 3.1 documentation.

---

## 2. Initial Architecture Assessment

Inspected `user.model.ts`, `session.model.ts`, `audit-log.model.ts`, `env.ts`, `cors.ts`, `logger.ts`, `errorHandler.ts`, `app.ts`, `server.ts`, `tests/helpers/mongoTestEnv.ts`, and `FRONTEND_INTEGRATION_AUDIT.md`.

- Confirmed `UserModel` already includes normalized unique `email`, `passwordHash` (`select: false`), `role`, `accountStatus`, `emailVerified`, `tokenVersion`, `passwordChangedAt`, and frontend-aligned profile fields (`fitnessLevel`, `preferredEnvironment`, `weeklyGoalSessions`).
- Confirmed `SessionModel` already includes `refreshTokenHash` (`unique: true`, `select: false`), `familyId`, `replacedBySessionId`, `revokedAt`, `expiresAt` TTL index, and `{ userId: 1, revokedAt: 1 }` / `{ familyId: 1 }` indexes — zero redundant indexes needed.
- Confirmed `FRONTEND_INTEGRATION_AUDIT.md` reports `RegisterForm` sends `name`, `email`, `password`, `confirmPassword`; `LoginForm` sends `email`, `password`, `rememberMe`; and the deployed frontend currently uses `localStorage` demo auth pending Phase 2/integration replacement with `HttpOnly` cookies.

---

## 3. Deployment & Cookie Architecture Decision

Evaluated against `https://gymmy-beta.vercel.app/`:

- **`vercel.app` PSL Constraint:** `vercel.app` is on the Public Suffix List, making separate `*.vercel.app` (or `onrender.com` / `railway.app`) frontend and backend origins **cross-site** rather than same-site.
- **Recommended Production Topologies:**
  1. **Same-Origin Reverse Proxy (Recommended for `gymmy-beta.vercel.app`):** Proxy `/api/v1/*` on `https://gymmy-beta.vercel.app` via Next.js `rewrites()` to the Express backend so cookies remain **first-party** (`HttpOnly`, `Secure`, `SameSite=Lax`, host-only).
  2. **Same-Site Custom Subdomains (Recommended for custom domain):** e.g. `https://gymmy.com` + `https://api.gymmy.com` with `COOKIE_DOMAIN=.gymmy.com`, `SameSite=Lax`, `Secure=true`, `HttpOnly=true`.
- **Cross-Site Fallback:** Supported via explicit `COOKIE_SAME_SITE=none` + `COOKIE_SECURE=true` (enforced by Zod), though documented as vulnerable to Safari ITP and third-party cookie blocking. `localStorage` token storage is strictly prohibited.
- **Local Development:** `http://localhost:3000` -> `http://localhost:4000` is same-site, using `SameSite=Lax` and `Secure=false`.

---

## 4. Files Created and Modified

### Created

- `src/modules/audit-logs/audit-log.service.ts` — `AuditLogService` & `extractRequestContext()`
- `src/modules/users/user.mapper.ts` — explicit `toUserPublicDto()` serializer
- `src/modules/auth/password.utils.ts` — Argon2id hashing, verification, and `verifyDummyPassword()`
- `src/modules/auth/token.utils.ts` — JWT signing/verification, CSPRNG refresh/CSRF generators, `HMAC-SHA256` token hashing, duration parser
- `src/modules/auth/cookie.utils.ts` — `setAuthCookies()`, `setCsrfCookie()`, `clearAuthCookies()`
- `src/modules/auth/auth.validation.ts` — strict Zod 4 `registerSchema` & `loginSchema`
- `src/modules/auth/auth.service.ts` — `AuthService` & `EmailVerificationHook` boundary
- `src/modules/auth/auth.controller.ts` — `AuthController`
- `src/modules/auth/auth.routes.ts` — `/api/v1/auth` router + Stage 4.2 `501` stubs
- `src/modules/sessions/session.repository.ts` — atomic rotation claim, active lookup, family/user revocation
- `src/middleware/auth.middleware.ts` — `requireAuth` & `requireRole`
- `src/middleware/csrf.middleware.ts` — `createOriginValidationMiddleware` & `createCsrfProtectionMiddleware`
- `src/middleware/rateLimit.middleware.ts` — `createAuthRateLimiter`
- `docs/openapi.yaml`, `docs/API_DOCUMENTATION.md`, `docs/AUTHENTICATION_ARCHITECTURE.md`
- `tests/auth.security.test.ts` — 14 end-to-end authentication & security tests
- `PHASE_1_STAGE_4_1_AUTHENTICATION_IMPLEMENTATION_REPORT.md` — this report

### Modified

- `package.json`, `package-lock.json` — added `argon2`, `jsonwebtoken`, `cookie-parser`, `express-rate-limit`, `@types/jsonwebtoken`, `@types/cookie-parser`
- `.env.example`, `src/config/env.ts`, `docs/ENVIRONMENT_CONFIGURATION.md` — added JWT issuer/audience, cookie security, and rate-limit config
- `src/config/logger.ts` — added `req.cookies`, `*.refreshTokenHash`, `*.csrfToken` redaction paths
- `src/types/api.ts` — added `UserPublicDto`, `AuthContext`, and `Request.auth`
- `src/routes/index.ts`, `src/app.ts` — wired `cookieParser()`, origin/CSRF middleware, and `/api/v1/auth`
- `tests/env.test.ts`, `tests/routing-and-errors.test.ts` — updated for active `/api/v1/auth` and cookie env rules

---

## 5. Dependency Changes & Exact Resolved Versions

| Package              | Scope      | Resolved Version | Purpose                                        |
| :------------------- | :--------- | :--------------- | :--------------------------------------------- |
| `argon2`             | Production | `0.45.3`         | Argon2id password hashing                      |
| `jsonwebtoken`       | Production | `9.0.3`          | `HS256` JWT signing & verification             |
| `cookie-parser`      | Production | `1.4.7`          | Cookie parsing middleware                      |
| `express-rate-limit` | Production | `8.7.6`          | Auth endpoint rate limiting (`ipKeyGenerator`) |
| `mongoose`           | Production | `9.13.7`         | MongoDB ODM (`mongodb@7.9.1`)                  |
| `zod`                | Production | `4.6.7`          | Request & environment validation               |
| `vitest`             | Dev        | `5.1.2`          | Test runner                                    |

---

## 6. Authentication Endpoint Contracts

| Endpoint                       | Request Body / Auth                                      | Success Response                                  | Key Error Codes                                                                                                                                    |
| :----------------------------- | :------------------------------------------------------- | :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/auth/csrf`        | Public                                                   | `200`: `{ csrfToken }` + `gymmy_csrf` cookie      | —                                                                                                                                                  |
| `POST /api/v1/auth/register`   | `{ name, email, password, confirmPassword }` (strict)    | `201`: `{ user, verificationRequired: true }`     | `400 VALIDATION_ERROR`, `409 EMAIL_ALREADY_EXISTS`, `429 RATE_LIMIT_EXCEEDED`                                                                      |
| `POST /api/v1/auth/login`      | `{ email, password, rememberMe? }` (strict)              | `200`: `{ user, csrfToken }` + auth/CSRF cookies  | `401 INVALID_CREDENTIALS`, `403 ACCOUNT_SUSPENDED`, `403 EMAIL_VERIFICATION_REQUIRED`, `429`                                                       |
| `POST /api/v1/auth/refresh`    | `gymmy_refresh` cookie + `X-CSRF-Token`                  | `200`: `{ user, csrfToken }` + rotated cookies    | `401 REFRESH_TOKEN_MISSING`, `401 INVALID_REFRESH_TOKEN`, `401 REFRESH_TOKEN_EXPIRED`, `401 REFRESH_TOKEN_REUSED`, `403 CSRF_TOKEN_INVALID`, `429` |
| `POST /api/v1/auth/logout`     | Optional `gymmy_refresh` (+ CSRF if auth cookie present) | `200`: `{ loggedOut: true }` + cleared cookies    | `403 CSRF_TOKEN_INVALID`                                                                                                                           |
| `POST /api/v1/auth/logout-all` | `requireAuth` (+ CSRF if cookie-auth)                    | `200`: `{ loggedOutAll: true }` + cleared cookies | `401 AUTHENTICATION_REQUIRED`, `403 CSRF_TOKEN_INVALID`                                                                                            |
| `GET /api/v1/auth/me`          | `requireAuth` (`gymmy_access` cookie or `Bearer`)        | `200`: `{ user }` (`UserPublicDto`)               | `401 AUTHENTICATION_REQUIRED`, `401 ACCESS_TOKEN_EXPIRED`, `401 TOKEN_REVOKED`, `401 SESSION_REVOKED`, `403 ACCOUNT_SUSPENDED`                     |

---

## 7. Password Hashing Configuration

- Configured in `src/modules/auth/password.utils.ts`:
  - `type: argon2.argon2id`
  - `memoryCost: 65536` (64 MiB)
  - `timeCost: 3`
  - `parallelism: 1`
- Unknown emails run `verifyDummyPassword()` to mitigate timing enumeration.

---

## 8. Access-Token Design

- Signed via `signAccessToken()` (`HS256` only, `iss: JWT_ISSUER`, `aud: JWT_AUDIENCE`, `sub: userId`, `jwtid: randomUUID()`, `expiresIn: JWT_ACCESS_EXPIRES_IN` default `15m`, payload `{ sid, tv, role }`).
- Verified via `verifyAccessToken()` (`algorithms: ['HS256']`, exact `issuer` and `audience`, Zod claim schema).
- `requireAuth` validates DB user existence, `accountStatus === 'active'`, `user.tokenVersion === claims.tv`, and active unrevoked `Session` in MongoDB, assigning `req.auth.role` strictly from the DB record.

---

## 9. Refresh-Token Rotation & Reuse Detection

- Refresh tokens are 48-byte CSPRNG `base64url` strings; stored in MongoDB solely as `HMAC-SHA256(REFRESH_TOKEN_SECRET, rawToken)`.
- `POST /api/v1/auth/refresh` executes `SessionRepository.claimActiveForRotation()` (`SessionModel.findOneAndUpdate({ refreshTokenHash, revokedAt: null, expiresAt: { $gt: now } }, { $set: { revokedAt: now, replacedBySessionId } })`), atomically preventing concurrent double-rotation.
- If a previously revoked token is replayed, `AuthService.refresh()` revokes all active sessions in `existing.familyId`, logs `AUTH_REFRESH_REUSE_DETECTED`, clears cookies, and returns `401 REFRESH_TOKEN_REUSED`.

---

## 10. Session Persistence & Revocation

- `SessionModel` persists `familyId`, `expiresAt` (`rememberMe=true` -> `REFRESH_TOKEN_EXPIRES_IN`; `rememberMe=false` -> `min(REFRESH_TOKEN_EXPIRES_IN, 24h)`), `revokedAt`, `replacedBySessionId`, `ipAddress`, `userAgent`.
- `logout` revokes the single refresh session and clears cookies; `logoutAll` revokes all active user sessions and increments `User.tokenVersion` to immediately invalidate all existing access tokens.

---

## 11. Cookie & CSRF Configuration

- `gymmy_access`: `HttpOnly: true`, `Path: '/'`, `SameSite: COOKIE_SAME_SITE`, `Secure: COOKIE_SECURE`, optional `Domain: COOKIE_DOMAIN`.
- `gymmy_refresh`: `HttpOnly: true`, `Path: '/api/v1/auth'`, omitted `maxAge` when `rememberMe === false`.
- `gymmy_csrf`: `HttpOnly: false`, `Path: '/'`, matched against `X-CSRF-Token` using `crypto.timingSafeEqual` for all state-changing requests carrying auth cookies (excluding `/login` and `/register`).
- `createOriginValidationMiddleware` validates `Origin` (or `Referer` if `Origin` absent) against `ALLOWED_ORIGINS` on all `POST`/`PUT`/`PATCH`/`DELETE` requests.

---

## 12. CORS & Rate-Limiting Configuration

- CORS (`src/config/cors.ts`): explicit `ALLOWED_ORIGINS` allowlist, `credentials: true`, `allowedHeaders` includes `X-CSRF-Token`, wildcard `*` forbidden by `env.ts`.
- Rate limiting (`src/middleware/rateLimit.middleware.ts`): separate `express-rate-limit` instances on `/register`, `/login`, and `/refresh` using `ipKeyGenerator` (`draft-8` headers, `429 RATE_LIMIT_EXCEEDED`).

---

## 13. Audit-Log Events

Recorded via `AuditLogService` (with `sanitizeAuditMetadata`, zero passwords/hashes/tokens/cookies):

- `AUTH_REGISTER_SUCCESS`
- `AUTH_LOGIN_SUCCESS`
- `AUTH_LOGIN_FAILED` (no email/password stored)
- `AUTH_LOGIN_BLOCKED` (`account_suspended` / `pending_verification`)
- `AUTH_REFRESH_REUSE_DETECTED`
- `AUTH_REFRESH_BLOCKED`
- `AUTH_LOGOUT`
- `AUTH_LOGOUT_ALL`

---

## 14. Test Coverage & Exact Test Results

Executed `npm test` (`vitest run` v5.1.2): **8 test files passed, 60 tests passed, 0 failed, 0 skipped**:

- `tests/env.test.ts` — 11 passed (including cookie `SameSite=none`/`Secure`/duplicate name rules)
- `tests/models.unit.test.ts` — 13 passed
- `tests/lifecycle.test.ts` — 4 passed
- `tests/cors-and-app.test.ts` — 4 passed
- `tests/routing-and-errors.test.ts` — 4 passed
- `tests/health.test.ts` — 4 passed
- `tests/database.integration.test.ts` — 6 passed
- `tests/auth.security.test.ts` — **14 passed** (registration, duplicates, role rejection, login active/wrong/unknown/suspended/pending, rate limiting, refresh rotation, reuse detection, concurrent refresh race, expired refresh, logout, logout-all + tokenVersion, `/me` token/claim/suspended checks, RBAC escalation, CSRF/Origin checks, log redaction)

---

## 15. `npm audit` Output

```text
found 0 vulnerabilities
```

---

## 16. Typecheck, Lint, Format & Build Results

- `npm run typecheck` (`tsc --noEmit`): **Passed** (`0` errors)
- `npm run lint` (`eslint .`): **Passed** (`0` errors, `0` warnings)
- `npm run format:check` (`prettier --check .`): **Passed**
- `npm run build` (`tsc -p tsconfig.build.json`): **Passed**

---

## 17. Independent Security Review Findings

Reviewed all Stage 4.1 modules post-implementation:

- **Password & Token Safety:** Verified `argon2id` parameters, dummy-hash verification, `HS256` algorithm pinning, `iss`/`aud`/`tv`/DB session verification, `select: false` + explicit `UserPublicDto`. No leaks in responses, audit logs, or Pino logs.
- **Rotation Race Condition:** Confirmed `SessionModel.findOneAndUpdate` atomic claim allows at most one winner in concurrent refresh tests (`[200, 401]`) and revokes `familyId` on reuse.
- **CSRF & Origin Normalization:** Normalized trailing slashes on `req.path` in `createCsrfProtectionMiddleware` so `/auth/login/` and `/auth/register/` behave identically to `/auth/login` and `/auth/register`, while enforcing double-submit CSRF on `/refresh`, `/logout` (when auth cookies present), and `/logout-all`.
- **Privilege Escalation:** Confirmed `.strict()` rejects client `role`, `AuthService.register` hardcodes `member`, and `requireAuth` resolves `role` from MongoDB rather than trusting JWT claims.
- **Unresolved Critical / High Findings:** **None.**

---

## 18. Known Limitations & Remaining Risks

- **Email Verification & Password Recovery (Stage 4.2):** Newly registered accounts remain `pending_verification` and cannot log in until Stage 4.2 implements `/verify-email`, `/forgot-password`, `/reset-password`, `/change-password`, and Resend delivery.
- **In-Memory Rate-Limit Store (Low):** `express-rate-limit` uses default per-process memory store; multi-instance horizontal scaling in production should plug in a shared Redis store.
- **Cross-Site Cookie Blocking Risk:** If deployed cross-site (`*.vercel.app` without proxy) instead of recommended same-origin proxy or same-site subdomains, third-party cookie restrictions in browsers can block `SameSite=None` cookies.
- **Atlas DB-Role & Live Cluster:** Production Atlas `audit_logs` `insert`+`find` DB role and live Atlas SRV connectivity remain pending Atlas provisioning.

---

## 19. Production Database Confirmation

Confirmed: **No production MongoDB cluster or database was accessed or modified.** All integration tests ran against an isolated in-memory `gymmy_test` database.

---

## 20. Git & Deployment Confirmation

Confirmed: **No Git commit, push, merge, pull request, or deployment occurred.**
