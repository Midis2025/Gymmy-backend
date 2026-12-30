# GYMMY — Final Production CORS and Authentication Test Audit

> **Resolution Update (2026-12-30):** Vercel Production `FRONTEND_URL` and `ALLOWED_ORIGINS` have since been updated by the owner and live Super Admin login is verified working on `https://gymmy-backend.vercel.app`.

| Field                  | Value                                                                            |
| :--------------------- | :------------------------------------------------------------------------------- |
| Project Workspace      | `C:\Users\pc\Desktop\gymmy-backend`                                              |
| Unified Stack          | Next.js `16.5.3` App Router, React `19.1.0`, TypeScript `5.8`, Mongoose `9.13.7` |
| Production Origin      | `https://gymmy-backend.vercel.app`                                               |
| GitHub Repository      | `https://github.com/Midis2025/Gymmy-backend` (`main` at `fd7df57`)               |
| Vercel Project         | `midis-projects-65e6dda0/gymmy-backend`                                          |
| Git / Deployment State | **Clean of commits/pushes/deploys — waiting for explicit user approval**         |

---

## 1. Confirmed Root Cause

Live probing of `https://gymmy-backend.vercel.app` (`2026-12-30T04:07Z`) confirmed why Super Admin login fails in Chrome (`"Origin is not permitted by CORS policy."`) while `GET` endpoints return `200`/`401`:

- Vercel Production's `ALLOWED_ORIGINS` currently permits `http://localhost:3000` (`OPTIONS` → `204`, `Access-Control-Allow-Origin: http://localhost:3000`) and `https://gymmy-beta.vercel.app` (`OPTIONS` → `204`, `Access-Control-Allow-Origin: https://gymmy-beta.vercel.app`), **but omits `https://gymmy-backend.vercel.app` (`OPTIONS` and `POST` → `403 CORS_ORIGIN_DENIED`)**.
- Browsers omit the `Origin` header on same-origin `GET` requests (`/api/v1/auth/setup-status` → `200`, `/api/v1/auth/csrf` → `200`, `/api/v1/auth/me` → `401`, `/api/v1/admin/overview` → `401`), so `GET` requests pass `validateAndBuildCorsHeaders` (`if (!origin) return headers`).
- Browsers attach `Origin: https://gymmy-backend.vercel.app` on `POST` requests (`/api/v1/auth/login`, `/api/v1/auth/refresh`), causing `validateAndBuildCorsHeaders` (`src/lib/http/cors.ts`) to reject them with HTTP `403 CORS_ORIGIN_DENIED` before authentication logic executes.

---

## 2. Code Changes

- **Production Source (`src/`):** **Zero changes.** Verified that `src/proxy.ts`, `src/lib/config/env.ts`, `src/lib/http/cors.ts`, `src/lib/http/security.ts`, `src/lib/http/handler.ts`, `src/lib/auth/cookie.utils.ts`, `src/lib/api/client.ts`, and all 32 `src/app/api/**/route.ts` modules implement strict origin validation, CSRF protection, `HttpOnly`/`Secure` cookies, Argon2id verification, and rotating refresh tokens properly.
- **Added / Updated Test & Audit Files:**
  - `tests/production-cors-auth.security.test.ts` — added and hardened to 6 focused regression tests (duplicate block removed, full proxy header forwarding via `dispatchThroughProxyPipeline()`, strict `process.env` isolation, dynamic cookie names from `getRuntimeEnv()`, previous refresh-token replay verification, and lookalike/HTTP origin rejection).
  - `GYMMY_PRODUCTION_CORS_AUTHENTICATION_FIX_REPORT.md`
  - `GYMMY_CORS_AUTHENTICATION_REGRESSION_TEST_REVIEW.md`
  - `GYMMY_FINAL_PRODUCTION_CORS_AUTHENTICATION_AUDIT.md` (this report)

---

## 3. Audit Verification & Test Coverage

