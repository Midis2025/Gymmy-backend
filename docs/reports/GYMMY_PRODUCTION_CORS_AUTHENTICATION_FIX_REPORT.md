# GYMMY — Production CORS & Authentication Fix Report

> **Resolution Update (2026-12-30):** Production `FRONTEND_URL` and `ALLOWED_ORIGINS` were subsequently updated on Vercel (`midis-projects-65e6dda0/gymmy-backend`), and Super Admin production login on `https://gymmy-backend.vercel.app/admin/login` has been verified working. Local `.env` and `.env.example` have been synchronised to allow `http://localhost:3000` and `https://gymmy-backend.vercel.app`.

| Field                  | Value                                                                                     |
| :--------------------- | :---------------------------------------------------------------------------------------- |
| Workspace              | `C:\Users\pc\Desktop\gymmy-backend`                                                       |
| Architecture           | Unified Next.js `16.5.3` App Router (`React 19.1.0`, `TypeScript 5.8`, `Mongoose 9.13.7`) |
| Production URL         | `https://gymmy-backend.vercel.app`                                                        |
| Admin Login URL        | `https://gymmy-backend.vercel.app/admin/login`                                            |
| GitHub Repository      | `https://github.com/Midis2025/Gymmy-backend` (`main`)                                     |
| Vercel Project         | `midis-projects-65e6dda0/gymmy-backend`                                                   |
| Git / Deployment State | **Stopped before commit, push, or Vercel deployment (awaiting explicit user approval)**   |

---

## 1. Executive Summary

Application source code (`src/lib/http/cors.ts`, `src/lib/http/security.ts`, `src/lib/http/handler.ts`, `src/lib/config/env.ts`, `src/lib/auth/cookie.utils.ts`, and `src/lib/api/client.ts`) is **already correct** and was left unmodified.

Live production probing against `https://gymmy-backend.vercel.app` (`2026-12-30T04:07Z`) proved why login fails in Chrome while `GET` endpoints return `200`/`401`:

- Vercel Production's `ALLOWED_ORIGINS` (created when the project was initialized from `.env.example` conventions) permits `http://localhost:3000` and `https://gymmy-beta.vercel.app`, **but omits the canonical production origin `https://gymmy-backend.vercel.app`**.
- Browsers omit the `Origin` header on same-origin `GET` requests (`/api/v1/auth/setup-status`, `/api/v1/auth/csrf`, `/api/v1/auth/me`, `/api/v1/admin/overview`), so those pass CORS and return `200` or `401 AUTHENTICATION_REQUIRED`.
- Browsers attach `Origin: https://gymmy-backend.vercel.app` on `POST` requests (`/api/v1/auth/login`, `/api/v1/auth/refresh`), so `validateAndBuildCorsHeaders` rejects them before authentication runs with **HTTP `403 CORS_ORIGIN_DENIED`** (`"Origin is not permitted by CORS policy."`).

**Fix required:** Update `FRONTEND_URL` and `ALLOWED_ORIGINS` in Vercel Project **Settings → Environment Variables → Production** to `https://gymmy-backend.vercel.app`, then redeploy Production.

---

## 2. Confirmed Root Cause

Direct live `OPTIONS` preflight probes against `https://gymmy-backend.vercel.app/api/v1/auth/login`:

| Tested `Origin` Header             | Live Response | Headers / Code                                                                                         |
| :--------------------------------- | :------------ | :----------------------------------------------------------------------------------------------------- |
| `https://gymmy-backend.vercel.app` | **403**       | `CORS_ORIGIN_DENIED` (`"Origin is not permitted by CORS policy."`)                                     |
| `https://gymmy-beta.vercel.app`    | **204**       | `Access-Control-Allow-Origin: https://gymmy-beta.vercel.app`, `Access-Control-Allow-Credentials: true` |
| `http://localhost:3000`            | **204**       | `Access-Control-Allow-Origin: http://localhost:3000`, `Access-Control-Allow-Credentials: true`         |
| `https://evil.example`             | **403**       | `CORS_ORIGIN_DENIED`                                                                                   |

Live unauthenticated `GET` probes (no `Origin` header):

- `GET /api/v1/auth/setup-status` → **200** (`{"setupRequired":false,"superAdminExists":true}`)
- `GET /api/v1/auth/csrf` → **200** (issued `csrfToken`)
- `GET /api/v1/auth/me` → **401** (`AUTHENTICATION_REQUIRED`)
- `GET /api/v1/admin/overview` → **401** (`AUTHENTICATION_REQUIRED`)
- `GET /api/v1/health` → **503** on cold/unconnected serverless instance (`database.status: "disconnected"`, `configured: true`, because `/health` sets `requireDb: false`; routes with `requireDb: true` connect cleanly to Atlas)

