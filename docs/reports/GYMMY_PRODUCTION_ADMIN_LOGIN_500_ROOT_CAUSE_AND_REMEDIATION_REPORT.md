# GYMMY — Production Admin Login Failure

## Root-Cause Investigation & Safe Remediation

| Field               | Value                                                                                                                                                                     |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workspace           | `C:\Users\pc\Desktop\gymmy-backend`                                                                                                                                       |
| Production URL      | `https://gymmy-backend.vercel.app`                                                                                                                                        |
| Affected page       | `/admin/login`                                                                                                                                                            |
| Local branch / HEAD | `main` / `97622dc5bf474e18bc60434e80fe6358783a5bc7`                                                                                                                       |
| Remote `main`       | `97622dc5bf474e18bc60434e80fe6358783a5bc7` (identical)                                                                                                                    |
| Report date         | 2026-12-29                                                                                                                                                                |
| Status              | **Root cause confirmed and reproduced. Code fix implemented and verified locally. Production NOT yet fixed — a configuration change is required that only you can make.** |
| Git                 | No commit, push, merge or deployment performed.                                                                                                                           |

Findings are labelled **Verified** (I executed or read it myself), **Inferred** (a sound deduction
I could not execute directly), or **Unverifiable here** (needs access I do not have).

---

## 1. Confirmed Root Cause

### 1.1 The symptom was broader than reported

The brief named `/auth/me` and `/auth/setup-status`. I probed the live deployment and found the
failure is **universal across the API**:

| Endpoint                                                      |         Status | Content-Type | Body        |
| :------------------------------------------------------------ | -------------: | :----------- | :---------- |
| `GET /api/v1/health`                                          |        **500** | _(none)_     | **0 bytes** |
| `GET /api/v1/auth/setup-status`                               |        **500** | _(none)_     | **0 bytes** |
| `GET /api/v1/auth/me`                                         |        **500** | _(none)_     | **0 bytes** |
| `OPTIONS /api/v1/health`                                      |        **500** | _(none)_     | **0 bytes** |
| `GET /api/v1/nonexistent-route-xyz` → `/api/v1/[...notFound]` |        **500** | _(none)_     | **0 bytes** |
| `GET /admin/login`                                            |            200 | `text/html`  | renders     |
| `GET /`                                                       | 307 → `/admin` | —            | redirects   |

**Verified.** That table is the whole diagnosis:

- **`/api/v1/health` fails.** It declares `requireDb: false`, requires no authentication and
  touches no model. **This eliminates MongoDB connectivity, model registration, index
  initialization and authentication code as root causes.**
- **The catch-all 404 fails.** Its entire body is `throw new AppError(404, 'ROUTE_NOT_FOUND', …)`.
  A route that cannot even produce a 404 is not failing at anything route-specific.
- **Pages render.** The deployment is live and serving our build.

### 1.2 Two defects, not one

**Defect 1 — the trigger (configuration).** `getRuntimeEnv()` throws `EnvValidationError` in the
Vercel Production environment. The environment schema in `src/lib/config/env.ts` refuses to
produce an `AppEnv` when required variables are missing or invalid.

**Defect 2 — the amplifier (code).** `getRuntimeEnv()` was called **outside** the request
`try`/`catch` in both `createApiHandler` and `createOptionsHandler`. The exception escaped the
handler entirely, so Next.js returned a bare 500: **no error envelope, no request id in the
payload, no CORS headers, and nothing the browser could display.**

Defect 2 is why a one-line configuration mistake presented as a total, undiagnosable API outage.

### 1.3 Proof by elimination

Only three statements ran before the `try` block, on the path of _every_ API route:

```ts
const requestId = resolveRequestId(req); // header read + randomUUID — cannot throw
const env = options.envOverride ?? getRuntimeEnv(); // ← throws EnvValidationError
const logger = options.loggerOverride ?? createLogger(env); // plain pino, no transport
```

