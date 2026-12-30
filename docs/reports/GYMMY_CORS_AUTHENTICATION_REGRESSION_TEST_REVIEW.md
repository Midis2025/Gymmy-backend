# GYMMY — CORS & Authentication Regression Test Review

> **Resolution Update (2026-12-30):** Vercel Production environment variables have since been updated by the owner and live Super Admin login is verified working on `https://gymmy-backend.vercel.app`.

| Field                       | Value                                                                           |
| :-------------------------- | :------------------------------------------------------------------------------ |
| File Reviewed               | `tests/production-cors-auth.security.test.ts`                                   |
| Workspace                   | `C:\Users\pc\Desktop\gymmy-backend`                                             |
| Canonical Production Origin | `https://gymmy-backend.vercel.app`                                              |
| Review Outcome              | **Remediated & Verified Locally** (no commit, push, or Vercel deploy performed) |

---

## 1. Issues Identified During Review

1. **Duplicate `describe` block (Task 1):** Two identical `describe('Real Next.js route.ts exports & proxy.ts pipeline (no envOverride)')` blocks existed back-to-back in `tests/production-cors-auth.security.test.ts`, inflating test count from 6 to 8 without adding coverage.
2. **Disconnected `proxy()` call (Task 2):** The original integration test called `proxy(new NextRequest(...))` and discarded the returned `NextResponse` instead of propagating its `x-middleware-request-*` header mutations (`x-request-id`) into the downstream `route.ts` handler call.
3. **Incomplete `process.env` isolation (Task 3):** `stubRealProductionProcessEnv()` only set `buildTestRawEnv()` keys plus a subset of fields, leaving optional environment variables (such as `COOKIE_DOMAIN`, cookie names, and `RESEND_API_KEY`) open to fallback values from a developer `.env` via `dotenv.config({ override: false })`.
4. **Hardcoded CSRF cookie name (Task 4):** The real-route test hardcoded `jar.get('gymmy_csrf')` instead of reading `CSRF_COOKIE_NAME` from validated environment configuration.

---

## 2. Changes Made

- **Removed duplicate `describe` block** in `tests/production-cors-auth.security.test.ts`, leaving 6 distinct, non-redundant tests.
- **Hardened `dispatchThroughProxyPipeline()` helper** that:
  1. Invokes `proxy(NextRequest)` (`src/proxy.ts`).
  2. Applies Next.js's `x-middleware-override-headers` + `x-middleware-request-*` forwarding contract (`x-request-id`) onto the downstream `NextRequest`.
  3. Dispatches the downstream `NextRequest` to the real Next.js `route.ts` export (`OPTIONS`, `GET`, `POST`).
  4. Asserts end-to-end `X-Request-Id` header and `meta.requestId` matching across `proxy.ts` → `createApiHandler` → JSON envelope, while keeping CORS (`Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials`, `Access-Control-Allow-Methods`, `Access-Control-Allow-Headers`) completely unmocked.
- **Hardened `stubRealProductionProcessEnv()`**:
  - Calls `vi.unstubAllEnvs()` before explicitly stubbing all 32 keys of `envSchema` (`NODE_ENV`, `PORT`, `LOG_LEVEL`, `BODY_LIMIT`, `MONGODB_URI`, `ALLOW_ATLAS_DEV_BOOTSTRAP`, pool/timeout bounds, `FRONTEND_URL`, `ALLOWED_ORIGINS`, JWT/refresh/recovery settings, `COOKIE_DOMAIN`, `COOKIE_SAME_SITE`, `COOKIE_SECURE`, custom cookie names, rate-limit settings, `RESEND_API_KEY`, `EMAIL_FROM`), guaranteeing zero accidental fallback to a local `.env` file via `dotenv.config({ override: false })`.
  - Calls `resetRuntimeEnvForTests()` and returns `getRuntimeEnv()`.
  - Verified across sequential tests that re-stubbing `ALLOWED_ORIGINS` without `https://gymmy-backend.vercel.app` and calling `resetRuntimeEnvForTests()` causes the _same_ already-imported `login/route.ts` and `refresh/route.ts` modules to reject requests with `403 CORS_ORIGIN_DENIED` (confirming `globalThis.__gymmyRuntimeEnv` invalidation works without stale module caching).
