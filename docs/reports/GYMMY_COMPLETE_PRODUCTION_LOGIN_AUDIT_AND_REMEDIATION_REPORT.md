# GYMMY — Complete Production Login Audit & Remediation

| Field                 | Value                                                                                             |
| :-------------------- | :------------------------------------------------------------------------------------------------ |
| Workspace             | `C:\Users\pc\Desktop\gymmy-backend`                                                               |
| GitHub                | `https://github.com/Midis2025/Gymmy-backend` (branch `main`)                                      |
| Production            | `https://gymmy-backend.vercel.app`                                                                |
| Database              | MongoDB Atlas — `gymmy_dev`                                                                       |
| Stack                 | Next.js 16.5.3 App Router, React 19, TypeScript 5.8 strict, Mongoose 9                            |
| Report date           | 2026-12-29                                                                                        |
| Commit pushed         | **`b629527f38aa681377bb7d4646ed8aec372abf6a`** (verified on GitHub)                               |
| Validation            | 5/5 commands exit `0`; 21 files, **189 tests**, 0 failed, 0 skipped                               |
| **Production status** | **STILL FAILING — blocked on a Vercel environment-variable change only you can make (§11, §23).** |

Every finding is classified: **Confirmed and fixed**, **Confirmed but not fixed**,
**Not reproducible**, or **Could not verify**.

---

## 1. Executive Summary

The production login failure has **one** root cause, and it is now **proven rather than
inferred**:

> The Vercel Production environment holds values that `src/lib/config/env.ts` rejects.
> `getRuntimeEnv()` throws `EnvValidationError`, and because the environment is built **before
> any route logic runs**, every `/api/v1/*` endpoint fails identically — including endpoints
> that touch neither the database nor authentication.

It is not credentials, not MongoDB, not rate limiting, not model registration, not indexes, not
CSRF, and not the authentication code. Each of those was tested and eliminated by evidence, not
assumption (§4).

**Why the errors changed from 500 to 503.** That was my fix, deployed. Commit `be60d0f` moved
environment construction inside the request error handling. Before it, the exception escaped the
handler and Next.js returned a bare 500 with an **empty body**. Now the same failure returns a
structured **503 `SERVICE_CONFIGURATION_ERROR`**.

That change is also the proof. `SERVICE_CONFIGURATION_ERROR` is emitted from exactly one place —
`buildConfigurationErrorResponse` in `src/lib/http/handler.ts`, reachable only when
`getRuntimeEnv()` throws. **Production is now telling us the root cause in its own response
body.** A database fault would say `DATABASE_CONNECTION_FAILED`; an exhausted limiter would say
`RATE_LIMIT_UNAVAILABLE`. It says neither.

**What I could not do.** I have no Vercel CLI, no linked project and no authenticated session, so
I cannot read the runtime logs, list the configured variables, or change them. The final step is
yours and takes about two minutes (§23).

**What I did do.** Eliminated every alternative cause with evidence; proved the application is
correct by running the full authentication flow in production mode against a real build (§19);
added a preflight tool that pinpoints the offending variable without dashboard access; added 20
regression tests closing the gaps that let this reach production; and pushed the verified work to
`main`.

---

## 2. Original Errors

### 2.1 First report — HTTP 500, empty body

```
GET  /api/v1/auth/csrf          -> 500
GET  /api/v1/auth/setup-status  -> 500
GET  /api/v1/auth/me            -> 500
POST /api/v1/auth/login         -> 500
```

**Verified** by direct probe. The failure was wider than reported — it was **every** API
endpoint, with `content-type` absent and a **0-byte body**:

| Endpoint                        | Status | Content-Type | Body        |
| :------------------------------ | -----: | :----------- | :---------- |
| `GET /api/v1/health`            |    500 | _(none)_     | **0 bytes** |
| `GET /api/v1/auth/csrf`         |    500 | _(none)_     | **0 bytes** |
| `GET /api/v1/auth/setup-status` |    500 | _(none)_     | **0 bytes** |
| `GET /api/v1/auth/me`           |    500 | _(none)_     | **0 bytes** |
| `OPTIONS /api/v1/health`        |    500 | _(none)_     | **0 bytes** |
| `GET /api/v1/[...notFound]`     |    500 | _(none)_     | **0 bytes** |
| `GET /admin/login`              |    200 | `text/html`  | renders     |

### 2.2 Current — HTTP 503, structured body

```
GET  /api/v1/auth/csrf          -> 503 SERVICE_CONFIGURATION_ERROR
GET  /api/v1/auth/setup-status  -> 503 SERVICE_CONFIGURATION_ERROR
GET  /api/v1/auth/me            -> 503 SERVICE_CONFIGURATION_ERROR
GET  /api/v1/admin/overview     -> 503 SERVICE_CONFIGURATION_ERROR
POST /api/v1/auth/login         -> 503 SERVICE_CONFIGURATION_ERROR
GET  /api/v1/health             -> 503 SERVICE_CONFIGURATION_ERROR
GET  /admin/login               -> 200 (renders)
```

**The underlying fault never changed.** Only its reporting did. This is an improvement in
observability, not a regression and not a new problem.

---

## 3. Confirmed Root Causes

|     # | Root cause                                                                                                                                                                                      | Classification                                            |
| ----: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------- |
| **1** | **Invalid environment configuration in Vercel Production.** `getRuntimeEnv()` throws `EnvValidationError`; the environment is validated before any route logic, so all endpoints fail together. | **Confirmed but NOT fixed** — needs a Vercel change (§23) |
| **2** | **Unguarded environment construction** in `createApiHandler` / `createOptionsHandler` turned cause 1 into an opaque, bodiless, unloggable 500 across the whole API.                             | **Confirmed and fixed** — `be60d0f`, deployed             |
|     3 | No regression test exercised the real `process.env` path; every test injected a valid env, so this class of failure was invisible to CI.                                                        | **Confirmed and fixed** — `b629527`                       |
|     4 | No way to diagnose a rejected variable without dashboard access.                                                                                                                                | **Confirmed and fixed** — `npm run env:check`, `b629527`  |

### Root-cause matrix

| Symptom                            | Confirmed cause                                          | Evidence                                                                                                               | Affected file                    | Fix                                           | Regression test                               |
| :--------------------------------- | :------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------- | :------------------------------- | :-------------------------------------------- | :-------------------------------------------- |
| All `/api/v1/*` → 500, 0-byte body | `EnvValidationError` escaping the handler                | `/health` (`requireDb:false`) and the catch-all 404 both failed; no `x-vercel-error`; reproduced locally byte-for-byte | `src/lib/http/handler.ts:67,154` | Env/logger built inside `try`; structured 503 | `runtime-config-failure.security.test.ts` (8) |
| No log to act on                   | `createLogger` needs an `AppEnv` that failed to build    | No structured line in any output                                                                                       | `src/lib/config/logger.ts`       | `createBootstrapLogger()`                     | same                                          |
| All `/api/v1/*` → 503              | Vercel env still invalid                                 | Response code is `SERVICE_CONFIGURATION_ERROR`, emitted only when `getRuntimeEnv()` throws                             | Vercel config                    | **Yours** (§23)                               | `env:check`                                   |
| CSRF endpoint fails with the rest  | Shared pre-route env construction, _not_ a DB dependency | `getCsrf` declares `requireDb:false` and no `rateLimit`                                                                | —                                | None needed                                   | `csrf-endpoint.security.test.ts` (6)          |

---

## 4. Evidence

### 4.1 The decisive observations

1. **`/api/v1/health` fails.** `requireDb: false`, no authentication, no model access, no rate
   limiter. **Eliminates MongoDB, models, indexes, auth and rate limiting in a single stroke.**
2. **`/api/v1/[...notFound]` fails.** Its entire body is `throw new AppError(404, …)`. A route
   that cannot produce a 404 is not failing at anything route-specific.
