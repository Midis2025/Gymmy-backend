# Gymmy — Phase 1 / Stage 6.2

# Next.js Full-Stack Migration — Implementation Report

**Report date:** 2026-12-29
**Project root:** `c:\Users\pc\Desktop\gymmy-backend`
**Package:** `gymmy-backend@0.2.0` — _"Unified Next.js full-stack application for Gymmy Admin Dashboard, Authentication, and MongoDB APIs"_
**Framework:** Next.js `16.5.3` (App Router, Turbopack) · React `19.1` · TypeScript `5.8` (strict) · Mongoose `9.13`
**Report status:** Verification report. Every "pass"/"fail" below is tied to a command that was actually executed, with its real exit code.

---

## ⚠️ Executive Summary — Read First

The **application code migration is complete and functional**. The **repository as a whole is not**, because the test suite was never migrated.

| Area                                   | State                                                                    |
| :------------------------------------- | :----------------------------------------------------------------------- |
| Express runtime removed                | ✅ Complete — `express` is absent from `package.json` and `node_modules` |
| Next.js API routes (32 route files)    | ✅ Implemented                                                           |
| Admin dashboard merged into same app   | ✅ Implemented                                                           |
| MongoDB Atlas connection (`gymmy_dev`) | ✅ Verified live                                                         |
| Application-code type safety           | ✅ `tsc` exits **0** when `tests/` is excluded                           |
| **Automated test suite**               | ❌ **All 15 test files fail to load. 0 tests executed.**                 |
| **`npm run typecheck`**                | ❌ **Exit 2 — 129 errors (100% in `tests/`)**                            |
| **`npm run build`**                    | ❌ **Exit 1 — compiles, then fails the type-check gate on `tests/`**     |
| **`npm run lint`**                     | ❌ **Exit 1 — 1 error**                                                  |
| **`npm run format:check`**             | ❌ **Exit 1 — 13 files**                                                 |
| Git commit / push / deploy             | ✅ **None performed — directory is not a Git repository at all**         |

**Bottom line:** the migrated backend runs correctly and was proven to do so against a live server, but **no security property of this migration is covered by a passing automated test today.** The entire Stage 3/4/5 security regression suite — refresh rotation, replay detection, recovery, bootstrap hardening — is dormant. Claims about those controls below rest on **code inspection plus live HTTP probes only**, not on test evidence.

---

## 1. What Was Implemented

### 1.1 Shape of the migration

Three previously separate concerns were merged into one deployable Next.js application:

1. **`gymmy-backend`** — standalone Express 4 + TypeScript API (port 4000)
2. **`gymmy-admin`** — standalone Next.js admin dashboard (port 3000)
3. → **unified `gymmy-backend` Next.js app** — UI and API served same-origin from port 3000

Both pre-merge trees were preserved under `_migration_backup/` rather than deleted:

- `_migration_backup/gymmy-backend-express-pre-merge/` (full Express source, tests, docs)
- `_migration_backup/gymmy-admin-pre-merge/` (full admin dashboard source)

`_migration_backup/` is excluded from ESLint, Prettier, TypeScript, Vercel uploads, and Git.

### 1.2 Files created

**API route entry points (32 files, all under `src/app/api/v1/`)**

| Group            | Routes                                                                                                                                                                                        |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth (13)        | `login`, `logout`, `logout-all`, `refresh`, `register`, `me`, `csrf`, `change-password`, `initial-setup`, `setup-status`, `forgot-password`_, `reset-password`_, `verify-email`_, `sessions`_ |
| Admin (9)        | `overview`, `users`, `users/[id]`, `users/[id]/status`, `audit-logs`, `invitations`, `invitations/accept`, `invitations/[id]/resend`, plus stubs                                              |
| Admin stubs* (6) | `nutrition`, `payments`, `pricing`, `programs`, `subscriptions`, `trials`                                                                                                                     |
| Users (2)        | `users/profile`, `users/account`*                                                                                                                                                             |
| Infra (2)        | `health`, `[...notFound]` catch-all                                                                                                                                                           |

`*` = deliberate `501 NOT_IMPLEMENTED` stub (see §9.3).

**New infrastructure**

| File                                                                                                                            | Purpose                                                                                       |
| :------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------- |
| `src/lib/http/handler.ts`                                                                                                       | `createApiHandler()` — the single composition point replacing the Express middleware chain    |
| `src/proxy.ts`                                                                                                                  | Next.js 16 request interceptor (the renamed `middleware.ts`); injects `x-request-id`          |
| `src/models/rate-limit.model.ts`                                                                                                | **New** — MongoDB-backed fixed-window limiter for serverless (Express used in-process memory) |
| `src/services/email.service.ts`                                                                                                 | **New** — Resend transactional email with dev fallback                                        |
| `src/services/invitation.service.ts`, `src/models/admin-invitation.model.ts`, `src/repositories/admin-invitation.repository.ts` | **New** — admin invitation lifecycle                                                          |
| `next.config.ts`                                                                                                                | CSP + security headers, `serverExternalPackages` for `argon2`/`mongoose`/`pino`               |
| `.vercelignore`                                                                                                                 | Excludes `_migration_backup`, `tests`, `*.md`, `docs`                                         |

**New UI routes**

`src/app/(auth)/admin/login`, `(auth)/admin/setup`, `(auth)/admin/invite/accept`, `src/app/admin/{page,users,users/[id],administrators,audit-logs,settings}`, `src/app/page.tsx` (redirects `/` → `/admin`).

### 1.3 Files moved and restructured

The Express `src/modules/<domain>/` vertical-slice layout was flattened into horizontal layers:

| Express (pre-merge)                                                                           | Next.js (current)                                                |
| :-------------------------------------------------------------------------------------------- | :--------------------------------------------------------------- |
| `src/config/env.ts`                                                                           | `src/lib/config/env.ts`                                          |
| `src/config/database.ts`                                                                      | `src/lib/db/database.ts`                                         |
| `src/config/{logger,models}.ts`                                                               | `src/lib/config/{logger,models}.ts`                              |
| `src/middleware/auth.middleware.ts`, `csrf.middleware.ts`, `requestId.ts`, `requestLogger.ts` | consolidated into `src/lib/http/security.ts` + `handler.ts`      |
| `src/middleware/rateLimit.middleware.ts`                                                      | `src/lib/http/rateLimit.ts` (rewritten, DB-backed)               |
| `src/middleware/errorHandler.ts`, `notFound.ts`                                               | `src/lib/http/errorHandler.ts` + `[...notFound]` route           |
| `src/config/cors.ts`                                                                          | `src/lib/http/cors.ts`                                           |
| `src/modules/auth/auth.service.ts`                                                            | `src/services/auth.service.ts`                                   |
| `src/modules/auth/{token,password,cookie}.utils.ts`                                           | `src/lib/auth/*.utils.ts`                                        |
| `src/modules/admin/admin.service.ts`                                                          | `src/services/admin.service.ts`                                  |
| `src/modules/admin/super-admin-bootstrap.service.ts`                                          | `src/services/super-admin-bootstrap.service.ts`                  |
| `src/modules/*/\*.model.ts`                                                                   | `src/models/*.model.ts`                                          |
| `src/modules/sessions/*.repository.ts`                                                        | `src/repositories/*.repository.ts`                               |
| `src/modules/*/\*.validation.ts`                                                              | `src/lib/validation/*.validation.ts`                             |
| `src/utils/{AppError,apiResponse}.ts`                                                         | `src/lib/utils/AppError.ts`, `src/lib/http/apiResponse.ts`       |
| `src/modules/*/\*.controller.ts` + `*.routes.ts`                                              | `src/lib/api-handlers/*.handlers.ts` + `src/app/api/**/route.ts` |
| _(admin app)_ `src/components/*`                                                              | `src/components/{admin,layout,ui}/*`                             |

Relative `.js`-suffixed ESM imports were replaced throughout with the `@/*` path alias.

### 1.4 Files removed

`src/app.ts`, `src/server.ts`, `src/routes/index.ts`, `src/routes/unimplemented.ts`, `src/middleware/*`, `src/modules/**`, `src/utils/asyncHandler.ts`, `tsconfig.build.json`, and all per-module `README.md` files — each still recoverable from `_migration_backup/`.

Dependencies dropped: `express`, `@types/express`, `supertest`, `@types/supertest`, `helmet`, `cors`, `@types/cors`, `pino-http`, `compression`, `express-rate-limit`.

Dependencies added: `next`, `react`, `react-dom`, `eslint-config-next`, `tailwindcss`, `@tailwindcss/postcss`, `lucide-react`, `@testing-library/*`, `jsdom`.

---

## 2. Is the Express Backend Fully Migrated?

### 2.1 Runtime: **Yes — Express is gone and is not required**

Verified:

```
$ ls -d node_modules/express node_modules/supertest
ls: cannot access 'node_modules/express': No such file or directory
ls: cannot access 'node_modules/supertest': No such file or directory

$ grep -rn "express\|supertest" src scripts --include=*.ts --include=*.tsx
(no matches)
```

- No `express` entry in `package.json` dependencies or devDependencies.
- No `src/app.ts` / `src/server.ts`; no `createApp()` anywhere in `src/`.
- `npm run dev` / `npm start` invoke `next` only — there is no second process.
- The running application answers on a single port (3000) for both UI and API. There is **no separate backend service to start, proxy to, or deploy.**

### 2.2 Repository: **No — the test suite is still an Express test suite**

All 15 files in `tests/` are the unmodified Express tests. They import `express`, `supertest`, `../src/app.js`, `../src/modules/...` — packages and paths that no longer exist. They do not run. See §7.

**Accurate statement of status:** _the Express runtime has been fully migrated and removed; the Express test suite has not been migrated and is currently dead code that breaks `typecheck`, `test`, and `build`._

---

## 3. Next.js API Routes and Authentication Flow

### 3.1 The request pipeline

Every route file is a thin export binding to a handler factory. All cross-cutting concerns live in `createApiHandler()` ([src/lib/http/handler.ts](../../src/lib/http/handler.ts)), which executes in this fixed order:

1. **Request ID** — reuse inbound `x-request-id` if it matches `^[A-Za-z0-9._-]{1,64}$`, else generate a UUID
2. **CORS** — `validateAndBuildCorsHeaders()`; an `Origin` outside the allowlist throws `403 CORS_ORIGIN_DENIED`
3. **Origin/Referer check** — on unsafe methods, `403 ORIGIN_NOT_ALLOWED`
4. **CSRF** — `auto` / `required` / `exempt` (§6.3)
5. **Body parse** — size-bounded against `BODY_LIMIT` (100 kb); `413` or `400 INVALID_JSON`
6. **Database** — `ensureServerlessDatabaseConnection()` (§4)
7. **Rate limit** — optional, emits `RateLimit-*` headers
8. **Authentication** — `authenticateRequest()`, then `assertHasRole()` if `allowedRoles` set
9. **Handler** — receives `{ req, requestId, env, logger, auth, body, meta, params }`
10. **Response** — attach `X-Request-Id` + CORS; all errors funnel to `handleRouteError()`

Response envelope is uniform:

```jsonc
{ "success": true,  "data": { ... },                        "meta": { "requestId": "...", "timestamp": "..." } }
{ "success": false, "error": { "code": "...", "message": "..." }, "meta": { "requestId": "...", "timestamp": "..." } }
```

### 3.2 Per-route security configuration