**Verified** by `grep`: `getRuntimeEnv()` had exactly two call sites in `src/`, `handler.ts:67`
and `handler.ts:154` — both outside a `try`. `createLogger` is a plain `pino()` call with no
worker transport (a known serverless failure mode, and not present here), and it only runs after
`getRuntimeEnv()` has already succeeded.

### 1.4 Alternatives considered and ruled out

| Hypothesis                                                   | Ruled out because                                                                                                                                                                                                                |
| :----------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MongoDB unreachable / Atlas IP allowlist                     | A DB failure returns **503 `DATABASE_CONNECTION_FAILED`** with a JSON body. We see 500 with an empty body — and `/health` does not connect at all, yet still fails.                                                              |
| Missing indexes (the Stage 6.3.1 defect)                     | Index problems surface as query errors inside a handler, producing a JSON 500. `/health` runs no query.                                                                                                                          |
| Auth code throwing on a missing cookie                       | `/health` and the catch-all require no auth. Locally, unauthenticated `/auth/me` correctly returns **401**, verified in §7.4.                                                                                                    |
| Function failed to initialize (e.g. `argon2` native binding) | Vercel sets `x-vercel-error: FUNCTION_INVOCATION_FAILED` for that. **The header is absent** and `x-matched-path` resolved correctly (`/api/v1/[...notFound]` for the unknown route) — the function loaded and the route matched. |
| Wrong/stale deployment                                       | Responses carry our `next.config.ts` CSP and security headers, so the deployed build is this codebase.                                                                                                                           |
| Missing runtime dependency                                   | All runtime packages (`mongoose`, `argon2`, `pino`, `dotenv`, `jsonwebtoken`, `zod`) are in `dependencies`, not `devDependencies`. **Verified.**                                                                                 |

### 1.5 Which variable is wrong — strong hypothesis, not verified

I could not read your Vercel environment (§3.2), so **the specific variable is Inferred, not
Verified.** The most probable cause, by a wide margin:

The local `.env` contains (non-secret values only):

```
NODE_ENV=development
FRONTEND_URL=http://localhost:3000
ALLOWED_ORIGINS=http://localhost:3000,https://gymmy-beta.vercel.app
COOKIE_SECURE=false
```

Vercel sets `NODE_ENV=production` automatically. If these values were copied into Vercel — the
normal way a first deployment is configured — then `COOKIE_SECURE=false` under
`NODE_ENV=production` hits this rule in `src/lib/config/env.ts:309-315`:

```ts
if (data.NODE_ENV === 'production' && !data.COOKIE_SECURE) {
  ctx.addIssue({
    code: 'custom',
    path: ['COOKIE_SECURE'],
    message: 'COOKIE_SECURE must be true in production',
  });
}
```

Note also that `ALLOWED_ORIGINS` lists **`https://gymmy-beta.vercel.app`**, not
`https://gymmy-backend.vercel.app` — the deployment's own origin is absent. That is a second
configuration fault which would bite immediately after the first is fixed (§9.3).

The same bare-500 signature results from _any_ invalid configuration — a missing
`JWT_ACCESS_SECRET`, a missing `FRONTEND_URL`, an `ALLOWED_ORIGINS` that omits `FRONTEND_URL`.
The fix in §5 makes whichever it is self-reporting, so this no longer has to be guessed.

---

## 2. Exact Affected Files and Code Locations