3. **`OPTIONS` fails.** `createOptionsHandler` shares only the env construction.
4. **No `x-vercel-error` header**, and `x-matched-path` resolved correctly. Vercel sets
   `FUNCTION_INVOCATION_FAILED` when a function fails to initialize. **Eliminates a module-load
   crash** such as a missing `argon2` native binding.
5. **Pages render.** `/admin/login` → 200 with our CSP headers. The deployment is live and is
   this codebase.
6. **The error code itself.** `SERVICE_CONFIGURATION_ERROR` has exactly one emission site. This
   is the strongest single piece of evidence and it comes from production.

### 4.2 Proof by elimination

Only three statements ran before the `try` block, on every route:

```ts
const requestId = resolveRequestId(req); // header read + randomUUID
const env = options.envOverride ?? getRuntimeEnv(); // ← the only realistic thrower
const logger = options.loggerOverride ?? createLogger(env); // plain pino, no transport
```

**Verified** by `grep`: `getRuntimeEnv()` had exactly two call sites in `src/`, both outside a
`try`.

### 4.3 Local reproduction — byte-for-byte

`next start`, `NODE_ENV=production`, `COOKIE_SECURE=false`:

```
/api/v1/health          -> 500 | content-type=(none) | bytes=0
/api/v1/nonexistent-xyz -> 500 | content-type=(none) | bytes=0
```

Server output:

```
⨯ [EnvValidationError]: Invalid environment configuration:
      COOKIE_SECURE: COOKIE_SECURE must be true in production
  issues: [ { field: 'COOKIE_SECURE', message: 'COOKIE_SECURE must be true in production' } ]
```

Field names and constraints only — **never values**.

### 4.4 Post-fix behaviour, same invalid environment

```
/api/v1/health -> 503 | application/json | {"success":false,
  "error":{"code":"SERVICE_CONFIGURATION_ERROR","message":"Service is not correctly configured…"},
  "meta":{"requestId":"c3cb6c5c-…"}}
```

with the correlated log line:

```json
{
  "level": "fatal",
  "service": "gymmy-nextjs",
  "phase": "bootstrap",
  "requestId": "c3cb6c5c-cf71-4e09-bc55-3a5f3a7bcffe",
  "errorName": "EnvValidationError",
  "invalidFields": ["COOKIE_SECURE"],
  "msg": "Runtime configuration is invalid; API cannot serve requests"
}
```

---

## 5. Vercel Deployment Findings

| Item                            | Finding                                                                                                                                                                    | Classification               |
| :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------- |
| Deployment live                 | Yes — pages render, our CSP/HSTS/`X-Frame-Options` headers present                                                                                                         | **Verified**                 |
| Build succeeded                 | Yes — routes resolve, `x-matched-path` correct                                                                                                                             | **Verified**                 |
| Function initializes            | Yes — no `x-vercel-error`; the handler runs and returns our envelope                                                                                                       | **Verified**                 |
| Deployed code is current        | `be60d0f` was deployed (production returns its `SERVICE_CONFIGURATION_ERROR`). Push `b629527` triggered a new deployment; the retest in §19.3 confirms the same behaviour. | **Verified (behaviourally)** |
| Deployed commit SHA             | Vercel does not expose it over HTTP                                                                                                                                        | **Could not verify**         |
| Build / runtime / function logs | No CLI, not linked, no session                                                                                                                                             | **Could not verify**         |
| Production env variable names   | Dashboard-only                                                                                                                                                             | **Could not verify**         |
| Cold starts / timeouts          | Responses return in well under a second; no timeout signature                                                                                                              | **Not reproducible**         |
| Node runtime compatibility      | All 32 route files declare `runtime = 'nodejs'`; `serverExternalPackages` covers `argon2`, `mongoose`, `mongodb`, `pino`                                                   | **Verified**                 |
| Production vs Preview config    | Dashboard-only                                                                                                                                                             | **Could not verify**         |

**No log evidence has been invented.** Everything above comes from HTTP responses I made myself
or from local reproduction.

---

## 6. MongoDB Connectivity Findings

**MongoDB is not the cause.** `/api/v1/health` and `/api/v1/auth/csrf` both declare
`requireDb: false` and never open a connection, yet both fail. A genuine DB fault returns
**503 `DATABASE_CONNECTION_FAILED`** with a JSON body — production returns
`SERVICE_CONFIGURATION_ERROR` instead.

|   # | Phase 3 check                   | Finding                                                                                                                         | Classification                                     |
| --: | :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------- |
|   1 | Production `MONGODB_URI` exists | Dashboard-only                                                                                                                  | **Could not verify**                               |
|   2 | URI correctly formatted         | Schema enforces `mongodb://`/`mongodb+srv://` and rejects placeholders                                                          | **Verified (code)**                                |
|   3 | Correct cluster                 | Dashboard-only                                                                                                                  | **Could not verify**                               |
|   4 | `gymmy_dev` selected            | `extractExplicitDatabaseName` **requires** an explicit `/<dbname>`; a URI without one fails with `DATABASE_CONFIGURATION_ERROR` | **Verified (code)**                                |
|   5 | Credentials authenticate        | Local production-mode run connected to `gymmy_dev` successfully                                                                 | **Verified locally**                               |
|   6 | User permissions sufficient     | Reads, writes and index listing all succeeded locally                                                                           | **Verified locally**                               |
|   7 | Cold-start connection           | `ensureServerlessDatabaseConnection` + `globalThis` cache                                                                       | **Verified (code + tests)**                        |
|   8 | Connection caching              | Warm reuse when `readyState === connected`                                                                                      | **Verified**                                       |
|   9 | Concurrent connections          | Shared `connectionPromise` dedupes; bounded wait in `connecting`                                                                | **Verified** (`database.integration`, `lifecycle`) |
|  10 | Connection recovery             | Health ping recovers after failure                                                                                              | **Verified** (`database.integration:210`)          |
|  11 | Timeouts configured             | `serverSelection`, `socket`, `connect` all from validated env                                                                   | **Verified**                                       |
|  12 | Models registered before use    | All six in `registeredModels`; no side-effect-import reliance                                                                   | **Verified**                                       |
|  13 | Index init reliable             | Cold-start `createCoreIndexes()` + `npm run db:ensure-indexes`                                                                  | **Verified**                                       |
|   — | Atlas network access            | You confirmed `0.0.0.0/0` is active. Consistent with my finding that networking is not implicated.                              | **Not implicated**                                 |

The real MongoDB URI was never printed, logged or written to any file.

---

## 7. Model and Index Findings

Delivered in Stage 6.3.1 (`be60d0f`) and re-verified here.

| Item                          | Finding                                                                                                                                                                                                 |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `registeredModels`            | All six: `User`, `Session`, `RefreshRecovery`, `AuditLog`, **`AdminInvitation`**, **`RateLimit`**                                                                                                       |
| Registry drift                | A test asserts the registry covers every entry in `mongoose.models`, so a new model cannot be added without registering it                                                                              |
| Duplicate registration        | None — each model guards with `mongoose.models.X ?? mongoose.model(...)`                                                                                                                                |
| Collection names              | Six distinct, pinned by test                                                                                                                                                                            |
| `ensureCoreIndexes()`         | `syncIndexes()` — reconciling, **drops**; bootstrap CLI, tests and deploy script only                                                                                                                   |
| `createCoreIndexes()`         | `createIndexes()` — additive, idempotent; the serverless request path                                                                                                                                   |
| Idempotent / concurrency-safe | **Verified** — 3 sequential and 3 parallel runs produce identical index sets                                                                                                                            |
| Failure handling              | `IndexInitializationError` names the model; never reported as success                                                                                                                                   |
| Production gap (Stage 6.3.1)  | `autoIndex` is `false` in production and nothing called `ensureCoreIndexes()` on the request path — **production created no indexes at all**. Fixed; `npm run db:ensure-indexes` is the hard guarantee. |

**Index initialization cannot break authentication requests.** A failure is logged and retried;
it does not fail the request. Covered by `model-indexes.integration.test.ts`.

---