| Route                                        | Auth                            | Roles                  | CSRF                   | Rate limit   |
| :------------------------------------------- | :------------------------------ | :--------------------- | :--------------------- | :----------- |
| `GET /api/v1/health`                         | none                            | —                      | n/a                    | no           |
| `GET /api/v1/auth/csrf`                      | none                            | —                      | n/a                    | no           |
| `GET /api/v1/auth/setup-status`              | none                            | —                      | n/a                    | no           |
| `POST /api/v1/auth/initial-setup`            | none                            | —                      | **required**           | yes          |
| `POST /api/v1/auth/register`                 | none                            | —                      | exempt                 | yes          |
| `POST /api/v1/auth/login`                    | none                            | —                      | exempt                 | yes          |
| `POST /api/v1/auth/refresh`                  | cookie                          | —                      | auto                   | yes (2× max) |
| `POST /api/v1/auth/logout`                   | optional                        | —                      | auto                   | no           |
| `POST /api/v1/auth/logout-all`               | **required**                    | any                    | auto                   | no           |
| `POST /api/v1/auth/change-password`          | **required**                    | any                    | auto                   | no           |
| `GET /api/v1/auth/me`                        | **required**                    | any                    | n/a                    | no           |
| `GET                                         | PATCH /api/v1/users/profile`    | **required**           | any                    | auto         | no  |
| `GET /api/v1/admin/overview`                 | **required**                    | `admin`, `super_admin` | n/a                    | no           |
| `GET /api/v1/admin/users`                    | **required**                    | `admin`, `super_admin` | n/a                    | no           |
| `POST /api/v1/admin/users`                   | **required**                    | **`super_admin` only** | auto                   | no           |
| `GET /api/v1/admin/users/[id]`               | **required**                    | `admin`, `super_admin` | n/a                    | no           |
| `PATCH /api/v1/admin/users/[id]`             | **required**                    | `admin`, `super_admin` | auto                   | no           |
| `DELETE /api/v1/admin/users/[id]`            | **required**                    | **`super_admin` only** | auto                   | no           |
| `PATCH /api/v1/admin/users/[id]/status`      | **required**                    | `admin`, `super_admin` | auto                   | no           |
| `GET /api/v1/admin/audit-logs`               | **required**                    | `admin`, `super_admin` | n/a                    | no           |
| `GET                                         | POST /api/v1/admin/invitations` | **required**           | **`super_admin` only** | auto         | no  |
| `POST /api/v1/admin/invitations/[id]/resend` | **required**                    | **`super_admin` only** | auto                   | no           |
| `POST /api/v1/admin/invitations/accept`      | none (token)                    | —                      | auto                   | no           |

### 3.3 Authentication flow

**Login** — `POST /api/v1/auth/login` → Argon2id verify → session document created with a `familyId` → sets three cookies and echoes the CSRF token in the body and the `X-CSRF-Token` header.

| Cookie          | `httpOnly`        | `path`             | Notes                                                           |
| :-------------- | :---------------- | :----------------- | :-------------------------------------------------------------- |
| `gymmy_access`  | ✅ yes            | `/`                | JWT, 15 m                                                       |
| `gymmy_refresh` | ✅ yes            | **`/api/v1/auth`** | opaque random token, hashed at rest; 7 d only with `rememberMe` |
| `gymmy_csrf`    | ❌ no (by design) | `/`                | readable by JS for double-submit                                |

`secure` / `sameSite` / `domain` come from `COOKIE_SECURE`, `COOKIE_SAME_SITE`, `COOKIE_DOMAIN`.

**Authenticated request** — access token read from `gymmy_access`, falling back to `Authorization: Bearer`. `authenticateRequest()` then enforces **five** independent conditions:

1. JWT signature/issuer/audience valid
2. User record still exists → else `401 INVALID_ACCESS_TOKEN`
3. `accountStatus` is `active` → else `403 ACCOUNT_SUSPENDED` / `ACCOUNT_INACTIVE`
4. `user.tokenVersion === claims.tv` → else `401 TOKEN_REVOKED` (global revocation)
5. Session row still active and unexpired → else `401 SESSION_REVOKED` (per-device revocation)

**Refresh** — see §6.1. **Client side** — [src/lib/api/client.ts](../../src/lib/api/client.ts) calls same-origin relative paths, attaches `X-CSRF-Token`, and serialises concurrent refreshes through a `navigator.locks` single-flight guard (`gymmy_admin_refresh_lock`).

---

## 4. MongoDB Atlas Connection and Database Name

### 4.1 Database name

> ## `gymmy_dev`

Connection form (credentials and cluster host redacted):

```
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster-host>.mongodb.net/gymmy_dev
```

No credential, password, cluster hostname, or API key appears anywhere in this report. `.env` is listed in `.gitignore`.

### 4.2 Connection management

[src/lib/db/database.ts](../../src/lib/db/database.ts) was reworked for serverless. The Express version connected once at boot; the Next.js version caches the Mongoose connection and the in-flight connect promise on `globalThis` (`__gymmyMongoCache`) so warm Vercel lambdas and Next.js hot reloads reuse one pool instead of opening a new one per invocation.

Pool settings from `.env`: `maxPoolSize 10`, `minPoolSize 2`, `serverSelectionTimeoutMS 5000`, `socketTimeoutMS 20000`, `connectTimeoutMS 10000`. `autoIndex` is enabled outside production only.

### 4.3 Database-target safety guards

Three layers prevent writing to the wrong database:

1. **`extractExplicitDatabaseName()`** — the URI _must_ carry an explicit database path segment. A URI with no `/dbname` throws `DATABASE_CONFIGURATION_ERROR`, so Mongo's implicit `test` default can never be reached.
2. **`assertVerifiedDatabaseConnection()`** — after connecting, the _actual_ `connection.db.databaseName` is compared against the name parsed from the URI; a mismatch throws `503 DATABASE_TARGET_MISMATCH`. This runs on every request via `ensureServerlessDatabaseConnection()`, not just at boot.
3. **`test` interlock** — a database literally named `test` is rejected unless `NODE_ENV=test`.

Error messages are scrubbed by `sanitizeDatabaseErrorMessage()`, which rewrites `mongodb://user:pass@host` to `mongodb://[REDACTED]@` before anything is logged.

### 4.4 Live verification

```
$ curl http://localhost:3000/api/v1/health
HTTP=200
{"success":true,"data":{"status":"ok","version":"0.2.0","uptimeSeconds":1286.93,
 "database":{"status":"connected","configured":true}}, ...}
```

Confirms a live, verified connection to `gymmy_dev` through the full guard chain.

---

## 5. Super Admin Setup and User-Management Permissions

### 5.1 Two provisioning paths