| File                                        | Location                      | Role                                                                                                                      |
| :------------------------------------------ | :---------------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| `src/lib/http/handler.ts`                   | **line 67** (pre-fix)         | `const env = options.envOverride ?? getRuntimeEnv();` — outside `try`. **Primary defect.** Reached by all 32 route files. |
| `src/lib/http/handler.ts`                   | **line 154** (pre-fix)        | Same defect in `createOptionsHandler`; breaks every CORS preflight.                                                       |
| `src/lib/config/env.ts`                     | **309–315**                   | The rule most likely rejecting the deployment. Correct behaviour — not a bug.                                             |
| `src/lib/config/env.ts`                     | **423–428**                   | `getRuntimeEnv()` — throws `EnvValidationError`; caches only on success.                                                  |
| `src/lib/config/env.ts`                     | **120–134, 135–189, 190–213** | `FRONTEND_URL`, `ALLOWED_ORIGINS`, `JWT_ACCESS_SECRET` — required, no defaults.                                           |
| `src/lib/config/env.ts`                     | **288–294**                   | Cross-field: `ALLOWED_ORIGINS` must include `FRONTEND_URL`.                                                               |
| `src/app/api/v1/auth/me/route.ts`           | 1–8                           | Reported endpoint. Thin wrapper; **contains no defect**.                                                                  |
| `src/app/api/v1/auth/setup-status/route.ts` | 1–8                           | Reported endpoint. Thin wrapper; **contains no defect**.                                                                  |
| `src/lib/db/database.ts`                    | `extractExplicitDatabaseName` | Requires an explicit database name in `MONGODB_URI`. Relevant to §9.                                                      |

Neither reported endpoint is itself at fault. They failed because they share `createApiHandler`
with every other route.

---

## 3. Sanitized Runtime Errors

### 3.1 Reproduced locally — the exact production error

**Verified.** `next start` with `NODE_ENV=production` and `COOKIE_SECURE=false` reproduces the
production signature byte-for-byte:

```
/api/v1/health         -> 500 | content-type=(none) | bytes=0
/api/v1/nonexistent-xyz -> 500 | content-type=(none) | bytes=0
```

Server-side output — **this is what your Vercel Runtime Logs will show**:

```
⨯ [EnvValidationError]: Invalid environment configuration:
      COOKIE_SECURE: COOKIE_SECURE must be true in production
    at .next/server/chunks/[root-of-the-server]__…
    at r5.renderToResponse (next/dist/compiled/next-server/app-route-turbo.runtime.prod.js)
  issues: [ { field: 'COOKIE_SECURE', message: 'COOKIE_SECURE must be true in production' } ]
```

The message names **fields and constraints only — never values**. It is safe to read and to paste.

### 3.2 What I could not obtain, and how you can

**Unverifiable here.** The Vercel CLI is not installed, the project is not linked (no `.vercel/`
directory), and there is no authenticated session. I therefore could **not** retrieve the actual
runtime log, the deployment timestamp, the deployed commit SHA, or the configured environment
variable names.

To retrieve the log yourself:

1. <https://vercel.com> → your team → project **gymmy-backend**.
2. **Logs** tab (or **Deployments** → newest Production deployment → **Runtime Logs**).
3. Set the level filter to **Error**, then reload `https://gymmy-backend.vercel.app/api/v1/health`
   in another tab to generate a fresh entry.
4. Open the newest entry. Expect `EnvValidationError: Invalid environment configuration: …`
   followed by the offending field name.

**That field name is the answer.** The message contains no secret values, so it is safe to share.

To list the configured variable **names** (the dashboard masks values):
**Settings → Environment Variables**, filtered to **Production**.

---

## 4. Classification

| Dimension                 | Verdict                                                                                                                                           |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Configuration-related** | **Yes — this is the trigger.** Vercel Production holds environment values the schema rejects.                                                     |
| **Code-related**          | **Yes — this is the amplifier.** Unguarded `getRuntimeEnv()` turned a config error into an opaque, unloggable 500 on every endpoint. Fixed in §5. |
| Deployment-related        | **No.** The build deployed and serves pages and our security headers correctly.                                                                   |
| Database-related          | **No.** `/health` makes no database call and still failed.                                                                                        |
| Authentication-related    | **No.** The catch-all 404 requires no authentication and still failed.                                                                            |

**Both defects are real.** Fixing only the configuration would restore service but leave the next
misconfiguration equally undiagnosable. Fixing only the code would return a clear 503 instead of
a blank 500 — still an outage. **Both are needed; only you can do the configuration half.**