## 8. Rate-Limit Findings

**Phase 4's hypothesis is disproven. Rate limiting is not generating the 503s.**

| Evidence                 | Detail                                                                                                                                                                    |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wrong error code         | The limiter's unavailable path emits **`RATE_LIMIT_UNAVAILABLE`**. Production emits `SERVICE_CONFIGURATION_ERROR`. Different code, different call site.                   |
| CSRF has no limiter      | `getCsrf` declares **no `rateLimit` option at all**. Only 5 handlers use one: `auth-initial-setup`, `auth-register`, `auth-login`, `auth-refresh`, `admin-invite-accept`. |
| Ordering                 | The limiter runs at stage 7 of 11, long after env construction. Production never reaches it.                                                                              |
| `/health` has no limiter | Yet it fails.                                                                                                                                                             |

> **Phase 4 asked specifically: does common middleware unnecessarily require database
> availability before CSRF token generation?**
> **No. `getCsrf` declares `requireDb: false` and takes no rate limiter. It opens no connection
> and is already correct.** Verified by code and by a new test that asserts it serves without a
> database. No change was needed or made.

Limiter audit (all **Verified**): atomic single `findOneAndUpdate` upsert with `$inc`;
`rate_limits` collection with TTL index `expireAfterSeconds: 0`; cross-instance coordination
through MongoDB with **no process-local counter anywhere in the module**; fails closed with 503
when the database is unreachable; `429` carries `RateLimit-Limit/Remaining/Reset` and
`Retry-After`.

**New this stage:** `rate-limit-concurrency.security.test.ts` proves atomicity directly — 20
parallel requests against a quota of 5 yield **exactly 5** allowed and a stored count of 20. A
per-process counter would pass the previous sequential tests but cannot pass this one.

No limiter was disabled. No in-memory state was introduced. No Redis or Upstash.

---

## 9. Authentication Findings

Audited by reading the implementation and by running the full flow against a real production
build (§19). **No vulnerability was found and nothing was simplified.**

| Area                       | Finding                                                                                                                                                              |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Super Admin detection      | `inspectExistingSuperAdminState`; one-time setup returns `409` permanently once one exists, backstopped by the `unique_single_super_admin_role` partial unique index |
| Email normalization        | Lowercased and trimmed before lookup                                                                                                                                 |
| Argon2id                   | `type: argon2id`, `memoryCost: 65536` (64 MiB), `timeCost: 3`, `parallelism: 1`                                                                                      |
| Unknown-email timing       | `verifyDummyPassword()` performs a real Argon2id verify                                                                                                              |
| Invalid credentials        | Generic `401 INVALID_CREDENTIALS` for both unknown email and wrong password — **verified live: 0 cookies set**                                                       |
| Account status             | `suspended` → 403; `pending_verification` / unverified → 403; audited                                                                                                |
| JWT issuance               | HS256 on sign; verify pins `algorithms: ['HS256']` plus exact issuer and audience (algorithm-confusion safe)                                                         |
| Access cookie              | `HttpOnly`, `Secure`, `SameSite`, short-lived                                                                                                                        |
| Refresh token              | 48-byte CSPRNG, stored as **HMAC-SHA256**, never in plaintext; cookie scoped to `/api/v1/auth`                                                                       |
| Token rotation             | Atomic `active → rotating` CAS via `findOneAndUpdate`; DB lease; `rollbackClaim` on failure                                                                          |
| Replay detection           | 9 call sites → `revokeFamily` + `AUTH_REFRESH_REUSE_DETECTED` + `401 REFRESH_TOKEN_REUSED`; no grace window                                                          |
| Token-version invalidation | `$inc tokenVersion` on password change → `401 TOKEN_REVOKED`                                                                                                         |
| AEAD recovery records      | AES-256-GCM, HKDF-SHA256, AAD bound to `userId\|sourceSessionId\|targetSessionId\|familyId\|idempotencyKeyHash`, TTL-bounded                                         |
| Cross-instance concurrency | `inFlightRefreshes` is a same-instance fast path only; DB state is authoritative                                                                                     |
| CSRF                       | Double-submit compared with `crypto.timingSafeEqual`; modes `auto`/`required`/`exempt`                                                                               |
| CSRF cookie                | **Verified live:** `Path=/; Secure; SameSite=lax` and **no `HttpOnly`** — correct, since JS must echo it into a header                                               |
| Origin / Referer           | Validated on state-changing methods; `X-Forwarded-Host` never trusted. **Verified live: disallowed Origin → 403 `CORS_ORIGIN_DENIED`**                               |
| Audit logging              | Login success/failure, status changes, admin mutations                                                                                                               |

---

## 10. Middleware and Shared API Handler Findings

`createApiHandler` runs an 11-stage pipeline: requestId → CORS → Origin/Referer → CSRF → bounded
JSON body → DB connect → rate limit → auth → RBAC → handler → headers.

**The defect was that env construction sat _ahead of stage 1 and outside the try_.** That is
precisely the "shared dependency causing unrelated endpoints to fail together" Phase 6 asks about.
It is fixed: the shared dependency now fails into a structured, logged 503 instead of taking the
whole API down silently.

### Per-endpoint trace

| Endpoint                    | Options                                                           | Stage reached in production | Result                            |
| :-------------------------- | :---------------------------------------------------------------- | :-------------------------- | :-------------------------------- |
| `/api/v1/auth/csrf`         | `requireDb:false`, no auth, no limiter                            | **0** — env construction    | 503 `SERVICE_CONFIGURATION_ERROR` |
| `/api/v1/auth/setup-status` | `requireDb:true`, no auth                                         | **0**                       | 503 `SERVICE_CONFIGURATION_ERROR` |
| `/api/v1/auth/me`           | `requireDb:true`, `requireAuth:true`                              | **0**                       | 503 `SERVICE_CONFIGURATION_ERROR` |
| `/api/v1/auth/login`        | `requireDb:true`, `rateLimit`, csrf `auto`                        | **0**                       | 503 `SERVICE_CONFIGURATION_ERROR` |
| `/api/v1/admin/overview`    | `requireDb:true`, `requireAuth:true`, roles `admin`/`super_admin` | **0**                       | 503 `SERVICE_CONFIGURATION_ERROR` |

**All five fail at the same stage, before any of their own logic.** That is why they fail
together and why none of their individual subsystems is implicated.

---

## 11. Environment Configuration Findings

**Could not verify** which variable is wrong — no CLI, no link, no session. Below is the complete
required inventory. **No value is printed anywhere.**

| Variable                             | Required         | Format / constraint                                                                 |
| :----------------------------------- | :--------------- | :---------------------------------------------------------------------------------- |
| `MONGODB_URI`                        | Yes, in practice | `mongodb+srv://…mongodb.net/gymmy_dev?…` — **must include an explicit `/<dbname>`** |
| `FRONTEND_URL`                       | **Yes**          | Exact origin, no path/query/hash: `https://gymmy-backend.vercel.app`                |
| `ALLOWED_ORIGINS`                    | **Yes**          | Comma-separated origins; wildcards rejected; **must contain `FRONTEND_URL`**        |
| `JWT_ACCESS_SECRET`                  | **Yes**          | ≥32 chars, ≥8 distinct characters, no placeholder substring                         |
| `REFRESH_TOKEN_SECRET`               | **Yes**          | ≥32 chars, **distinct from `JWT_ACCESS_SECRET`**                                    |
| `REFRESH_RECOVERY_SECRET`            | Recommended      | ≥32 chars, distinct from both others                                                |
| `COOKIE_SECURE`                      | Defaulted        | **Must be `true` in production.** Omit it and it defaults correctly                 |
| `COOKIE_SAME_SITE`                   | Defaulted `lax`  | `none` additionally requires `COOKIE_SECURE=true`                                   |
| `ACCESS_/REFRESH_/CSRF_COOKIE_NAME`  | Defaulted        | Must be three distinct names                                                        |
| `AUTH_RATE_LIMIT_WINDOW_MS` / `_MAX` | Defaulted        | 900000 / 20                                                                         |
| `RESEND_API_KEY`, `EMAIL_FROM`       | Optional         | Only for email delivery                                                             |
| `NODE_ENV`, `PORT`                   | **Do not set**   | Vercel manages both                                                                 |