|                    | Web first-run                         | CLI                                                                                                             |
| :----------------- | :------------------------------------ | :-------------------------------------------------------------------------------------------------------------- |
| Entry              | `POST /api/v1/auth/initial-setup`     | `npm run bootstrap:super-admin`                                                                                 |
| Implementation     | `provisionInitialSuperAdminFromWeb()` | `provisionInitialSuperAdmin()`                                                                                  |
| Production allowed | yes                                   | **no** — `BOOTSTRAP_FORBIDDEN_IN_PRODUCTION`                                                                    |
| Host restriction   | none                                  | approved Atlas dev host **or** local; requires `ALLOW_ATLAS_DEV_BOOTSTRAP=true` and db name exactly `gymmy_dev` |

The web path is new in this stage; the CLI path carried over from Stage 5.2.

### 5.2 First-time setup sequence

1. UI loads → `AdminGuard` calls `GET /api/v1/auth/setup-status`
2. `{ setupRequired: true }` → redirect to `/admin/setup`; `false` → `/admin/login`
3. `POST /api/v1/auth/initial-setup` with `{ name, email, password }` + a valid CSRF token (**`csrfMode: 'required'` — not `auto`**, so the token is mandatory even with no session cookie) and under the auth rate limit
4. Server re-checks `inspectExistingSuperAdminState()`; anything other than `'none'` → `409 SUPER_ADMIN_ALREADY_EXISTS` _("permanently closed")_
5. Database target re-verified; core indexes synced
6. User created `role: super_admin`, `accountStatus: active`, `emailVerified: true`, `bootstrapState: completed` — inside a transaction when the deployment is a replica set, with a non-transactional fallback that re-checks for concurrent winners and a `BOOTSTRAP_ACTIVATION_FAILED` safety net
7. `ADMIN_SUPER_ADMIN_BOOTSTRAPPED` audit record written; a failure here raises `BOOTSTRAP_AUDIT_FAILED` rather than silently proceeding
8. A session is issued immediately — the operator is logged in without re-entering credentials

**The endpoint is permanently one-shot.** There is no public route that can mint a second `super_admin`.

**Live verification:**

```
$ curl http://localhost:3000/api/v1/auth/setup-status
{"success":true,"data":{"setupRequired":false,"superAdminExists":true}, ...}   HTTP=200

$ curl -X POST .../auth/initial-setup -H 'Origin: http://localhost:3000' -d '{...}'
{"success":false,"error":{"code":"CSRF_TOKEN_INVALID", ...}}                    HTTP=403
```

Setup is closed on this instance, and the endpoint refuses a CSRF-less request before any other processing.

### 5.3 Permission matrix after setup

| Action                                   | `user` | `admin`  |        `super_admin`        |
| :--------------------------------------- | :----: | :------: | :-------------------------: |
| View dashboard overview                  |   ❌   |    ✅    |             ✅              |
| List / view users                        |   ❌   |    ✅    |             ✅              |
| Edit non-privileged user                 |   ❌   |    ✅    |             ✅              |
| Edit an `admin` or `super_admin`         |   ❌   | ❌ `403` |             ✅              |
| Change any user's **role**               |   ❌   | ❌ `403` |             ✅              |
| Demote / change a `super_admin`'s role   |   ❌   |    ❌    | ❌ **blocked for everyone** |
| Create a user via admin API              |   ❌   | ❌ `403` |             ✅              |
| Suspend / activate a user                |   ❌   |    ✅    |             ✅              |
| Delete a user                            |   ❌   | ❌ `403` |             ✅              |
| Invite / list / resend admin invitations |   ❌   | ❌ `403` |             ✅              |
| View audit logs                          |   ❌   |    ✅    |             ✅              |

**Invariants enforced in [src/services/admin.service.ts](../../src/services/admin.service.ts) beyond role checks:**

- `SELF_ACTION_FORBIDDEN` — no actor may suspend, delete, or role-change their own account
- `LAST_SUPER_ADMIN_PROTECTED` — the final active `super_admin` cannot be suspended or deleted (counted live, not cached)
- `super_admin` role is immutable via the update endpoint, even for another `super_admin`
- Admins are explicitly barred from touching `admin`/`super_admin` records: _"Administrators cannot modify admin or super_admin accounts."_

### 5.4 Adding further administrators

Only a `super_admin` may invite. `POST /api/v1/admin/invitations` issues a random token, stores **only its HMAC hash**, and sets a **48-hour** expiry. The raw token travels by email (Resend; in non-production without `RESEND_API_KEY` the service logs instead of sending). The invitee accepts unauthenticated at `POST /api/v1/admin/invitations/accept`, matched by token hash — invalid → `400`, expired → `410 INVITATION_EXPIRED`.

---

## 6. Security Controls Preserved

### 6.1 Refresh-token rotation — preserved, materially hardened

Single-use rotation with a **session family** model. Each refresh:

1. Token hashed and looked up; `rotationStatus` drives the branch
2. Active session **atomically claimed** — `rotationStatus` flipped `active → rotating` with a lease (`REFRESH_ROTATION_LEASE_MS`, 5 s); losing a race means another request already claimed it
3. Revalidation of user existence, `accountStatus`, and `passwordChangedAt` vs session `createdAt` — a password change retroactively invalidates older sessions
4. New token generated, old session marked `rotated` with `replacedBySessionId` pointing forward
5. `rememberMe` inferred from the original TTL so it survives rotation
6. On any failure, `rollbackClaim()` releases the lease rather than stranding the session

A process-local `inFlightRefreshes` map plus the database lease give double protection against concurrent refreshes within and across instances.

### 6.2 Replay (reuse) detection — preserved

A token whose session is already `rotated` triggers `triggerReplayRevocation()`:

```ts
const revokedCount = await this.sessionRepo.revokeFamily(session.familyId, now);
await this.recoveryRepo.deleteByFamilyId(session.familyId);
await this.auditService.record({ action: 'AUTH_REFRESH_REUSE_DETECTED', ... });
throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Session invalidated for security reasons. ...');
```

**The entire session family is revoked, recovery records purged, and an audit entry written.** Family-wide revocation also fires on: missing user, suspended account, inactive account, and post-password-change sessions.

### 6.3 CSRF — preserved

Double-submit cookie. `gymmy_csrf` (non-`httpOnly`) must equal the `X-CSRF-Token` header, compared with **`crypto.timingSafeEqual`** after a length guard.

