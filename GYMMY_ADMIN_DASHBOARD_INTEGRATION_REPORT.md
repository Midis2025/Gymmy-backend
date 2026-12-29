# GYMMY — ADMIN DASHBOARD INTEGRATION REPORT

**Date:** 2026-12-29  
**Backend Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Audit & Backend Readiness Status:** **PASS** (Backend Admin APIs, RBAC hierarchy guards, session invalidation, and OpenAPI documentation complete and verified; Next.js frontend changes documented pending local availability of the frontend repo)

---

## 1. Executive Summary

1. **Backend Startup Recovered:** Fixed root-relative `.env` resolution in `src/config/env.ts` (`resolveBackendRoot()` + `override: false`), provisioned local `.env` with CSPRNG secrets, and verified `npm run dev` + `GET /api/v1/health` (`200 ok`, `database.status = "not_configured"` because no local MongoDB daemon or Atlas dev URI is configured).
2. **Frontend Repository Check:** Confirmed no local Gymmy Next.js repository exists on `Desktop`, `Documents`, `Downloads`, `OneDrive`, or `C:\`. Audited `/admin/*` behavior from [FRONTEND_INTEGRATION_AUDIT.md](./FRONTEND_INTEGRATION_AUDIT.md) without fabricating source claims or creating a duplicate frontend.
3. **Admin Backend Implemented & Hardened:** Replaced the `/api/v1/admin` `501` placeholder with full authenticated, role-guarded endpoints (`overview`, `users` CRUD/filter/pagination/status, `audit-logs`), while keeping Phase 2 business domains behind `requireAuth` + `requireRole('admin', 'super_admin')` returning honest `501 NOT_IMPLEMENTED`.

---

## 2. Backend Endpoints Implemented (`src/modules/admin/`)

All routes under `/api/v1/admin/*` require `requireAuth` (`gymmy_access` cookie or Bearer JWT checked against `User.accountStatus === 'active'`, `User.tokenVersion`, and active `Session`) plus `requireRole('admin', 'super_admin')` and global Origin + double-submit `X-CSRF-Token` validation on mutations.

| Endpoint                                                            | Minimum Role           | Capabilities & Security Controls                                                                                                                                                                                                                                                       |
| :------------------------------------------------------------------ | :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/admin/overview`                                        | `admin`, `super_admin` | Live `UserModel` counts (`total`, `active`, `suspended`, `pending_verification`, role breakdown), active sessions count, latest 10 `AuditLog` events, explicit `unsupportedModules` capability flags (no fake billing metrics).                                                        |
| `GET /api/v1/admin/users`                                           | `admin`, `super_admin` | Zod-validated search (`search`/`q` with escaped regex), filters (`role`, `status`/`accountStatus`), sort, pagination (`page`, `limit` max `100`), explicit `AdminUserDto` (strips `passwordHash`, `tokenVersion`).                                                                     |
| `GET /api/v1/admin/users/:id`                                       | `admin`, `super_admin` | Validated `ObjectId` lookup returning `AdminUserDto` (`404 USER_NOT_FOUND` if missing).                                                                                                                                                                                                |
| `POST /api/v1/admin/users`                                          | **`super_admin`**      | Creates `member` or `admin` accounts with Argon2id hashing (`super_admin` creation blocked over HTTP -> CLI only); records `ADMIN_USER_CREATED`.                                                                                                                                       |
| `PATCH /api/v1/admin/users/:id`                                     | `admin`, `super_admin` | `admin` can update permitted profile fields on `member` accounts only. Role updates (`member \| admin`) require `super_admin`, forbid self-role change, forbid modifying `super_admin`, increment `tokenVersion` + revoke active sessions + audit `ADMIN_USER_ROLE_UPDATED`.           |
| `PATCH /api/v1/admin/users/:id/status`                              | `admin`, `super_admin` | `admin` limited to `member` targets; self-suspension forbidden; last active `super_admin` protected (`409 LAST_SUPER_ADMIN_PROTECTED`). Suspending increments `tokenVersion`, revokes all `Session` records, deletes `RefreshRecovery` caches, and audits `ADMIN_USER_STATUS_UPDATED`. |
| `DELETE /api/v1/admin/users/:id`                                    | **`super_admin`**      | Deletes non-`super_admin` accounts; revokes all sessions & recovery caches; protects self & last `super_admin`; audits `ADMIN_USER_DELETED`.                                                                                                                                           |
| `GET /api/v1/admin/audit-logs`                                      | `admin`, `super_admin` | Paginated `AuditLog` query supporting `action`, `targetType`, and `actorUserId` filters.                                                                                                                                                                                               |
| `/admin/{programs,nutrition,subscriptions,payments,trials,pricing}` | `admin`, `super_admin` | Protected by admin RBAC (`401`/`403` for unauthorized callers); returns `501 NOT_IMPLEMENTED` for authorized admins until Phase 2.                                                                                                                                                     |

---

## 3. Files Created & Modified

- **Startup & Env:** `src/config/env.ts`, `.env` (local only, gitignored), `tests/env.test.ts`
- **Admin Module:** `src/modules/admin/admin.validation.ts`, `src/modules/admin/admin.service.ts`, `src/modules/admin/admin.controller.ts`, `src/modules/admin/admin.routes.ts`
- **Shared Types, Mapping & Routing:** `src/types/api.ts`, `src/modules/users/user.mapper.ts`, `src/routes/index.ts`
- **Tests & Docs:** `tests/admin.security.test.ts`, `tests/routing-and-errors.test.ts`, `docs/API_DOCUMENTATION.md`, `docs/openapi.yaml`
- **Reports:** `BACKEND_STARTUP_RECOVERY_REPORT.md`, `GYMMY_ADMIN_DASHBOARD_INTEGRATION_AUDIT.md`, `GYMMY_ADMIN_DASHBOARD_INTEGRATION_REPORT.md`

---

## 4. Security & Authorization Verification (`tests/admin.security.test.ts`)

Tested directly against isolated in-memory MongoDB (`gymmy_test`):

- Unauthenticated requests to `/api/v1/admin/*` return `401 AUTHENTICATION_REQUIRED`.
- Authenticated `member` users receive `403 FORBIDDEN` across all implemented and Phase-2 reserved admin routes.
- `admin` accounts are blocked from `POST /users`, `DELETE /users/:id`, role updates (`PATCH /users/:id` with `role`), and suspending/modifying `admin` or `super_admin` accounts (`403 FORBIDDEN` returned _before_ checking `super_admin` count to prevent enumeration).
- `super_admin` cannot create `super_admin` over HTTP (`400`), cannot modify own role or suspend/delete self, and cannot suspend or delete the last active `super_admin` (`409 LAST_SUPER_ADMIN_PROTECTED`).
- Account suspension immediately invalidates existing JWT access tokens (`403 ACCOUNT_SUSPENDED` on `/me`) and revokes all active `Session` records.
- Regex metacharacters in `?search=` are safely escaped, sensitive fields (`passwordHash`, `tokenVersion`) are excluded, CSRF enforcement blocks missing `X-CSRF-Token`, and sensitive admin operations persist `AuditLog` entries.

---

## 5. Deployment Prerequisites for Frontend Integration

When the Next.js frontend repository is opened for integration:

1. **Same-Origin Proxy / Subdomain Cookies:** Configure Next.js `rewrites()` on `https://gymmy-beta.vercel.app/api/v1/:path*` to the hosted Express backend (or use shared custom subdomains e.g. `gymmy.com` + `api.gymmy.com` with `COOKIE_DOMAIN`) so `HttpOnly` `SameSite=Lax` cookies work in all browsers without `localStorage`.
2. **Typed API Client:** Use `fetch(..., { credentials: 'include' })`, attach `X-CSRF-Token` from `gymmy_csrf`, wrap `401 ACCESS_TOKEN_EXPIRED` recovery in `navigator.locks` + single-use `Idempotency-Key` calls to `POST /api/v1/auth/refresh`, and protect `/admin/*` server layouts via `GET /api/v1/auth/me` role verification (`admin | super_admin`).
3. **Database Provisioning:** Supply a real local MongoDB URI or dev Atlas cluster in `.env` (`MONGODB_URI`) plus `scripts/bootstrap-super-admin.ts` (scheduled in Stage 5/8) before exercising live browser sign-in against `/admin`.

---

## 6. Known Limitations & Confirmations

- **Frontend Code Not Directly Modified:** No local Next.js repository was present on disk; therefore frontend lint/typecheck/build did not apply, and frontend component edits remain pending until that repository is checked out locally.
- **Database State in `npm run dev`:** `MONGODB_URI` is intentionally unset in local `.env` because no local MongoDB server is installed/running on port `27017` and production Atlas must not be accessed.
- **Strict Restrictions Honored:** No production database or production environment variable was accessed or modified; no Git commit, push, merge, or Vercel deployment occurred.