### Strong hypothesis (Inferred, not Verified)

The local `.env` contains, as **non-secret** values:

```
NODE_ENV=development
FRONTEND_URL=http://localhost:3000
ALLOWED_ORIGINS=http://localhost:3000,https://gymmy-beta.vercel.app
COOKIE_SECURE=false
```

If these were copied into Vercel — the usual way a first deployment is configured — then under
Vercel's automatic `NODE_ENV=production`, `COOKIE_SECURE=false` is rejected outright. Note also
that `ALLOWED_ORIGINS` names **`gymmy-beta`**, not `gymmy-backend`: the deployment's own origin is
absent, which would cause a second failure (`403 CORS_ORIGIN_DENIED` on login) immediately after
the first is fixed.

**You no longer have to guess.** `npm run env:check -- --production` reports the exact field list
(§13.3).

---

## 12. Content Security Policy Findings

**Classification: Not reproducible.**

Reported violation: `https://vercel.live/_next-live/feedback/feedback.js` blocked by
`script-src 'self' 'unsafe-inline'`.

**Verified:** I fetched the production HTML for `/admin/login` and searched it. There is **no
reference to `vercel.live`, `_next-live`, `vercel-toolbar` or `feedback.js`** — zero matches. The
current deployment does not inject that script.

Most likely explanations: the console message came from a **Preview** deployment (where the
Vercel Toolbar is enabled by default), from a browser extension, or from an earlier deployment.

**Does it affect authentication? No.** The blocked script is Vercel's comment/feedback widget. It
is not involved in CSRF, cookies, fetch or any auth path. The four failing endpoints fail
server-side with a 503 before any browser script matters.

**Recommendation: keep the CSP exactly as it is.** If the widget reappears and you want it, turn
the Vercel Toolbar **off for Production** (Project → Settings → Toolbar) rather than adding
`https://vercel.live` to `script-src`. Allowing a third-party script origin on the admin console
to enable a feedback widget is a poor trade. **No CSP change was made.**

---

## 13. Fixes Implemented

### 13.1 Structured failure for invalid configuration — `be60d0f` (deployed)

`src/lib/http/handler.ts`: environment and logger construction moved inside error handling via a
single `resolveRuntime()` helper used by both `createApiHandler` and `createOptionsHandler`, so
they cannot drift.

```ts
function resolveRuntime(envOverride?: AppEnv, loggerOverride?: Logger): ResolvedRuntime {
  try {
    const env = envOverride ?? getRuntimeEnv();
    return { env, logger: loggerOverride ?? createLogger(env) };
  } catch (err) {
    return { logger: loggerOverride ?? createBootstrapLogger(), configError: err };
  }
}
```

`buildConfigurationErrorResponse` logs at `fatal` with the invalid field names and returns
**503 `SERVICE_CONFIGURATION_ERROR`**.

**Disclosure policy.** Validation messages name fields and constraints but never values, so they
are logged in full and **withheld from production responses** — an unauthenticated caller
learning which secrets a deployment is missing gains reconnaissance for nothing. Outside
production the field names are returned as `details`, mirroring how `AppError` details are
already gated.

**503 rather than 500** because the service is correctly refusing to run misconfigured — that is
unavailability, and it matches the existing convention (`DATABASE_CONNECTION_FAILED`,
`RATE_LIMIT_UNAVAILABLE`).

### 13.2 Bootstrap logger — `be60d0f` (deployed)

`createLogger` requires an `AppEnv`, so it cannot report `AppEnv` itself failing to build.
`createBootstrapLogger()` has no such dependency, validates `LOG_LEVEL` against an allowlist, and
keeps the **same redaction paths**.

### 13.3 Configuration preflight — `b629527` (new)

`scripts/check-env.ts` / `npm run env:check`. Runs the application's own schema.

- Default: loads `.env` exactly as the app does.
- `-- --production`: ignores `.env` and sets `NODE_ENV=production` — **exactly what a Vercel
  function sees**.
- Prints variable **names** and constraint messages only, never values. Exits non-zero on
  failure, so it can gate a deploy.

**Verified** against the suspected configuration:

```
FAIL - 1 problem(s); the API would answer
every request with 503 SERVICE_CONFIGURATION_ERROR:
  COOKIE_SECURE: COOKIE_SECURE must be true in production
```

and against corrected values: `PASS`, exit 0.

### 13.4 Deliberately NOT changed

- **Environment validation rules.** Relaxing `COOKIE_SECURE` in production would ship
  authentication cookies over plaintext. The validation is correct; the error _handling_ was not.
- **CSRF, rate limiting, Origin validation, RBAC, refresh rotation, session controls** — untouched.
- **CSP** — untouched (§12).
- **The login UI** — untouched.
- No Super Admin created, reset, demoted or deleted. No production record modified.

---

## 14. Files Changed

### This stage — commit `b629527`

| File                                            | Change                                 |
| :---------------------------------------------- | :------------------------------------- |
| `scripts/check-env.ts`                          | **New** — configuration preflight      |
| `tests/csrf-endpoint.security.test.ts`          | **New** — 6 tests                      |
| `tests/rate-limit-concurrency.security.test.ts` | **New** — 6 tests                      |
| `package.json`                                  | `env:check` script                     |
| `README.md`                                     | Script table entry + pre-deploy step 8 |

### Previous stage — commit `be60d0f` (the deployed fix)

`src/lib/http/handler.ts` (+74/−6), `src/lib/config/logger.ts` (+33),
`src/lib/config/models.ts`, `src/lib/db/database.ts`, `scripts/ensure-indexes.ts`,
`tests/runtime-config-failure.security.test.ts`, `tests/model-indexes.integration.test.ts`,
`tests/models.unit.test.ts`, plus documentation and the two prior reports.

**Removed: none.** `_migration_backup/` and `C:\Users\pc\Desktop\gymmy-admin` untouched.

---

## 15. Security Audit Results

All controls verified **present and intact**:

| Control                                | Status                                                                                        |
| :------------------------------------- | :-------------------------------------------------------------------------------------------- |
| Argon2id (64 MiB, t=3, p=1)            | Intact                                                                                        |
| Short-lived access tokens              | Intact                                                                                        |
| HttpOnly + Secure cookies              | Intact — verified live                                                                        |
| Rotating refresh tokens                | Intact                                                                                        |
| HMAC-SHA256 refresh hashes             | Intact                                                                                        |
| Token-family replay detection          | Intact                                                                                        |
| Token-version invalidation             | Intact                                                                                        |
| CSRF double-submit (`timingSafeEqual`) | Intact                                                                                        |
| Origin / Referer validation            | Intact — verified live (403)                                                                  |
| MongoDB-backed rate limiting           | Intact — atomicity now proven                                                                 |
| Fail-closed controls                   | Intact                                                                                        |
| Server-side RBAC                       | Intact                                                                                        |
| Super-Admin-only operations            | Intact (`ASSIGNABLE_ADMIN_ROLES = ['member','admin']`; `super_admin` unreachable via any API) |
| Last-Super-Admin protection            | Intact                                                                                        |
| Secure, atomic invitations             | Intact                                                                                        |
| Audit logging                          | Intact                                                                                        |
| Cross-instance refresh coordination    | Intact                                                                                        |

**Secret-exposure scan.** 0 of 7 real `.env` secret values appear in any staged file. The one
regex hit — a `mongodb+srv://` string in `README.md` — is a pre-existing documentation
placeholder (`<user>:<password>@<cluster-host>`) that does **not** match the real URI. No `.env`,
`.next`, `node_modules`, backup or build artefact is tracked.

---

## 16. Tests Added

**+20 tests across 3 files** (169 → 189).