---

## 5. Changes Implemented

All changes are local and uncommitted. No security control was weakened or removed.

### 5.1 `src/lib/http/handler.ts` — the fix

Environment and logger construction moved **inside** error handling, via one helper used by both
entry points so they cannot drift:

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

`createApiHandler` and `createOptionsHandler` now both begin:

```ts
const runtime = resolveRuntime(options.envOverride, options.loggerOverride);
if (!runtime.env) {
  return buildConfigurationErrorResponse(requestId, runtime.logger, runtime.configError);
}
```

`buildConfigurationErrorResponse` logs at **`fatal`** with the invalid field names and returns a
standard **503 `SERVICE_CONFIGURATION_ERROR`** envelope.

**Why 503 and not 500:** the service is correctly refusing to run misconfigured, which is
unavailability, not an unexpected fault. It also matches the codebase's existing convention for
infrastructure failures (`DATABASE_CONNECTION_FAILED`, `RATE_LIMIT_UNAVAILABLE`).

**Disclosure policy.** Validation messages name fields and constraints but never values, so they
are logged in full. They are still **withheld from production responses** — an unauthenticated
caller learning which secrets a deployment is missing gains reconnaissance for nothing. Outside
production the field names are returned as `details`, mirroring exactly how `AppError` details
are already gated in `handleRouteError`.

### 5.2 `src/lib/config/logger.ts` — `createBootstrapLogger()`

`createLogger` requires an `AppEnv`, so it cannot report the one failure that matters most
operationally: `AppEnv` itself failing to build. The new bootstrap logger has no such dependency,
reads `LOG_LEVEL` directly from `process.env` and validates it against an allowlist (the schema
that would normally guarantee it is precisely what failed), and keeps the **same redaction paths**
as the main logger.

### 5.3 What I deliberately did **not** change

- **`env.ts` validation rules are untouched.** Relaxing `COOKIE_SECURE` in production would ship
  authentication cookies over plaintext. The validation is correct; it was the error _handling_
  that was broken.
- **No change to authentication, refresh-token rotation, CSRF, Origin validation, RBAC, rate
  limiting or session controls.**
- **No change to the login UI.**
- No Super Admin created; no credential reset; no production data touched.

### 5.4 Behaviour change, verified on a real production build

|                | Before      | After                                                                                                                                                     |
| :------------- | :---------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status         | `500`       | `503`                                                                                                                                                     |
| Content-Type   | _(none)_    | `application/json`                                                                                                                                        |
| Body           | **0 bytes** | `{"success":false,"error":{"code":"SERVICE_CONFIGURATION_ERROR","message":"Service is not correctly configured and cannot handle requests."},"meta":{…}}` |
| `X-Request-Id` | header only | header **and** payload `meta.requestId`                                                                                                                   |
| Structured log | none        | `fatal`, correlated by `requestId`                                                                                                                        |

The log line now emitted (**Verified**, real `next build` output):

```json
{
  "level": "fatal",
  "service": "gymmy-nextjs",
  "phase": "bootstrap",
  "requestId": "c3cb6c5c-cf71-4e09-bc55-3a5f3a7bcffe",
  "errorName": "EnvValidationError",
  "invalidFields": ["COOKIE_SECURE"],
  "issues": [{ "field": "COOKIE_SECURE", "message": "COOKIE_SECURE must be true in production" }],
  "msg": "Runtime configuration is invalid; API cannot serve requests"
}
```

Because the admin console is served from the same origin as the API, the browser will now display
this 503 envelope instead of an opaque network failure.

---

## 6. Regression Tests Added

**`tests/runtime-config-failure.security.test.ts` — 8 tests, all passing.**

These drive the **real route modules** with **no `env` override**, so the production code path —
the one that actually reads `process.env` — is the one under test. _A test that injected a valid
env would have passed throughout this incident_, which is exactly why the gap existed. The
environment is made invalid with `vi.stubEnv`, whose explicit `process.env` entries take
precedence over dotenv, so the tests behave identically with or without a developer `.env`.