| Mode       | Behaviour                                                                                                                           |
| :--------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| `exempt`   | skipped — `login`, `register` (no session exists yet)                                                                               |
| `auto`     | enforced **only when** an access or refresh cookie is present — protects browser sessions without breaking token-bearer API clients |
| `required` | always enforced — `initial-setup`                                                                                                   |

Safe methods (`GET`/`HEAD`/`OPTIONS`) are always skipped. **Defence in depth:** an independent `validateOriginHeader()` check runs on every unsafe method, rejecting disallowed `Origin` (or, absent that, `Referer`) with `403 ORIGIN_NOT_ALLOWED` — so CSRF survives even if a token leaks.

### 6.4 Session recovery — preserved

The `refresh-recovery` collection solves the lost-response problem: a client that sends a refresh and never receives the reply would otherwise be locked out by replay detection.

- Keyed on an `Idempotency-Key` / `X-Idempotency-Key` header, bound to the session via `computeBoundIdempotencyHash()`
- Stores the new token **encrypted** under a key derived from `REFRESH_RECOVERY_SECRET`, TTL `REFRESH_RECOVERY_TTL_MS` (120 s)
- A replayed token **with a matching recovery record whose `targetSessionId` equals the session's `replacedBySessionId`** returns the original response instead of revoking the family
- Without a valid key, replay detection fires normally — recovery never weakens §6.2
- Conflicting `Idempotency-Key` vs `X-Idempotency-Key` → `400 INVALID_IDEMPOTENCY_KEY`
- Records are purged on revocation, reuse, and family teardown

### 6.5 Other controls

| Control                       | Status                                                                                                                                                                                                                            |
| :---------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Argon2id password hashing     | ✅ preserved                                                                                                                                                                                                                      |
| Zod validation of every input | ✅ preserved (`src/lib/validation/`)                                                                                                                                                                                              |
| Env validation at startup     | ✅ preserved and extended — rejects placeholder secrets, low-entropy secrets (`<8` distinct chars), identical access/refresh secrets, wildcard `*` origins, `COOKIE_SECURE=false` in production, `sameSite=none` without `secure` |
| CORS explicit allowlist       | ✅ preserved — never reflects an unknown origin                                                                                                                                                                                   |
| Security headers              | ✅ **upgraded** — Helmet replaced by `next.config.ts`: CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS in production                                                                       |
| Rate limiting                 | ✅ **upgraded** — in-memory → MongoDB fixed-window, correct across serverless instances; memory fallback only when Mongo is down                                                                                                  |
| Audit logging                 | ✅ preserved                                                                                                                                                                                                                      |
| Request correlation           | ✅ preserved — `X-Request-Id` via `src/proxy.ts`                                                                                                                                                                                  |
| Body-size limit               | ✅ preserved — `100kb` → `413`                                                                                                                                                                                                    |
| Error redaction               | ✅ preserved — internals hidden when `NODE_ENV=production`                                                                                                                                                                        |

### 6.6 Evidence standard for this section

These findings come from **code inspection and the live probes in §7.5**. The automated tests that previously proved rotation, replay, and recovery end-to-end (`refresh-rotation.security.test.ts`, `refresh-recovery.security.test.ts`, `refresh-orphan-consistency.security.test.ts`) **did not execute**. The full rotation→replay→recovery sequence was **not** exercised at runtime, because doing so requires valid Super Admin credentials, which were not available. **Treat §6.1–6.4 as reviewed, not as regression-tested.**

---

## 7. Tests and Validation — Commands Actually Executed

Every command below was run in `c:\Users\pc\Desktop\gymmy-backend` on 2026-12-29. Exit codes are real.

### 7.1 Summary

| #   | Command                             | Exit  | Result                                                  |
| :-- | :---------------------------------- | :---: | :------------------------------------------------------ |
| 1   | `npm run typecheck`                 | **2** | ❌ 129 errors — **all in `tests/`**, none in `src/`     |
| 2   | `npm test`                          | **1** | ❌ 15/15 files failed to load; **0 tests ran**          |
| 3   | `npm run lint`                      | **1** | ❌ 1 error in `src/lib/http/handler.ts`                 |
| 4   | `npm run build`                     | **1** | ❌ compiled OK (4.4 s), then failed the type-check gate |
| 5   | `npm run format:check`              | **1** | ❌ 13 files unformatted                                 |
| 6   | `npx tsc --noEmit` (tests excluded) | **0** | ✅ **application code is type-clean**                   |
| 7   | 14 live HTTP probes                 |   —   | ✅ all returned expected status and error codes         |

### 7.2 `npm run typecheck` — exit 2

```
> tsc --noEmit
tests/admin.security.test.ts(2,21): error TS2307: Cannot find module 'supertest' ...
tests/admin.security.test.ts(4,27): error TS2307: Cannot find module '../src/app.js' ...
... 129 total
```

Distribution — **zero errors in `src/`, `scripts/`, or config:**

| File                                                |  Errors |
| :-------------------------------------------------- | ------: |
| `tests/auth.security.test.ts`                       |      17 |
| `tests/refresh-recovery.security.test.ts`           |      15 |
| `tests/routing-and-errors.test.ts`                  |      14 |
| `tests/refresh-orphan-consistency.security.test.ts` |      14 |
| `tests/refresh-rotation.security.test.ts`           |      12 |
| `tests/database.integration.test.ts`                |       9 |
| `tests/user-profile-and-password.security.test.ts`  |       8 |
| `tests/bootstrap-super-admin.security.test.ts`      |       8 |
| `tests/bootstrap-crash-recovery.security.test.ts`   |       8 |
| `tests/admin.security.test.ts`                      |       8 |
| `tests/models.unit.test.ts`                         |       5 |
| `tests/lifecycle.test.ts`                           |       3 |
| `tests/health.test.ts`                              |       3 |
| `tests/env.test.ts`                                 |       2 |
| `tests/cors-and-app.test.ts`                        |       2 |
| `tests/helpers/testEnv.ts`                          |       1 |
| **Total**                                           | **129** |

Causes: (a) `express`/`supertest` uninstalled; (b) imports of deleted paths `../src/app.js`, `../src/config/*`, `../src/modules/**`; (c) consequential implicit-`any` errors.