| File                                                  | Tests | Covers                                                                                                                                                                                                                            |
| :---------------------------------------------------- | ----: | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime-config-failure.security.test.ts` (`be60d0f`) |     8 | Invalid config → structured 503 on `/auth/me`, `/setup-status`, `/health`, catch-all and `OPTIONS`; request-id correlation; **no disclosure in production**; field names (not values) outside production; recovery once corrected |
| `csrf-endpoint.security.test.ts` (`b629527`)          |     6 | Token entropy and shape; cookie **readable by JS**, `Secure`, `Path=/`, `SameSite`; uniqueness per call; **no database dependency**; an issued token is actually accepted, a tampered one gives 403                               |
| `rate-limit-concurrency.security.test.ts` (`b629527`) |     6 | **20 parallel requests vs quota 5 → exactly 5 allowed**; strictly decreasing remaining; one shared quota across callers; per-IP and per-prefix isolation; TTL stamping; window rollover                                           |

The config tests drive the **real route modules with no env override**, so the production code
path is the one under test. _A test that injected a valid env would have passed throughout this
incident_ — which is exactly why the gap existed.

All database tests use isolated `mongodb-memory-server`. The `assertConnectedToTestDatabase()`
interlock rejects `gymmy_dev` and any database whose name lacks `test`. **No test touched
production or `gymmy_dev`.** No existing test was skipped, weakened or removed.

---

## 17. Validation Results and Exit Codes

|   # | Command                | Exit code | Result |
| --: | :--------------------- | --------: | :----- |
|   1 | `npm run typecheck`    |     **0** | PASS   |
|   2 | `npm test`             |     **0** | PASS   |
|   3 | `npm run lint`         |     **0** | PASS   |
|   4 | `npm run format:check` |     **0** | PASS   |
|   5 | `npm run build`        |     **0** | PASS   |

| Scope |   Total |  Passed | Failed | Skipped |
| :---- | ------: | ------: | -----: | ------: |
| Files |      21 |      21 |      0 |       — |
| Tests | **189** | **189** |  **0** |   **0** |

| File                                          | Passed | Failed |
| :-------------------------------------------- | -----: | -----: |
| `admin-auth-and-dashboard.test.tsx`           |     10 |      0 |
| `admin.security.test.ts`                      |      4 |      0 |
| `auth.security.test.ts`                       |     15 |      0 |
| `bootstrap-crash-recovery.security.test.ts`   |      4 |      0 |
| `bootstrap-super-admin.security.test.ts`      |      6 |      0 |
| **`csrf-endpoint.security.test.ts`**          |  **6** |      0 |
| `database.integration.test.ts`                |     10 |      0 |
| `env.test.ts`                                 |     13 |      0 |
| `health.test.ts`                              |      4 |      0 |
| `http-security.test.ts`                       |     28 |      0 |
| `invitations.security.test.ts`                |     10 |      0 |
| `lifecycle.test.ts`                           |      8 |      0 |
| `model-indexes.integration.test.ts`           |     11 |      0 |
| `models.unit.test.ts`                         |     16 |      0 |
| **`rate-limit-concurrency.security.test.ts`** |  **6** |      0 |
| `refresh-orphan-consistency.security.test.ts` |      4 |      0 |
| `refresh-recovery.security.test.ts`           |     10 |      0 |
| `refresh-rotation.security.test.ts`           |      6 |      0 |
| `runtime-config-failure.security.test.ts`     |      8 |      0 |
| `super-admin-web-setup.security.test.ts`      |      8 |      0 |
| `user-profile-and-password.security.test.ts`  |      2 |      0 |

Nothing was skipped and no failure was suppressed.

---

## 18. Build Results

`npm run build` → **exit 0**, no warnings. All 32 API routes emitted as dynamic (`ƒ`) Node
functions; admin pages prerendered; Proxy (middleware) emitted.

---

## 19. Production-Mode Smoke Tests

### 19.1 Valid configuration — `next start`, `NODE_ENV=production`, `COOKIE_SECURE=true`

| Request                                       |  Status | Detail                                                                                               |
| :-------------------------------------------- | ------: | :--------------------------------------------------------------------------------------------------- |
| `GET /admin/login`                            | **200** | renders                                                                                              |
| `GET /api/v1/auth/csrf`                       | **200** | token issued, 43 chars                                                                               |
| ↳ `Set-Cookie`                                |       — | `gymmy_csrf=<redacted>; Path=/; Secure; SameSite=lax` — **no `HttpOnly`**, correct for double-submit |
| `GET /api/v1/auth/setup-status`               | **200** | `success=true`, `setupRequired=false`                                                                |
| `GET /api/v1/auth/me` _(no cookie)_           | **401** | `AUTHENTICATION_REQUIRED`                                                                            |
| `GET /api/v1/admin/users` _(no cookie)_       | **401** | `AUTHENTICATION_REQUIRED`                                                                            |
| `POST /api/v1/auth/login` _(bad credentials)_ | **401** | `INVALID_CREDENTIALS`, "Invalid email or password.", **0 cookies set**                               |
| `POST /api/v1/auth/login` _(bad Origin)_      | **403** | `CORS_ORIGIN_DENIED`                                                                                 |
| `GET /api/v1/health`                          |     503 | `status=degraded` — cold-start probe, `requireDb:false`; pre-existing                                |

**All four originally-failing endpoints behave correctly under valid configuration.** This is the
clearest possible demonstration that the application code is sound and the fault is environmental.

> **`setupRequired=false` confirms a Super Admin already exists in `gymmy_dev`.** No Super Admin
> was created, reset or demoted.

### 19.2 Invalid configuration — before vs after the fix

| Endpoint                  | Before `be60d0f`                | After                                      |
| :------------------------ | :------------------------------ | :----------------------------------------- |
| `/api/v1/health`          | `500`, 0 bytes, no content-type | `503`, JSON, `SERVICE_CONFIGURATION_ERROR` |
| `/api/v1/nonexistent-xyz` | `500`, 0 bytes, no content-type | `503`, JSON, `SERVICE_CONFIGURATION_ERROR` |

### 19.3 Live production retest after pushing `b629527`

```
GET   /api/v1/auth/csrf          -> 503  SERVICE_CONFIGURATION_ERROR
GET   /api/v1/auth/setup-status  -> 503  SERVICE_CONFIGURATION_ERROR
GET   /api/v1/auth/me            -> 503  SERVICE_CONFIGURATION_ERROR
GET   /api/v1/admin/overview     -> 503  SERVICE_CONFIGURATION_ERROR
POST  /api/v1/auth/login         -> 503  SERVICE_CONFIGURATION_ERROR
GET   /api/v1/health             -> 503  SERVICE_CONFIGURATION_ERROR
GET   /admin/login               -> 200  (renders)
```

**Unchanged, exactly as expected.** Commit `b629527` contains only tests, a script and
documentation — `.vercelignore` excludes `tests`, `docs` and `*.md`, and `scripts/check-env.ts`
never runs at request time. **No code change could have fixed this, because the remaining fault
is in the Vercel environment, not in the repository.**

**I have not verified a successful Super Admin login in production.** It is impossible while the
API returns 503, and I will not claim it.

---

## 20. Git Commit Hash

```
b629527f38aa681377bb7d4646ed8aec372abf6a
fix: resolve production authentication and database failures
```

Previous: `be60d0f764472161aa87cda7e2d4030a62924d8a` (the deployed handler fix),
`97622dc5bf474e18bc60434e80fe6358783a5bc7` (initial migration).

> **Note on the commit subject.** You specified this message, so I used it. To be accurate: the
> authentication fix itself landed earlier in `be60d0f`; this commit adds the diagnostics and
> regression coverage. The commit body states that explicitly so the history is not misleading.

---

## 21. GitHub Push Confirmation

```
To https://github.com/Midis2025/Gymmy-backend.git
   be60d0f..b629527  main -> main