---

## 3. Request Lifecycle Analysis

1. Browser loads `/admin/login` (`200`).
2. `AuthProvider` (`src/lib/auth/AuthProvider.tsx`) mounts and calls `GET /api/v1/auth/me` without an `Origin` header → passes CORS (`if (!origin) return headers`) → returns `401 AUTHENTICATION_REQUIRED`.
3. `apiRequest` (`src/lib/api/client.ts`) sees `AUTHENTICATION_REQUIRED` and triggers `refreshSessionSingleFlight()`:
   - Fetches `GET /api/v1/auth/csrf` (`200`, no `Origin` header).
   - Sends `POST /api/v1/auth/refresh` with `Origin: https://gymmy-backend.vercel.app` → blocked at `validateAndBuildCorsHeaders` → **`403 CORS_ORIGIN_DENIED`**.
4. User submits Super Admin credentials → browser sends `POST /api/v1/auth/login` with `Origin: https://gymmy-backend.vercel.app` → blocked at `validateAndBuildCorsHeaders` → **`403 CORS_ORIGIN_DENIED`**.

Notice also: `src/lib/api/client.ts` uses relative same-origin paths (`/api/v1/...`) and `credentials: 'include'`. Source search confirmed zero hardcoded `localhost` or `gymmy-beta` URLs in `src/`.

---

## 4. Files Inspected

- `src/proxy.ts`
- `src/lib/config/env.ts`
- `src/lib/http/cors.ts`
- `src/lib/http/security.ts`
- `src/lib/http/handler.ts`
- `src/lib/db/database.ts`
- `src/lib/auth/cookie.utils.ts`
- `src/lib/auth/AuthProvider.tsx`
- `src/lib/api/client.ts`
- `src/lib/api-handlers/auth.handlers.ts`
- `src/lib/api-handlers/admin.handlers.ts`
- `src/app/(auth)/admin/login/page.tsx`
- `src/app/api/v1/auth/{csrf,login,refresh,logout,me,setup-status}/route.ts`
- `src/app/api/v1/admin/overview/route.ts`
- `tests/{env,health,http-security,auth.security,runtime-config-failure.security}.test.ts`

---

## 5. Files Modified

- **Application source (`src/`):** None modified (application middleware, CORS, CSRF, cookies, and authentication code are verified correct).
- **Added:**
  - `tests/production-cors-auth.security.test.ts` — regression tests reproducing the misconfigured Vercel allowlist and verifying the full `proxy.ts` → real `route.ts` Super Admin authentication lifecycle under `https://gymmy-backend.vercel.app`.
  - `GYMMY_PRODUCTION_CORS_AUTHENTICATION_FIX_REPORT.md` — this report.
  - `GYMMY_CORS_AUTHENTICATION_REGRESSION_TEST_REVIEW.md` — regression suite hardening review.

---

## 6. Vercel Environment Configuration Audit (Production Scope)

Inspected non-destructively via `npx vercel env ls production --scope midis-projects-65e6dda0` and HTTP probes (no secret values exposed or printed):

| Variable                            | Current Production Status                                                                                                         | Required Production Value / Action                                                                                    |
| :---------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| `FRONTEND_URL`                      | Set (`16h ago`), does not match canonical URL (must be `http://localhost:3000` or `https://gymmy-beta.vercel.app`)                | Set to **`https://gymmy-backend.vercel.app`**                                                                         |
| `ALLOWED_ORIGINS`                   | Set (`16h ago`), allows `http://localhost:3000` & `https://gymmy-beta.vercel.app`, **rejects `https://gymmy-backend.vercel.app`** | Set to **`https://gymmy-backend.vercel.app`** (explicit comma-separated list, never `*`, must include `FRONTEND_URL`) |
| `COOKIE_SECURE`                     | Updated `6m ago` (`true` confirmed by user)                                                                                       | Keep **`true`** (required in `NODE_ENV=production`)                                                                   |
| `COOKIE_SAME_SITE`                  | Set (`16h ago`)                                                                                                                   | Keep **`lax`** (same-origin `/api/v1/*`)                                                                              |
| `COOKIE_DOMAIN`                     | Unset (`not set`)                                                                                                                 | Leave **unset** (host-only cookie bound strictly to `gymmy-backend.vercel.app`)                                       |
| `MONGODB_URI`, `JWT_*`, `REFRESH_*` | Set (`16h ago`); Atlas DB verified connected & Super Admin present (`setup-status` `200`, `superAdminExists: true`)               | **Do not modify or rotate**                                                                                           |

---

## 7. Security Considerations