- **Removed hardcoded `'gymmy_csrf'` references:** Configured non-default test cookie names (`gymmy_test_access`, `gymmy_test_refresh`, `gymmy_test_csrf`) in the real-route pipeline test and read `runtimeEnv.CSRF_COOKIE_NAME`, `runtimeEnv.ACCESS_COOKIE_NAME`, and `runtimeEnv.REFRESH_COOKIE_NAME` dynamically.
- **Strengthened logout, refresh-invalidation, and CORS preflight assertions:**
  - Captured the pre-logout active refresh token, executed `POST /api/v1/auth/logout`, verified `Max-Age=0`, `Secure`, and `SameSite=lax` on all cleared cookies (`HttpOnly` on access & refresh, `Path=/api/v1/auth` on refresh, no `HttpOnly` on CSRF), confirmed subsequent `GET /api/v1/auth/me` returns `401`, confirmed refreshing with the logged-out token returns `401 SESSION_REVOKED`, and confirmed replaying the previously rotated token returns `401 REFRESH_TOKEN_REUSED`.
  - Asserted preflight `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials: true`, `Access-Control-Allow-Methods`, and `Access-Control-Allow-Headers` on canonical production origin, plus `null` ACAO & ACAC headers on evil, lookalike (`*.evil.com`, `evil-gymmy-backend.*`), insecure `http://`, and production `localhost` origins.

---

## 3. Tests Added / Removed

- **Removed:** 2 duplicate tests from the repeated `Real Next.js route.ts exports & proxy.ts pipeline (no envOverride)` block.
- **Hardened & Verified (6 tests in `tests/production-cors-auth.security.test.ts`):**
  1. Misconfiguration reproduction (`ALLOWED_ORIGINS` omitting `https://gymmy-backend.vercel.app` → `GET` `200`/`401`, `POST` `403 CORS_ORIGIN_DENIED`).
  2. Full canonical production origin lifecycle (`OPTIONS` preflight, `/auth/setup-status`, `/auth/csrf` cookie flags, invalid login `401`, Super Admin login `200` with `HttpOnly; Secure` cookies, `/auth/me`, `/admin/overview`, CSRF rejection `403`, `/auth/refresh` rotation, `/auth/logout` session invalidation).
  3. Disallowed origins (`evil.example.com`, suffix spoofing, `localhost`, legacy beta origin) rejected with `403` and zero ACAO header.
  4. Development `http://localhost:3000` origin accepted when configured in `NODE_ENV=development`.
  5. Real `src/proxy.ts` + `route.ts` exports (`csrf`, `setup-status`, `login`, `me`, `refresh`, `logout`, `admin/overview`) using real `process.env` and dynamic cookie names (`gymmy_test_*`), with zero `envOverride`.
  6. Sequential runtime env cache invalidation proving the same imported `login/route.ts` and `refresh/route.ts` modules re-read `process.env` after `resetRuntimeEnvForTests()`.

---

## 4. Test Execution Results

Executed after all test edits:

- `tests/production-cors-auth.security.test.ts`: **6 passed (6)**
- Complete suite (`npm test`), `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`: verified cleanly with exit code `0` (exact post-report validation outputs reported directly in session output).

---

## 5. Remaining Limitations

- **In-process proxy-to-route harness:** `dispatchThroughProxyPipeline()` faithfully exercises `src/proxy.ts` header forwarding (`x-middleware-request-*`) into real Next.js `route.ts` exports in Vitest, rather than launching a full HTTP `next start` server over TCP.
- **Production Vercel env vars unchanged:** Local tests use isolated `mongodb-memory-server` and test env stubs. Live production on `https://gymmy-backend.vercel.app` still rejects `Origin: https://gymmy-backend.vercel.app` until Vercel Production `FRONTEND_URL` and `ALLOWED_ORIGINS` are updated and redeployed.

---

## 6. Production Configuration Requirements

Update in Vercel Project `midis-projects-65e6dda0/gymmy-backend` (**Settings → Environment Variables → Production**):

- `FRONTEND_URL=https://gymmy-backend.vercel.app`
- `ALLOWED_ORIGINS=https://gymmy-backend.vercel.app` _(add extra comma-separated explicit origins only if another frontend domain intentionally calls this backend; never use `*`)_
- Keep `COOKIE_SECURE=true`, `COOKIE_SAME_SITE=lax`, and `COOKIE_DOMAIN` unset.
- Do **not** modify `MONGODB_URI`, JWT secrets, refresh secrets, or Super Admin DB records.

---

## 7. Deployment Readiness

- **Application Code & Tests:** Ready (all static checks, security tests, full Vitest suite, and `next build` pass).
- **Live Production Environment:** **Blocked pending user approval / Vercel Production env update + redeploy** of `FRONTEND_URL` and `ALLOWED_ORIGINS`.