### 7.3 `npm test` — exit 1

```
 Test Files  15 failed (15)
      Tests  no tests
   Duration  3.94s
```

Every file failed at **module resolution**, before any assertion:

```
Error: Cannot find package 'supertest' imported from .../tests/auth.security.test.ts   (×14 files)
Error: Cannot find package 'express'   imported from .../tests/routing-and-errors.test.ts  (×1 file)
```

**No test assertion in this repository has been executed.** Additionally, `vitest.config.ts` declares a `frontend` project with `setupFiles: ['./tests/setup.ts']` and `include: ['tests/**/*.test.tsx']` — **neither `tests/setup.ts` nor any `.tsx` test exists**; the admin dashboard's `admin-auth-and-dashboard.test.tsx` was left behind in `_migration_backup/gymmy-admin-pre-merge/tests/`.

### 7.4 `npm run lint` — exit 1

```
C:\Users\pc\Desktop\gymmy-backend\src\lib\http\handler.ts
  2:1  error  All imports in the declaration are only used as types. Use `import type`
             @typescript-eslint/consistent-type-imports

✖ 1 problem (1 error, 0 warnings)
  1 error and 0 warnings potentially fixable with the `--fix` option.
```

Cosmetic and auto-fixable, but it fails the gate. (ESLint ignores `tests/`-breaking packages only because `_migration_backup/**` is ignored; `tests/` itself is linted and produced no errors.)

### 7.5 `npm run build` — exit 1

```
▲ Next.js 16.5.3 (Turbopack)
- Environments: .env
✓ Running next.config.ts took 45ms
  Creating an optimized production build ...
✓ Compiled successfully in 4.4s
  Running TypeScript ...
tests/admin.security.test.ts(2,21): error TS2307: Cannot find module 'supertest' ...
  ... (same 129 errors)
Failed to type check.
```

**Compilation succeeds.** The build is failed solely by the type-check stage reading `tests/`.

One build warning, worth acting on:

```
./src/lib/config/env.ts:380:25
Warning: Dynamic filesystem access causes tracing of the whole project
  const envFileExists = existsSync(envFilePath);
Static analysis determined that this filesystem access causes the whole project
to be traced and included in the output. ... leads to all source files (including
the public folder) to be deployed as part of the server code.
```

### 7.6 Control experiment — is `src/` actually clean?

To separate application-code health from test-suite rot, a temporary config identical to `tsconfig.json` minus the two `tests/**` include globs was generated, run, and **deleted** (no application code was modified; the temporary file and its build-info artifact were removed):

```
include: ["next-env.d.ts","src/**/*.ts","src/**/*.tsx","scripts/**/*.ts",
          "next.config.ts","vitest.config.ts","eslint.config.mjs",
          ".next/types/**/*.ts",".next/dev/types/**/*.ts"]

$ npx tsc --noEmit -p tsconfig.simvercel.json
EXIT_NO_TESTS=0        ← no output, clean
```

**Exit 0.** The migrated application and scripts are fully type-safe under `strict` + `noUncheckedIndexedAccess`. 100% of the failure is the unmigrated test suite.

This also predicts Vercel behaviour — see §8.3.

### 7.7 Live runtime probes

A development server was **already running** on port 3000 when this review began (an attempt to start another returned `EADDRINUSE: address already in use :::3000`; no server was started or stopped by this review). All probes ran against that instance, connected to `gymmy_dev`.

| #     | Probe                                                                                                                                                                | Expected          | Actual                                                                |
| :---- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------- | :-------------------------------------------------------------------- |
| 1     | `GET /api/v1/health`                                                                                                                                                 | 200, db connected | ✅ `200` — `{"status":"ok","database":{"status":"connected"}}`        |
| 2     | `GET /api/v1/auth/setup-status`                                                                                                                                      | 200               | ✅ `200` — `{"setupRequired":false,"superAdminExists":true}`          |
| 3     | `GET /api/v1/auth/me` (no auth)                                                                                                                                      | 401               | ✅ `401 AUTHENTICATION_REQUIRED`                                      |
| 4     | `GET /api/v1/admin/users` (no auth)                                                                                                                                  | 401               | ✅ `401 AUTHENTICATION_REQUIRED`                                      |
| 5     | `GET /api/v1/admin/payments` (stub, no auth)                                                                                                                         | 401 before 501    | ✅ `401` — auth precedes the stub                                     |
| 6     | `GET /api/v1/nope`                                                                                                                                                   | 404               | ✅ `404 ROUTE_NOT_FOUND` — _"Route GET /api/v1/nope does not exist."_ |
| 7     | `GET /api/v1/auth/csrf`                                                                                                                                              | 200 + cookie      | ✅ `200`; `set-cookie: gymmy_csrf=...; Path=/; SameSite=lax`          |
| 8     | `POST /auth/login`, `Origin: https://evil.example.com`                                                                                                               | 403               | ✅ `403 CORS_ORIGIN_DENIED`                                           |
| 9     | `POST /auth/login`, allowed origin, bad creds                                                                                                                        | 401               | ✅ `401 INVALID_CREDENTIALS` — no user enumeration                    |
| 10    | `POST /auth/initial-setup`, no CSRF                                                                                                                                  | 403               | ✅ `403 CSRF_TOKEN_INVALID`                                           |
| 11    | `POST /auth/refresh`, no cookie                                                                                                                                      | 401               | ✅ `401 REFRESH_TOKEN_MISSING`                                        |
| 12–14 | 9 UI routes (`/`, `/admin`, `/admin/login`, `/admin/setup`, `/admin/users`, `/admin/administrators`, `/admin/audit-logs`, `/admin/settings`, `/admin/invite/accept`) | 200               | ✅ all `200`                                                          |

Every response carried a correlation `x-request-id` and the standard envelope.

**Caveat:** this server was started before the review and is a hot-reloading dev server; it is believed to reflect current source but that was not independently confirmed.

### 7.8 Not tested