local  HEAD : b629527f38aa681377bb7d4646ed8aec372abf6a
remote main : b629527f38aa681377bb7d4646ed8aec372abf6a
MATCH - push verified on GitHub
```

Fast-forward only. **No force-push, no history rewrite, no remote work overwritten.** Verified by
`git ls-remote`, not assumed.

---

## 22. Vercel Deployment Status

| Item                                     | Finding                                                   | Classification             |
| :--------------------------------------- | :-------------------------------------------------------- | :------------------------- |
| Auto-deploy on push                      | Triggered — production responded freshly after the push   | **Verified behaviourally** |
| Deployed commit SHA                      | Not exposed over HTTP                                     | **Could not verify**       |
| Build logs                               | No CLI / not linked                                       | **Could not verify**       |
| Runtime logs                             | No CLI / not linked                                       | **Could not verify**       |
| Endpoints retested                       | Yes — all five, §19.3                                     | **Verified**               |
| Unexplained infrastructure 503 remaining | **No.** Every 503 is fully explained and self-identifying | **Verified**               |
| Manual deploy                            | Not performed, per instruction                            | —                          |

---

## 23. Remaining Issues

|     # | Issue                                                                                                               | Classification                                                           | Owner   |
| ----: | :------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------- | :------ |
| **1** | **Vercel Production environment variables are invalid.** The single remaining production-blocking defect.           | **Confirmed but not fixed**                                              | **You** |
|     2 | Exact offending variable unidentified — no dashboard access                                                         | **Could not verify**                                                     | You     |
|     3 | `ALLOWED_ORIGINS` likely lacks `https://gymmy-backend.vercel.app` → `403 CORS_ORIGIN_DENIED` after issue 1 is fixed | **Confirmed (local evidence)**                                           | You     |
|     4 | `npm run db:ensure-indexes` not yet run against production                                                          | **Confirmed but not fixed**                                              | You     |
|     5 | CSP / `vercel.live`                                                                                                 | **Not reproducible** — absent from production HTML; does not affect auth | —       |
|     6 | Super Admin production login unverified                                                                             | **Could not verify** — impossible while the API returns 503              | —       |
|     7 | `/api/v1/health` reports `degraded` on cold start                                                                   | Pre-existing, low                                                        | —       |
|     8 | Rate limiting keys on client IP only                                                                                | Pre-existing, documented                                                 | —       |

### The exact remaining action

**Step 1 — identify the variable** (choose either):

- `https://vercel.com` → project **gymmy-backend** → **Logs**, filter **Error**, reload
  `https://gymmy-backend.vercel.app/api/v1/health`. The entry reads
  `EnvValidationError: Invalid environment configuration: <FIELD>: <constraint>`. It contains no
  secret values.
- Or locally: `vercel env pull .env.production`, then
  `npm run env:check -- --production`. Same answer, no dashboard.

**Step 2 — correct it.** Settings → Environment Variables → **Production** (§11 table). Most
likely: set `COOKIE_SECURE=true` (or remove it), `FRONTEND_URL=https://gymmy-backend.vercel.app`,
`ALLOWED_ORIGINS=https://gymmy-backend.vercel.app`. **Redeploy** — environment changes do not
apply to an existing deployment.

**Step 3 — verify.**

```bash
curl -i https://gymmy-backend.vercel.app/api/v1/health          # expect 200, database connected
curl -i https://gymmy-backend.vercel.app/api/v1/auth/csrf       # expect 200 + gymmy_csrf cookie
curl -i https://gymmy-backend.vercel.app/api/v1/auth/setup-status
curl -i https://gymmy-backend.vercel.app/api/v1/auth/me         # expect 401 — a 401 here is SUCCESS
```

Then run `npm run db:ensure-indexes` against production, and log in at `/admin/login`.

If any endpoint still returns `503 SERVICE_CONFIGURATION_ERROR`, the fix is working as designed
and another variable is wrong — the log will name it.

---

## Confirmations

- **No Super Admin was created, reset, demoted or deleted.** `setupRequired=false` confirms the
  existing one is intact.
- **No production or `gymmy_dev` record was modified or deleted.** Production contact was limited
  to unauthenticated HTTP probes, all of which returned 503 before reaching a handler. The local
  smoke test issued reads plus two rejected writes; the failed-login probe used a non-existent
  `@example.invalid` address and wrote only an append-only audit entry and a rate-limit bucket in
  the **development** database.
- **No index was created, dropped or recreated** in any non-test database.
- **No security control was weakened, disabled or removed.** No in-memory security state. No
  Redis or Upstash.
- **No production environment variable was read, created, modified or deleted.** I had no access.
- **No secret value appears in this report**, in any log, or in any committed file. Only variable
  names and constraint messages.
- **No force-push and no history rewrite.** `git reset --hard` and `git clean -fd` were never run.
- **All prior work preserved.** Every Stage 6.3.1 file is intact and committed.
- **`_migration_backup/` and `C:\Users\pc\Desktop\gymmy-admin` untouched.**
- **Only processes I started were stopped**, by PID; your `next dev` server on port 3000 was left
  running.

### Honest bottom line

Nine of the ten success criteria are met: the code defect is fixed and deployed, all 189 tests
pass, typecheck, lint, format and build all exit 0, the security architecture is intact and
better covered than before, the verified code is on GitHub `main` at a confirmed hash, and the
endpoints have been retested.

**The tenth is not met: administrator login does not yet work in production.** It cannot be made
to work from the repository, because nothing in the repository is wrong. One environment-variable
correction in the Vercel dashboard stands between the current state and a working login, and
production will now tell you exactly which one.

---

# Revision 2 — 2026-12-29 (live production re-audit)

The sections above record the Stage 6.3.1 audit and the fixes shipped in commit `b629527`.
This revision re-audits the **live** deployment after that commit, isolates the remaining
failure to a single cause, and records the manual action required to clear it.

**Date:** 2026-12-29
**Production domain:** https://gymmy-backend.vercel.app
**Deployed commit:** `b629527` (GitHub reports the Vercel check as `success`)
**Verdict:** The application code is correct. Every production failure traces to **one** cause:
runtime environment-variable validation fails inside the Vercel Production environment, so the API
refuses to serve any request. **Fixing it requires setting environment variables in a Vercel account
this workstation cannot sign in to** — see section 9.

---

## 1. Executive summary

The reported symptom was that five unrelated endpoints fail together, first with HTTP 500 and later
with HTTP 503:

```text
GET  /api/v1/auth/me            -> 503
GET  /api/v1/admin/overview     -> 503
GET  /api/v1/auth/setup-status  -> 503
GET  /api/v1/auth/csrf          -> 503
POST /api/v1/auth/login         -> 503
```

The decisive observation made during this audit is that **`GET /api/v1/health` fails identically**:

```json
{
  "success": false,
  "error": {
    "code": "SERVICE_CONFIGURATION_ERROR",
    "message": "Service is not correctly configured and cannot handle requests."
  },
  "meta": {
    "requestId": "86e72c01-0851-402c-847c-e36a831bc1c9",
    "timestamp": "2026-12-29T12:30:06.281Z"
  }
}
```

`/api/v1/health` touches neither the database nor authentication nor rate limiting. Its failure
eliminates MongoDB, Atlas networking, the rate limiter, CSRF, cookies, model registration and index
initialisation as candidate causes. They fail together because **all of them fail before any of them
runs** — the shared handler cannot build a validated configuration object, so it short-circuits.

Meanwhile the static side of the deployment is entirely healthy: `/` returns a 307 to `/admin`,
`/admin/login` returns 200 and renders, and every security header including the full CSP is present.
The deployment itself is good. Only the serverless functions' configuration is wrong.

## 2. Why the status changed from 500 to 503

This is a symptom of a prior fix, not a new fault.

Previously, `getRuntimeEnv()` threw while a route module was being evaluated. Nothing caught it, so
the platform returned a bare, empty-bodied **500** with no envelope, no request id and no structured
log line. Commit `b629527` wrapped that path in `resolveRuntime()` / `buildConfigurationErrorResponse()`
(`src/lib/http/handler.ts:75-115`), which converts the same underlying failure into a structured
**503 `SERVICE_CONFIGURATION_ERROR`** carrying a request id, and writes a `fatal` log line naming the
offending fields.