|   # | Test                                                      | Guards against                                                                                                                                    |
| --: | :-------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
|   1 | `/auth/me` returns a structured 503, not an empty 500     | The first reported endpoint                                                                                                                       |
|   2 | `/auth/setup-status` returns a structured 503             | The second reported endpoint                                                                                                                      |
|   3 | `/health` and the catch-all 404 fail the same way         | The routes that proved the fault sits ahead of all route logic                                                                                    |
|   4 | `OPTIONS` preflight does not throw                        | `createOptionsHandler` — the second unguarded call site                                                                                           |
|   5 | A supplied `x-request-id` reaches both header and payload | Response↔log correlation                                                                                                                          |
|   6 | Production discloses nothing                              | Asserts absence of `COOKIE_SECURE`, `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_SECRET`, `MONGODB_URI`, `mongodb+srv`, `EnvValidationError`, stack frames |
|   7 | Non-production names fields but never values              | Diagnostics without leakage                                                                                                                       |
|   8 | The next request recovers once configuration is corrected | A failed parse must not be cached, or warm instances would keep failing after a fix                                                               |

Existing coverage already present and re-verified: unauthenticated `/auth/me` → 401
(`auth.security.test.ts:530`), and `/auth/setup-status` in both the incomplete and completed
states (`super-admin-web-setup.security.test.ts:54,108`).

All database-backed tests continue to use isolated `mongodb-memory-server` instances. The
`assertConnectedToTestDatabase()` interlock still rejects `gymmy_dev` and any database whose name
does not contain `test`. **No test contacted Atlas.**

---

## 7. Validation Results

### 7.1 Required commands — actual exit codes

|   # | Command                | Exit code | Result |
| --: | :--------------------- | --------: | :----- |
|   1 | `npm run typecheck`    |     **0** | PASS   |
|   2 | `npm test`             |     **0** | PASS   |
|   3 | `npm run lint`         |     **0** | PASS   |
|   4 | `npm run format:check` |     **0** | PASS   |
|   5 | `npm run build`        |     **0** | PASS   |

### 7.2 Test totals

| Scope |   Total |  Passed | Failed | Skipped |
| :---- | ------: | ------: | -----: | ------: |
| Files |      19 |      19 |      0 |       — |
| Tests | **177** | **177** |  **0** |   **0** |

(169 before this stage; +8 from the new regression file. No existing test was modified, skipped
or weakened.)

| File                                          | Passed | Failed |
| :-------------------------------------------- | -----: | -----: |
| `admin-auth-and-dashboard.test.tsx`           |     10 |      0 |
| `admin.security.test.ts`                      |      4 |      0 |
| `auth.security.test.ts`                       |     15 |      0 |
| `bootstrap-crash-recovery.security.test.ts`   |      4 |      0 |
| `bootstrap-super-admin.security.test.ts`      |      6 |      0 |
| `database.integration.test.ts`                |     10 |      0 |
| `env.test.ts`                                 |     13 |      0 |
| `health.test.ts`                              |      4 |      0 |
| `http-security.test.ts`                       |     28 |      0 |
| `invitations.security.test.ts`                |     10 |      0 |
| `lifecycle.test.ts`                           |      8 |      0 |
| `model-indexes.integration.test.ts`           |     11 |      0 |
| `models.unit.test.ts`                         |     16 |      0 |
| `refresh-orphan-consistency.security.test.ts` |      4 |      0 |
| `refresh-recovery.security.test.ts`           |     10 |      0 |
| `refresh-rotation.security.test.ts`           |      6 |      0 |
| **`runtime-config-failure.security.test.ts`** |  **8** |  **0** |
| `super-admin-web-setup.security.test.ts`      |      8 |      0 |
| `user-profile-and-password.security.test.ts`  |      2 |      0 |