- ❌ Refresh rotation, replay detection, recovery, idempotency **end-to-end at runtime** (needs valid credentials)
- ❌ Any authenticated admin operation, RBAC denial for a real `admin` vs `super_admin`, or the last-super-admin guards
- ❌ The invitation lifecycle (create → email → accept)
- ❌ A production build artifact (`npm run build` never completed)
- ❌ `npm start` (production server) — unreachable without a successful build
- ❌ Any deployment to Vercel

---

## 8. Local Startup and Vercel Deployment Readiness

### 8.1 Local startup

```bash
cd c:\Users\pc\Desktop\gymmy-backend
npm install                 # Node >= 22, npm >= 10
cp .env.example .env        # then fill in real secrets
npm run dev                 # http://localhost:3000
```

Verify:

```bash
curl http://localhost:3000/api/v1/health
curl http://localhost:3000/api/v1/auth/setup-status
```

Then open **http://localhost:3000** — `/` redirects to `/admin`, which routes to `/admin/setup` on a fresh database or `/admin/login` otherwise.

Secrets must be high-entropy and mutually distinct (`openssl rand -hex 32`); the env validator rejects placeholders and duplicates. `PORT=4000` in `.env` is a **leftover from the Express era and is ignored** — the `dev`/`start` scripts hard-code `-p 3000`, which is also what `FRONTEND_URL` and `ALLOWED_ORIGINS` expect.

Optional CLI bootstrap (dev only): `npm run bootstrap:super-admin`.

| Script                            | Does                                          |
| :-------------------------------- | :-------------------------------------------- |
| `npm run dev`                     | Next dev server, port 3000                    |
| `npm run build`                   | Production build (**currently fails — §7.5**) |
| `npm start`                       | Production server, port 3000                  |
| `npm run typecheck`               | `tsc --noEmit` (**currently fails**)          |
| `npm run lint`                    | ESLint (**currently fails**)                  |
| `npm test`                        | Vitest (**currently fails**)                  |
| `npm run format` / `format:check` | Prettier                                      |
| `npm run bootstrap:super-admin`   | Interactive CLI                               |

### 8.2 Vercel readiness — mostly ready, with real gaps

**Ready:**

- Standard Next.js 16 App Router layout — zero-config detection
- Single origin; no separate backend service, no proxy rewrites
- Connection + in-flight-promise caching on `globalThis` for warm lambdas
- Rate limiting is MongoDB-backed, so it is correct across instances
- `serverExternalPackages: ['argon2','mongoose','mongodb','pino']` keeps native modules out of the bundle
- `.vercelignore` excludes `_migration_backup`, `tests`, `*.md`, `docs`
- Security headers and CSP emitted by `next.config.ts`; HSTS auto-enables in production
- `poweredByHeader: false`

**Gaps:**

1. **No `vercel.json`.** Acceptable with defaults, but there is no pinned region. Placing the function region near the Atlas cluster materially affects latency.
2. **Production env vars not configured.** All of `MONGODB_URI`, `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_SECRET`, `REFRESH_RECOVERY_SECRET`, `FRONTEND_URL`, `ALLOWED_ORIGINS`, `RESEND_API_KEY`, `EMAIL_FROM` must be set in the Vercel dashboard. The validator **will refuse to boot** in production if `COOKIE_SECURE` is false, so set `COOKIE_SECURE=true` and `COOKIE_SAME_SITE` appropriately.
3. **Atlas network access.** Vercel's egress IPs are dynamic; Atlas must allow `0.0.0.0/0` or a configured static-egress option.
4. **`gymmy_dev` is a development database.** Production must point at a separate database. Note the bootstrap CLI hard-codes `gymmy_dev` as the only approved Atlas dev target — production provisioning must use the web `initial-setup` route instead.
5. **Build-output bloat warning (§7.5).** `existsSync()` in `env.ts` causes Turbopack to trace the whole project into the server bundle, including `public/`. Worth gating behind a non-production check or a `turbopackIgnore` comment.
6. **`ALLOW_ATLAS_DEV_BOOTSTRAP=true` in `.env`** must not be carried into production.

### 8.3 Will the Vercel build pass?

**Unresolved — do not assume either way.**

`.vercelignore` excludes `tests`, so those files should never reach the build machine, and `tsc` would then see exactly the include set proven clean in §7.6 (exit 0). On that reasoning the Vercel build **should** succeed where the local build fails.

**This was not verified.** It depends on how Vercel's builder applies `.vercelignore` relative to the TypeScript include globs, and no deployment was performed. Do not treat "local build fails but Vercel will be fine" as established. **Fix the test suite so `npm run build` passes locally** — then the question is moot.

---

## 9. Incomplete Work, Known Issues, and Risks

### 9.1 🔴 Critical — the test suite is entirely non-functional

All 15 test files target the deleted Express app. **0 tests run**, and this single cause fails `typecheck`, `test`, **and** `build`.

**Risk:** the Stage 3.1/3.2/4.1.x/5.2 security test suite — refresh rotation, replay detection, orphan consistency, recovery, bootstrap crash recovery, RBAC — is **completely dormant**. A regression in any of these would be silent. This is the single largest risk in the migration, and it is why §6 is labelled _reviewed_, not _tested_.

**Remediation:** rewrite the suite against Next.js route handlers (invoke exported `GET`/`POST` with a `NextRequest`, or run an HTTP server and use `fetch`), drop `supertest`/`express`, and retarget imports to `@/*`. The old tests in `_migration_backup/gymmy-backend-express-pre-merge/tests/` remain the behavioural specification.

### 9.2 🟠 High — build and lint gates are red

- `npm run build` fails → **no production artifact exists and `npm start` cannot be exercised**
- `npm run lint` fails on 1 auto-fixable error (`import type` in `handler.ts:2`)
- `npm run format:check` fails on 13 files: `next.config.ts`, `src/app/(auth)/admin/setup/page.tsx`, `src/app/admin/users/[id]/page.tsx`, `src/app/admin/users/page.tsx`, `src/lib/api-handlers/{admin,auth}.handlers.ts`, `src/lib/db/database.ts`, `src/lib/http/{apiResponse,handler,security}.ts`, `src/services/{auth,email,invitation}.service.ts`

`lint` and `format` are one `--fix` / `--write` away; the build needs §9.1 resolved.