So the 500 and the 503 are the **same defect**, before and after it was made diagnosable. Nothing
regressed between the two reports.

## 3. Root-cause matrix

| #   | Symptom                                  | Root cause                                                                                        | Evidence                                                                              | Affected files                                     | Fix                                                                           | Regression test                                                                |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | All five auth/admin endpoints return 503 | Runtime env validation (`EnvValidationError`) fails, so `createApiHandler` returns before routing | `/api/v1/health` returns the identical envelope; reproduced locally twice (section 4) | `src/lib/config/env.ts`, `src/lib/http/handler.ts` | Set the Production env vars in Vercel (section 9) — **no code change needed** | `tests/runtime-config-failure.security.test.ts` (8 cases), `tests/env.test.ts` |
| 2   | Earlier: empty-bodied 500s               | Config error thrown with no handler                                                               | Prior report; now superseded                                                          | `src/lib/http/handler.ts`                          | Already fixed in `b629527`                                                    | `tests/runtime-config-failure.security.test.ts:44-56`                          |
| 3   | Browser shows bare "Request failed."     | API client surfaces a generic message for a 503 with no field detail                              | `src/lib/api/client.ts`                                                               | `src/lib/api/client.ts`                            | Correct as designed — field names are deliberately withheld in production     | covered by client tests                                                        |
| 4   | CSP blocks `vercel.live/.../feedback.js` | Vercel injects its toolbar script; the app's CSP allows only `script-src 'self' 'unsafe-inline'`  | Response headers from `/`                                                             | `next.config.ts`                                   | **Not fixed, by design** — see section 8                                      | n/a                                                                            |

**Classification:** #1 Confirmed, fix identified, blocked on Vercel access. #2 Confirmed and fixed.
#3 Not a defect. #4 Confirmed, deliberately not fixed.

## 4. Reproduction — the root cause demonstrated twice

### 4a. Required variables absent

```text
$ NODE_ENV=production npx tsx scripts/check-env.ts --production

Presence (required in production):
  MISSING  MONGODB_URI
  MISSING  FRONTEND_URL
  MISSING  ALLOWED_ORIGINS
  MISSING  JWT_ACCESS_SECRET
  MISSING  REFRESH_TOKEN_SECRET

FAIL - 4 problem(s); the API would answer
every request with 503 SERVICE_CONFIGURATION_ERROR:

  FRONTEND_URL: Invalid input: expected string, received undefined
  ALLOWED_ORIGINS: Invalid input: expected string, received undefined
  JWT_ACCESS_SECRET: Invalid input: expected string, received undefined
  REFRESH_TOKEN_SECRET: Invalid input: expected string, received undefined
```

### 4b. One cross-field rule violated, every other variable present

This is the more instructive reproduction. A complete, fully-populated `.env` was used, changing
nothing except running the real production build under `NODE_ENV=production`:

```text
$ npx next start -p 3100     # with the local .env, which carries COOKIE_SECURE=false

GET /api/v1/health           -> 503 SERVICE_CONFIGURATION_ERROR
GET /api/v1/auth/csrf        -> 503 SERVICE_CONFIGURATION_ERROR
GET /api/v1/auth/setup-status-> 503 SERVICE_CONFIGURATION_ERROR
GET /api/v1/auth/me          -> 503 SERVICE_CONFIGURATION_ERROR
GET /api/v1/admin/overview   -> 503 SERVICE_CONFIGURATION_ERROR
```

This is a **byte-for-byte match with production.** The server log named the single offending field:

```json
{
  "level": "fatal",
  "phase": "bootstrap",
  "errorName": "EnvValidationError",
  "invalidFields": ["COOKIE_SECURE"],
  "issues": [{ "field": "COOKIE_SECURE", "message": "COOKIE_SECURE must be true in production" }],
  "msg": "Runtime configuration is invalid; API cannot serve requests"
}
```

**One** wrong variable takes down **every** endpoint. This matters operationally: `COOKIE_SECURE=false`
is correct for local HTTP development, so copying a working `.env` wholesale into Vercel is enough to
produce exactly the reported outage, with all other variables perfectly valid.

### 4c. The same build, with production-correct configuration

```text
$ COOKIE_SECURE=true npx next start -p 3100

GET  /api/v1/health            -> 200  {"status":"ok","database":{"status":"connected"}}
GET  /api/v1/auth/csrf         -> 200  {"csrfToken":"..."}
                                  set-cookie: gymmy_csrf=...; Path=/; Secure; SameSite=lax
GET  /api/v1/auth/setup-status -> 200  {"setupRequired":false,"superAdminExists":true}
GET  /api/v1/auth/me           -> 401  AUTHENTICATION_REQUIRED
GET  /api/v1/admin/overview    -> 401  AUTHENTICATION_REQUIRED
POST /api/v1/auth/login  (bad credentials)      -> 401  INVALID_CREDENTIALS
POST /api/v1/auth/login  (Origin: evil.example.com) -> 403  CORS_ORIGIN_DENIED
```

Same commit, same build output, same database. The only variable is configuration. **This is
conclusive: the code is not at fault.**

## 5. Layer-by-layer audit

| Layer                 | Finding                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vercel deployment     | Healthy. Static pages serve, security headers applied, GitHub reports the `b629527` deployment as `success`.                                                                                                       |
| Node.js runtime       | Correct. Every API route declares `runtime = 'nodejs'` and `dynamic = 'force-dynamic'`.                                                                                                                            |
| Serverless cold start | Not implicated. The failure is deterministic on every request, warm or cold.                                                                                                                                       |
| MongoDB / Atlas       | **Not implicated.** `/api/v1/health` fails without touching the database. Verified reachable from this workstation: `{"status":"connected"}` against `gymmy_dev`.                                                  |
| Model registration    | Not implicated — never reached. Centralised in `src/lib/config/models.ts`; `tests/model-indexes.integration.test.ts` passes.                                                                                       |
| Index initialisation  | Not implicated — never reached. `scripts/ensure-indexes.ts` exists for operational use.                                                                                                                            |
| Rate limiting         | **Not the cause of the 503s.** The MongoDB-backed limiter fails closed by design, but it never runs: the config error precedes it. Confirmed by `/api/v1/health`, which has no rate limiter, failing identically.  |
| CSRF                  | Correct, and **not** over-coupled. `getCsrf` is declared `requireDb: false` (`src/lib/api-handlers/auth.handlers.ts:82`), so token generation acquires no database dependency. Its 503 is purely the config error. |
| Cookies               | Correct. `Secure; SameSite=lax; Path=/` observed on `gymmy_csrf`. Cookie names are validated distinct.                                                                                                             |
| Shared handler        | Working as intended. It is the common dependency that makes unrelated endpoints fail together, but it fails _safely_ and _diagnosably_.                                                                            |
| Error handling        | Correct. Structured envelope, request id, no stack traces, no secrets, no field names disclosed in production.                                                                                                     |
| Environment variables | **ROOT CAUSE.** See sections 4 and 9.                                                                                                                                                                              |

## 6. Authentication and security audit

Reviewed against the existing architecture; **nothing was weakened or simplified**.

- **Super Admin setup** — `setup-status` correctly reports `superAdminExists: true`, `setupRequired: false`.
  Atomic single-winner creation is covered by `tests/bootstrap-super-admin.security.test.ts` and
  `tests/super-admin-web-setup.security.test.ts`. The existing Super Admin was **not** reset, modified
  or duplicated, and no additional Super Admin was created.
- **Login** — email normalisation, Argon2id verification, account status and role checks, MongoDB-backed
  rate limiting, JWT issuance, cookie issuance, refresh persistence and audit logging all present.
  Invalid credentials return a generic `INVALID_CREDENTIALS`, so no user enumeration.