### 3.1 Proxy Pipeline & Environment Cache

- `dispatchThroughProxyPipeline()` constructs a `NextRequest` with full URL, `origin`, `x-csrf-token`, cookies, and headers, invokes `proxy()` (`src/proxy.ts`), reads forwarded `x-middleware-request-*` headers (specifically `x-request-id`), attaches them to the downstream `NextRequest`, and invokes real `route.ts` exports (`csrf`, `setup-status`, `login`, `me`, `refresh`, `logout`, `admin/overview`).
- Downstream HTTP `X-Request-Id` response headers and JSON `meta.requestId` values are verified to match the request ID injected by `proxy()`.
- CORS checks run inside the real `route.ts` pipeline with zero bypass or mocking of CORS/auth middleware.
- `stubRealProductionProcessEnv()` calls `vi.unstubAllEnvs()`, explicitly populates all required and optional keys (preventing `.env` fallback leakage through `dotenv.config({ override: false })`), and calls `resetRuntimeEnvForTests()`.
- Sequential cache invalidation is verified directly: after warming `globalThis.__gymmyRuntimeEnv` with `ALLOWED_ORIGINS=https://gymmy-backend.vercel.app`, resetting via `resetRuntimeEnvForTests()` causes the _same_ already-imported `login/route.ts` and `refresh/route.ts` modules to reject `Origin: https://gymmy-backend.vercel.app` with `403 CORS_ORIGIN_DENIED`.

### 3.2 Authentication Coverage

- Valid Super Admin login succeeds (`200`, `role: 'super_admin'`) via Argon2id verification against isolated `mongodb-memory-server`.
- Invalid login returns `401 INVALID_CREDENTIALS` and sets zero auth cookies (`ACCESS_COOKIE_NAME`, `REFRESH_COOKIE_NAME` absent).
- Auth cookies carry `HttpOnly` and `Secure`; CSRF cookie carries `Secure`, `SameSite=lax`, and omits `HttpOnly`.
- Forged `X-CSRF-Token` on `POST /api/v1/auth/refresh` returns `403 CSRF_TOKEN_INVALID`.
- Valid refresh rotates the refresh cookie, and replaying the previous rotated refresh token returns `401 REFRESH_TOKEN_REUSED`.
- `POST /api/v1/auth/logout` clears session cookies, and subsequent `GET /api/v1/auth/me` returns `401`.

### 3.3 CORS Security Coverage

- `https://gymmy-backend.vercel.app` is accepted on `OPTIONS` (`204`), `GET`, and `POST` with exact `Access-Control-Allow-Origin: https://gymmy-backend.vercel.app` and `Access-Control-Allow-Credentials: true`.
- Disallowed origins (`https://evil.example.com`, `https://gymmy-backend.vercel.app.evil.com`, `https://evil-gymmy-backend.vercel.app`, `http://gymmy-backend.vercel.app`, `http://localhost:3000` in prod, `https://gymmy-beta.vercel.app` when omitted) return `403 CORS_ORIGIN_DENIED` with both `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials` absent (`null`).
- No wildcard (`*`) origin is ever emitted.
- `http://localhost:3000` works in `NODE_ENV=development` when explicitly configured.

---

## 4. Test & Build Execution Results

All checks executed locally after final edits to `tests/production-cors-auth.security.test.ts`:

| Check                                                                         | Scope                           | Result               | Exit Code | Notes                                                                  |
| :---------------------------------------------------------------------------- | :------------------------------ | :------------------- | :-------: | :--------------------------------------------------------------------- |
| Focused Vitest (`npx vitest run tests/production-cors-auth.security.test.ts`) | 1 file                          | **6 passed (6)**     |    `0`    | Duration `4.12s`; 0 failed, 0 warnings                                 |
| TypeScript (`npm run typecheck`)                                              | Full workspace (`tsc --noEmit`) | **Pass**             |    `0`    | 0 errors                                                               |
| ESLint (`npm run lint`)                                                       | Full workspace (`eslint .`)     | **Pass**             |    `0`    | 0 errors, 0 warnings                                                   |
| Prettier (`npm run format:check`)                                             | Full workspace                  | **Pass**             |    `0`    | Clean                                                                  |
| Full Vitest suite (`npm test`)                                                | **22 test files**               | **195 passed (195)** |    `0`    | Duration `99.74s`; 0 failed, 0 skipped, 0 warnings                     |
| Production build (`npm run build`)                                            | `next build` (Turbopack)        | **Pass**             |    `0`    | Static pages (11/11), 32 dynamic API routes, Proxy middleware compiled |

---

## 5. Security Assessment

- **Strengths preserved:** Strict origin allowlisting, unsafe-method Origin/Referer validation, double-submit CSRF (`timingSafeEqual`), Argon2id hashing, `HttpOnly`/`Secure` cookies, rotating refresh tokens with reuse family revocation and AEAD crash recovery, rate limiting, and fail-closed env validation remain completely intact.
- **No secret exposure:** No real `MONGODB_URI`, JWT secret, refresh secret, or Super Admin password appears in tests, code, or reports.

---

## 6. Remaining Limitations

1. **In-process proxy-to-route simulation:** `dispatchThroughProxyPipeline()` executes `src/proxy.ts` and `route.ts` sequentially in-process inside Vitest using Next.js's `x-middleware-request-*` contract rather than booting a real external HTTP `next start` server (intentionally avoided in `npm test` so tests remain fast, decoupled from prior `npm run build` state, and isolated from local `.env` files). True HTTP-socket end-to-end verification is completed against Vercel once Production env vars are updated.
2. **Production environment still un-updated:** Per strict restrictions (no deployment, commit, push, or remote mutation), Vercel Production still returns `403 CORS_ORIGIN_DENIED` for `Origin: https://gymmy-backend.vercel.app` until updated and redeployed.
3. **Cold `/api/v1/health` behavior:** `/api/v1/health` uses `requireDb: false`, so an un-warmed serverless instance reports `database.status: "disconnected"` (`503`) until a DB-backed route runs in that instance.

---

## 7. Exact Vercel Environment Corrections Required

In **Vercel Dashboard → `midis-projects-65e6dda0/gymmy-backend` → Settings → Environment Variables → Production**:

1. Set **`FRONTEND_URL`** to:
   `https://gymmy-backend.vercel.app`
2. Set **`ALLOWED_ORIGINS`** to:
   `https://gymmy-backend.vercel.app`
   _(Add other explicit origins comma-separated only if an external domain needs CORS access; never use `*`.)_
3. Keep:
   - `COOKIE_SECURE=true`
   - `COOKIE_SAME_SITE=lax`
   - `COOKIE_DOMAIN` **unset**
   - `MONGODB_URI`, `JWT_*`, `REFRESH_*` **unchanged**

---

## 8. Production Deployment Checklist

Await explicit user approval before running any remote command:

1. Inspect workspace diff cleanly: `git status` and `git diff --stat`
2. Update `FRONTEND_URL` and `ALLOWED_ORIGINS` in Vercel Production (`midis-projects-65e6dda0/gymmy-backend`).
3. Commit and push approved local test/report files to `origin main`.
4. Trigger/confirm Production deployment (`npx vercel --prod --scope midis-projects-65e6dda0`).
5. Verify live against `https://gymmy-backend.vercel.app`:
   - `OPTIONS /api/v1/auth/login` with `Origin: https://gymmy-backend.vercel.app` → `204` + `Access-Control-Allow-Origin: https://gymmy-backend.vercel.app`
   - Sign in at `https://gymmy-backend.vercel.app/admin/login` with the existing Super Admin account → `200`, `/admin` dashboard loads, refresh persists session, logout clears cookies.