### 9.3 🟡 Medium — unimplemented endpoints

Eleven route groups return `501 NOT_IMPLEMENTED` with a scheduled-stage message: `auth/forgot-password`, `auth/reset-password`, `auth/verify-email`, `auth/sessions`, `users/account`, and admin `nutrition`, `payments`, `pricing`, `programs`, `subscriptions`, `trials`. Intentional scaffolding, not defects — but **password reset and email verification are absent**, so a locked-out administrator has no self-service recovery path. `EMAIL_FROM` is still the placeholder `Gymmy <no-reply@example.com>`.

### 9.4 🟡 Medium — documentation is stale

`README.md` still describes the project as _"Independent, production-grade Express.js + TypeScript backend"_, with Express 4.x, Helmet, Supertest, port 4000, `tsx watch`, and `node dist/server.js`. **Every instruction in it is now wrong.** `docs/BACKEND_ARCHITECTURE.md` (4 Express references), `docs/AUTHENTICATION_ARCHITECTURE.md`, `docs/openapi.yaml`, and five docs referencing port 4000 are likewise stale. `scripts/README.md` asserts _"No public HTTP endpoint exists for super_admin creation"_ — contradicted by the new `POST /api/v1/auth/initial-setup`. A new operator following current documentation will fail.

### 9.5 🟡 Medium — frontend test configuration is broken

`vitest.config.ts` references `./tests/setup.ts`, which does not exist, and includes `tests/**/*.test.tsx`, of which there are none. The admin dashboard test was left in `_migration_backup/`. The `frontend` project is configuration without content.

### 9.6 🟢 Lower-severity observations

- **Build tracing** — `existsSync()` in `env.ts` pulls the whole project into the server bundle (§7.5).
- **Dead code in the refresh handler** — `auth.handlers.ts` builds an `errRes` that is discarded via `void errRes` before returning `formatted`. Harmless; should be removed.
- **Rate-limit memory fallback** — if MongoDB is unreachable, the limiter silently degrades to per-instance memory, which is far weaker across serverless instances. Deliberate, but worth an explicit alert.
- **Refresh cookie path** — scoped to `/api/v1/auth`, correct for the current layout but a latent trap if auth routes ever move.
- **Stale `PORT=4000`** in `.env`, ignored by every script.
- **`_migration_backup/` (~7 MB incl. two `package-lock.json`)** is `.gitignore`d — so if this tree is ever committed and cloned, the Express reference implementation vanishes. Archive it elsewhere before it is needed.

### 9.7 Recommended order of work

1. Rewrite `tests/` against Next.js route handlers — restores `typecheck`, `test`, **and** `build` at once (§9.1)
2. `npm run lint -- --fix && npm run format` (§9.2)
3. Confirm `npm run build` exits 0, then smoke-test `npm start`
4. Restore the admin dashboard test and `tests/setup.ts` (§9.5)
5. Rewrite `README.md` and `docs/` for the unified architecture (§9.4)
6. Add `vercel.json` with a region; configure production env vars; point production at a non-`gymmy_dev` database (§8.2)
7. Implement password reset and email verification before any real administrator is onboarded (§9.3)
8. Address the `existsSync` tracing warning (§9.6)

---

## 10. Git and Deployment Confirmation

**No Git commit, push, tag, branch, merge, or deployment was performed during this stage or while producing this report.**

Verified directly:

```
$ git -C . rev-parse --is-inside-work-tree
fatal: not a git repository (or any of the parent directories): .git
```

**The project directory is not a Git repository.** There is no `.git/`, no remote, no staged or committed history — a commit or push was not merely avoided, it was not possible. A `.gitignore` exists in anticipation of future initialisation, but no repository has been created.

Likewise:

- No `vercel deploy`, `vercel --prod`, or any other deployment command was run
- No production build artifact was produced (`npm run build` fails — §7.5)
- No environment variables were written to any hosting provider
- No code was published to any external service

**Changes made to the working tree while producing this report:** none to application code, configuration, or dependencies. A temporary `tsconfig.simvercel.json` and its `.tsbuildinfo` were created for the §7.6 control experiment and both were deleted; the directory listing was confirmed clean afterwards. The only file added is this report. The development server on port 3000 was already running and was neither started nor stopped.

---

## Appendix A — Verification Commands

Reproduce every result in §7:

```bash
cd c:\Users\pc\Desktop\gymmy-backend

npm run typecheck     ; echo "exit=$?"   # expect 2  (129 errors, all in tests/)
npm test              ; echo "exit=$?"   # expect 1  (15/15 files fail, 0 tests)
npm run lint          ; echo "exit=$?"   # expect 1  (1 error)
npm run build         ; echo "exit=$?"   # expect 1  (compiles, type check fails)
npm run format:check  ; echo "exit=$?"   # expect 1  (13 files)

# Live probes (server must be running on :3000)
curl -s http://localhost:3000/api/v1/health
curl -s http://localhost:3000/api/v1/auth/setup-status
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/v1/auth/me            # 401
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/v1/nope               # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:3000/api/v1/auth/login \
     -H 'Origin: https://evil.example.com' -H 'Content-Type: application/json' -d '{}'   # 403
```

## Appendix B — Migration Inventory

| Category                                                        |  Count |
| :-------------------------------------------------------------- | -----: |
| API route files (`route.ts`)                                    |     32 |
| Implemented endpoint groups                                     |     21 |
| `501` stub groups                                               |     11 |
| Handler factory modules                                         |      6 |
| Service modules                                                 |      7 |
| Mongoose models                                                 |      6 |
| Repositories                                                    |      3 |
| Zod validation modules                                          |      4 |
| Admin UI pages                                                  |      9 |
| React components                                                |      5 |
| Test files (**none runnable**)                                  |     15 |
| Application source lines (services + handlers + repos + models) | ~5,000 |
| Test lines (**all dormant**)                                    | ~4,800 |

---

_Report produced by static code review, dependency inspection, five executed npm validation commands, one controlled TypeScript experiment, and fourteen live HTTP probes against a running instance. No application code, configuration, or dependency was modified to produce it. Database credentials, cluster hostnames, and API keys are deliberately omitted throughout._