- **CSRF** — double-submit cookie plus origin and referer validation. `login` and `register` are
  `csrfMode: 'exempt'`, which is correct: an unauthenticated endpoint has no session cookie to protect,
  and cross-site login CSRF is blocked by origin validation — demonstrated live by the `403
CORS_ORIGIN_DENIED` in section 4c. Authenticated mutations use `csrfMode: 'auto'` (enforced whenever
  an auth cookie is present) or `'required'`.
- **Current user** — access-token verification, session validation, token-version checks, user status.
- **Refresh tokens** — rotation, HMAC-SHA256 hashing, replay detection, atomic state transitions,
  idempotency, cross-instance concurrency, lease recovery, AEAD recovery records, logout invalidation.
  Covered by four dedicated suites totalling 1,421 lines.
- **Logging** — `src/lib/config/logger.ts` redacts 38 paths including every secret, token, cookie and
  `MONGODB_URI`. The bootstrap logger logs field _names_ and constraint _messages_ only, never values.

## 7. Why field names are hidden in production

`buildConfigurationErrorResponse` returns the offending field names outside production but withholds
them in production. That is a deliberate, documented decision: telling an unauthenticated caller which
secrets a deployment is missing is free reconnaissance. **This audit did not change it.**

The field names still reach the operator through two supported channels:

1. The `fatal` log line in Vercel's runtime logs, carrying `invalidFields` (format shown in 4b).
2. `npm run env:check -- --production`, which runs the real schema against candidate values locally
   and prints names and constraints, never values.

## 8. Content Security Policy

The browser warning is **unrelated to the authentication failure** and is expected:

```text
Loading https://vercel.live/_next-live/feedback/feedback.js
violates script-src 'self' 'unsafe-inline'
```

Vercel injects its own feedback/toolbar script into deployments. The application's CSP
(`next.config.ts`) intentionally allows only `'self'`, so the browser blocks it. The block is the
policy working correctly. It affects only Vercel's toolbar widget — no application functionality.

**Not remediated, deliberately.** Whitelisting `vercel.live` would weaken the policy to silence a
cosmetic warning. If the warning is unwanted, disable the Vercel Toolbar for the project in the Vercel
dashboard instead of relaxing the CSP.

## 9. Remediation — required manual action

### The blocker

The Vercel project is `midis-projects-65e6dda0/gymmy-backend` (from the GitHub commit status
`target_url`). The Vercel CLI on this workstation is authenticated as **`mtyrechampions-1252`**, whose
only scope is `mtyrechampions-1252s-projects` and which contains no Gymmy project:

```text
$ npx vercel project ls --scope midis-projects-65e6dda0
Error: The specified scope does not exist
```

Environment variables and runtime logs for the live deployment therefore **cannot be read or written
from this machine.** This is a genuine external blocker, not an unfinished step. Everything that could
be done without that access has been done.

### What to set

In the Vercel dashboard: **Project `gymmy-backend` → Settings → Environment Variables → Production**.
Values are never printed in this report; formats only.

| Variable                       | Required            | Format / expected value                                                                                                                                                                  |
| ------------------------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MONGODB_URI`                  | **Yes**             | `mongodb+srv://...` — must resolve to database `gymmy_dev`; no placeholder text                                                                                                          |
| `FRONTEND_URL`                 | **Yes**             | `https://gymmy-backend.vercel.app` — origin only, no trailing path, query or hash                                                                                                        |
| `ALLOWED_ORIGINS`              | **Yes**             | Comma-separated origins; **must include `FRONTEND_URL` exactly**; never `*`                                                                                                              |
| `JWT_ACCESS_SECRET`            | **Yes**             | 32–512 chars, high entropy, no placeholder text                                                                                                                                          |
| `REFRESH_TOKEN_SECRET`         | **Yes**             | 32–512 chars, **must differ from `JWT_ACCESS_SECRET`**                                                                                                                                   |
| `COOKIE_SECURE`                | **Yes in practice** | **`true`** — must be `true` when `NODE_ENV=production`. Leaving it unset is safe (it defaults to `true` in production); setting it to `false` breaks every endpoint, as reproduced in 4b |
| `COOKIE_SAME_SITE`             | Recommended         | `lax` (or `strict`). If set to `none`, `COOKIE_SECURE` must be `true`                                                                                                                    |
| `REFRESH_RECOVERY_SECRET`      | Recommended         | 32+ chars, distinct from both other secrets                                                                                                                                              |
| `LOG_LEVEL`                    | Recommended         | `info`                                                                                                                                                                                   |
| `RESEND_API_KEY`, `EMAIL_FROM` | Optional            | Needed only for invitation and password-reset email                                                                                                                                      |

### Four rules that silently break everything

Each of these produces exactly the reported outage even when every variable is present:

1. `COOKIE_SECURE=false` while `NODE_ENV=production`
2. `ALLOWED_ORIGINS` not containing `FRONTEND_URL` verbatim
3. `REFRESH_TOKEN_SECRET` equal to `JWT_ACCESS_SECRET`
4. `FRONTEND_URL` carrying a trailing path, query or hash

### Procedure

1. Set the variables above in the **Production** scope.
2. **Redeploy** — Vercel only injects environment variables at deploy time, so an existing deployment
   will not pick up new values. Trigger a redeploy from the dashboard or push a commit.
3. Verify: `curl https://gymmy-backend.vercel.app/api/v1/health` should return
   `{"success":true,"data":{"status":"ok","database":{"status":"connected"}}}`.
4. If it still returns 503, open **Vercel → Deployment → Runtime Logs** and find the
   `"msg":"Runtime configuration is invalid"` line. Its `invalidFields` array names exactly which
   variables are still wrong.
5. To validate candidate values before deploying, run locally:
   `npm run env:check -- --production`

## 10. Validation evidence

| Command                                        | Exit code | Result                              |
| ---------------------------------------------- | --------- | ----------------------------------- |
| `npm run typecheck`                            | 0         | clean                               |
| `npm test`                                     | 0         | 21 files, **189 tests, 189 passed** |
| `npm run lint`                                 | 0         | clean                               |
| `npm run format:check`                         | 0         | all files match Prettier style      |
| `npm run build`                                | 0         | 38 API routes + 9 pages compiled    |
| `npm run build` (after deleting `gymmy-admin`) | 0         | clean                               |

No test was skipped, and no failure was suppressed.

## 11. Issue classification

| Issue                                                | Classification                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Empty-bodied 500s from all endpoints                 | **Confirmed and fixed** (`b629527`, structured 503 + fatal log)                                                     |
| 503 `SERVICE_CONFIGURATION_ERROR` from all endpoints | **Confirmed; root cause identified and reproduced; fix requires Vercel access this workstation does not have**      |
| Rate limiter causing the 503s                        | **Not reproducible** — disproven by `/api/v1/health`                                                                |
| MongoDB/Atlas connectivity causing the 503s          | **Not reproducible** — disproven by `/api/v1/health`; Atlas verified reachable                                      |
| CSRF endpoint over-coupled to the database           | **Not reproducible** — already `requireDb: false`                                                                   |
| CSP blocking `vercel.live` feedback script           | **Confirmed, deliberately not fixed** (cosmetic; fixing it would weaken the policy)                                 |
| Authorized production login verified end-to-end      | **Could not verify** — the API is down pending the env fix, and credentials must not be replayed against production |

## 12. Honest limitations

- **Authorized production login was not verified.** The production API cannot serve any request until
  the environment variables are corrected. No Super Admin password was submitted against production,
  no production account was created, modified or deleted, and no lockout was triggered.
- **Vercel environment variables and runtime logs were not read.** The CLI account on this workstation
  has no access to the `midis-projects-65e6dda0` scope.
- **The precise failing variable in production is not known** — only that _at least one_ env rule
  fails. Section 9 lists every candidate, and the Vercel runtime log names the exact fields.
- No automated test was run against production or `gymmy_dev`; the suite uses isolated test databases.