### 7.3 Failure path, real production build (`next start`, invalid config)

**Verified.** Identical invalid environment, before and after the fix:

| Endpoint                  | Before                          | After                                                    |
| :------------------------ | :------------------------------ | :------------------------------------------------------- |
| `/api/v1/health`          | `500`, 0 bytes, no content-type | `503`, `application/json`, `SERVICE_CONFIGURATION_ERROR` |
| `/api/v1/nonexistent-xyz` | `500`, 0 bytes, no content-type | `503`, `application/json`, `SERVICE_CONFIGURATION_ERROR` |

### 7.4 Healthy path, real production build (`next start`, valid config)

**Verified** — `NODE_ENV=production`, `COOKIE_SECURE=true`, port 3105:

| Request                                 |  Status | Code                                                                       |
| :-------------------------------------- | ------: | :------------------------------------------------------------------------- |
| `GET /api/v1/health`                    |     503 | `success` — `status: degraded` (cold-start DB probe; pre-existing, see §8) |
| `GET /api/v1/auth/setup-status`         | **200** | `success`                                                                  |
| `GET /api/v1/auth/me` _(no cookie)_     | **401** | `AUTHENTICATION_REQUIRED` — **not 500**                                    |
| `GET /api/v1/admin/users` _(no cookie)_ | **401** | `AUTHENTICATION_REQUIRED`                                                  |
| `GET /api/v1/nonexistent-xyz`           | **404** | `ROUTE_NOT_FOUND`                                                          |
| `OPTIONS /api/v1/auth/me`               | **204** | preflight                                                                  |
| `GET /admin/login`                      | **200** | renders                                                                    |

Both reported endpoints behave correctly under valid configuration. Every server I started was
stopped by PID; the port was confirmed clear afterwards. The pre-existing `next dev` server on
port 3000 was not touched.

### 7.5 Scenario matrix (Stage 3)

|   # | Scenario                           | Result                                       | Covered by                                          |
| --: | :--------------------------------- | :------------------------------------------- | :-------------------------------------------------- |
|   1 | `/auth/me`, no cookie              | **401** `AUTHENTICATION_REQUIRED`            | `auth.security.test.ts:530`; §7.4                   |
|   2 | `/auth/me`, invalid/expired cookie | **401**                                      | `auth.security.test.ts:485-512`                     |
|   3 | `/auth/me`, valid session          | **200**                                      | `auth.security.test.ts`, `refresh-rotation`         |
|   4 | `/setup-status`, setup incomplete  | **200**, `setupRequired: true`               | `super-admin-web-setup.security.test.ts:54`         |
|   5 | `/setup-status`, setup complete    | **200**, `setupRequired: false`              | `super-admin-web-setup.security.test.ts:108`        |
|   6 | Database unavailable               | **503** `DATABASE_CONNECTION_FAILED` (JSON)  | `lifecycle.test.ts`                                 |
|   7 | Missing / invalid configuration    | **503** `SERVICE_CONFIGURATION_ERROR` (JSON) | **`runtime-config-failure.security.test.ts` (new)** |

All isolated: `mongodb-memory-server` only; no production or `gymmy_dev` database used by tests.

---

## 8. Remaining Blockers