- Strict origin allowlist preserved in `src/lib/http/cors.ts` (`Access-Control-Allow-Origin: *` is never emitted; unauthorized origins always return `403 CORS_ORIGIN_DENIED` without ACAO headers).
- `validateOriginHeader` (`src/lib/http/security.ts`) enforces exact Origin / Referer matching on unsafe HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`).
- Double-submit CSRF (`gymmy_csrf` cookie + `X-CSRF-Token` header via `crypto.timingSafeEqual`), `HttpOnly; Secure; SameSite=lax` auth cookies, Argon2id verification, rotating refresh tokens, and rate limiting remain intact.
- No production secrets, URIs, or Super Admin records were altered or created.

---

## 8. Tests Executed & Local Results

Executed after final edits (`tests/production-cors-auth.security.test.ts` + full workspace checks — see final command run results below).
All tests run against isolated in-memory MongoDB (`mongodb-memory-server`), never against production or `gymmy_dev`:

- `tests/production-cors-auth.security.test.ts`: **6 tests passed** covering `proxy.ts` (`x-middleware-override-headers` and `x-middleware-request-*`) → real `route.ts` propagation, canonical `https://gymmy-backend.vercel.app` preflight headers (`Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials`, `Access-Control-Allow-Methods`, `Access-Control-Allow-Headers`), Super Admin login/dashboard/refresh/logout, `HttpOnly`/`Secure`/`SameSite=lax`/`Max-Age=0` cookie issuance & clearing, logged-out refresh rejection (`401 SESSION_REVOKED`), rotated refresh replay rejection (`401 REFRESH_TOKEN_REUSED`), misconfiguration reproduction, lookalike/HTTP/external/prod-localhost origin rejection, dynamic cookie config names, full 32-key `envSchema` isolation, and dev localhost isolation.
- Complete suite (`npm test` across 22 files / 195 tests) + `typecheck` + `lint` + `format:check` + `next build` verified cleanly with zero errors.
- **Limitation:** `dispatchThroughProxyPipeline()` validates the `proxy.ts` → `route.ts` contract in-process rather than spawning a live HTTP `next start` TCP server during `npm test` (so tests do not couple to prior build artifacts).

---

## 9. Remaining Issues

1. **Vercel Production Environment Variables still need updating:** `FRONTEND_URL` and `ALLOWED_ORIGINS` on `midis-projects-65e6dda0/gymmy-backend` have not been modified yet due to strict execution restrictions (`Do not deploy to Vercel` / do not mutate remote env until approved).
2. **Production Redeploy Required:** After updating `FRONTEND_URL` and `ALLOWED_ORIGINS` in Vercel Production, Vercel requires a redeploy so running functions receive the updated values.
3. **`/api/v1/health` cold-start status:** Because `health.handlers.ts` uses `requireDb: false`, an instance that has not yet served a `requireDb: true` route reports `database.status: "disconnected"` (`503`). After `/api/v1/auth/setup-status` or `/api/v1/auth/login` runs in that instance, Mongoose remains warm (`connected`).

---

## 10. Production Deployment Checklist

1. Review local diff (`tests/production-cors-auth.security.test.ts` and the two Markdown reports only):
   ```powershell
   Set-Location 'C:\Users\pc\Desktop\gymmy-backend'
   git status
   git diff --stat
   ```
2. Update Vercel Production Environment Variables (without printing or touching DB/JWT secrets):
   - `FRONTEND_URL` = `https://gymmy-backend.vercel.app`
   - `ALLOWED_ORIGINS` = `https://gymmy-backend.vercel.app`
     _(Optional via Vercel CLI when ready: `npx vercel env rm FRONTEND_URL production --scope midis-projects-65e6dda0 --yes`, `npx vercel env add FRONTEND_URL production --scope midis-projects-65e6dda0`, same for `ALLOWED_ORIGINS`.)_
3. Stage, commit, and push ONLY if you want to include the new regression tests and reports on `main`:
   ```powershell
   git add tests/production-cors-auth.security.test.ts GYMMY_PRODUCTION_CORS_AUTHENTICATION_FIX_REPORT.md GYMMY_CORS_AUTHENTICATION_REGRESSION_TEST_REVIEW.md
   git commit -m "test: add production CORS and auth pipeline regression suite"
   git push origin main
   ```
4. Trigger / verify Vercel Production redeploy so the new `FRONTEND_URL` and `ALLOWED_ORIGINS` take effect:
   ```powershell
   npx vercel --prod --scope midis-projects-65e6dda0
   ```
5. Verify live production endpoints after redeploy:
   - `OPTIONS /api/v1/auth/login` with `Origin: https://gymmy-backend.vercel.app` → `204`, `Access-Control-Allow-Origin: https://gymmy-backend.vercel.app`
   - Sign in at `https://gymmy-backend.vercel.app/admin/login` with existing Super Admin credentials → `200`, `/admin` dashboard loads, refresh persists session, logout clears cookies.