|   # | Blocker                                                                                                                                                                                                                                                                                       | Owner          | Severity          |
| --: | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------- | :---------------- |
|   1 | **Production is still down.** The code fix makes the failure _legible_; it cannot supply the missing configuration. Vercel Production environment variables must be corrected.                                                                                                                | **You**        | **Blocking**      |
|   2 | **The exact invalid variable is unconfirmed.** No Vercel CLI, no link, no authenticated session (§3.2). `COOKIE_SECURE` is a strong hypothesis, not a verified fact. One glance at the Runtime Log settles it.                                                                                | **You**        | **Blocking**      |
|   3 | **`ALLOWED_ORIGINS` almost certainly lacks the production origin.** The local value lists `https://gymmy-beta.vercel.app`, not `https://gymmy-backend.vercel.app`. Login would fail with `403 CORS_ORIGIN_DENIED` _after_ blocker 1 is fixed.                                                 | **You**        | High              |
|   4 | **The fix is uncommitted and undeployed.** No commit, push or deploy was performed, per instruction.                                                                                                                                                                                          | You (approval) | Expected          |
|   5 | **Stage 6.3.1's index fix is also undeployed.** It is in the same uncommitted working tree. Until deployed, production creates **no MongoDB indexes** (`autoIndex` is false in production) — including the unique partial index that is the database-level backstop against two Super Admins. | You (approval) | High              |
|   6 | `/api/v1/health` reports `degraded` on a cold start                                                                                                                                                                                                                                           | —              | Low, pre-existing |
|   7 | Atlas Network Access must permit Vercel's egress IPs                                                                                                                                                                                                                                          | You            | Verify            |

---

## 9. Exact Production Deployment Steps

> Do not run any of this until you have approved it. Nothing below has been executed.

### 9.1 First — read the log and confirm the variable (2 minutes, no risk)

Follow §3.2. The `EnvValidationError` names the offending field. Confirm it matches the
hypothesis before changing anything.

### 9.2 Set Vercel Production environment variables

**Settings → Environment Variables**, scope **Production**. Required (no defaults):

| Variable               | Production value                                                                                                                                                                                                   |
| :--------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MONGODB_URI`          | Your Atlas SRV string **including an explicit database name**, e.g. `…mongodb.net/gymmy_dev?retryWrites=true&w=majority`. Without the `/<dbname>` path every DB request fails with `DATABASE_CONFIGURATION_ERROR`. |
| `FRONTEND_URL`         | `https://gymmy-backend.vercel.app`                                                                                                                                                                                 |
| `ALLOWED_ORIGINS`      | `https://gymmy-backend.vercel.app` — **must include `FRONTEND_URL`**                                                                                                                                               |
| `JWT_ACCESS_SECRET`    | ≥32 chars, high-entropy, not a placeholder                                                                                                                                                                         |
| `REFRESH_TOKEN_SECRET` | ≥32 chars, **distinct from `JWT_ACCESS_SECRET`**                                                                                                                                                                   |
| `COOKIE_SECURE`        | **`true`** — or omit it; it defaults to `true` when `NODE_ENV=production`                                                                                                                                          |

Recommended: `REFRESH_RECOVERY_SECRET` (≥32 chars, distinct from both others),
`COOKIE_SAME_SITE=lax`, `LOG_LEVEL=info`. Set `RESEND_API_KEY` and `EMAIL_FROM` only when email
delivery is wanted. Do **not** set `NODE_ENV` — Vercel manages it. Do **not** set `PORT`.

**Do not** copy `COOKIE_SECURE=false`, `FRONTEND_URL=http://localhost:3000` or the
`gymmy-beta` origin from the local `.env`. Those are development values and are the probable
cause of this outage.

### 9.3 Deploy the code fix (requires your approval)

```bash
git add src/lib/http/handler.ts src/lib/config/logger.ts tests/runtime-config-failure.security.test.ts
git commit -m "fix(api): return a structured 503 when runtime configuration is invalid"
git push origin main
```

Vercel redeploys from `main` automatically. Consider including the Stage 6.3.1 changes in the
same deployment (blocker 5).

### 9.4 Run the index initialization step

After the first successful production deployment, with production `MONGODB_URI` exported locally:

```bash
npm run db:ensure-indexes
```

Additive only — it never drops an index or touches a document.

### 9.5 Verify production — the only test that counts

```bash
curl -i https://gymmy-backend.vercel.app/api/v1/health
curl -i https://gymmy-backend.vercel.app/api/v1/auth/setup-status
curl -i https://gymmy-backend.vercel.app/api/v1/auth/me
```

Expected once fixed:

| Endpoint                        | Expected                                                      |
| :------------------------------ | :------------------------------------------------------------ |
| `/api/v1/health`                | `200`, `"status":"ok"`, `"database":{"status":"connected"}`   |
| `/api/v1/auth/setup-status`     | `200`, JSON body                                              |
| `/api/v1/auth/me` _(no cookie)_ | **`401 AUTHENTICATION_REQUIRED`** — a 401 here is **success** |

Then load `https://gymmy-backend.vercel.app/admin/login` and confirm the console is clean.

**If any endpoint returns `503 SERVICE_CONFIGURATION_ERROR`**, the fix is deployed and working as
designed — a variable is still wrong. The Runtime Log will now name it directly.

### 9.6 Rollback

Vercel → **Deployments** → the last good deployment → **⋯ → Promote to Production**. No database
migration is involved, so rollback is clean. Environment-variable changes are independent of
deployments and must be reverted separately if needed.

---

## 10. Final Recommendation

**Do not treat this as fixed.** Per your own instruction, and I agree: production is fixed only
when the deployed endpoints return correctly. Right now they do not.

Recommended order:

1. **Read the Vercel Runtime Log** (§3.2). Two minutes, zero risk, and it converts the one
   remaining inference into a fact. Do this first.
2. **Correct the Production environment variables** (§9.2). This alone will very likely restore
   service, even before any code is deployed.
3. **Verify** with §9.5.
4. **Then deploy the code fix** (§9.3), ideally with the Stage 6.3.1 index work. The fix does not
   restore service by itself — it guarantees the next misconfiguration announces itself in
   seconds instead of presenting as a total, silent outage.
5. **Run `npm run db:ensure-indexes`** (§9.4) before real traffic. Until it runs, production has
   no indexes and no database-level protection against duplicate Super Admins.

Two judgements worth stating plainly:

- **The environment validation is not the bug and must not be relaxed.** It did its job: it
  refused to serve authentication cookies over a non-secure channel. The bug was that a correct
  refusal was reported as an anonymous crash. Weakening `COOKIE_SECURE` to get a green endpoint
  would trade a visible outage for a silent vulnerability.
- **The absence of diagnostics was the expensive part.** A missing variable should cost minutes.
  This cost a full investigation because five hundred bytes of error handling were on the wrong
  side of a `try`. That is now fixed and covered by eight tests.

---

## Confirmations

- **No Git commit, push, merge, tag or deployment was performed.** `HEAD` remains
  `97622dc5bf474e18bc60434e80fe6358783a5bc7`, identical to remote `main`. All changes are
  uncommitted working-tree modifications.
- **No production environment variable was created, read, modified or deleted.** I had no access.
- **No production or `gymmy_dev` data was created, modified, migrated or deleted.** Production
  contact was limited to unauthenticated HTTP `GET`/`OPTIONS` requests against public endpoints,
  all of which returned 500 before reaching any handler.
- **No index was created, dropped or recreated** in any non-test database.
- **No Super Admin was created and no credential was reset.**
- **No secret value appears in this report**, and none was printed to the terminal. Only variable
  _names_ and _constraint messages_ are shown.
- **No security control was removed or weakened.** Authentication, refresh-token rotation, CSRF,
  Origin validation, RBAC, token-version invalidation and fail-closed rate limiting are unchanged.
- **`_migration_backup/` and `C:\Users\pc\Desktop\gymmy-admin` were not deleted or modified.**
- **Only processes I started were stopped**, by PID. The pre-existing `next dev` server on port
  3000 was left running.

### Files created or modified

**Created:** `tests/runtime-config-failure.security.test.ts` (168 lines, 8 tests);
`GYMMY_PRODUCTION_ADMIN_LOGIN_500_ROOT_CAUSE_AND_REMEDIATION_REPORT.md` (this report).

**Modified:** `src/lib/http/handler.ts` (+74/−6); `src/lib/config/logger.ts` (+33).

**Removed:** none.

Stopping here for your review, as instructed.
