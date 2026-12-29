# API Documentation

Served by the unified Next.js application: UI and API share one origin (`http://localhost:3000` locally). There is no separate Express backend and no port 4000.

Base URL prefix: `/api/v1`  
Machine-readable OpenAPI 3.1 specification: [docs/openapi.yaml](./openapi.yaml)

---

## Response Envelope

### Success

```json
{
  "success": true,
  "data": {},
  "meta": {
    "requestId": "uuid",
    "timestamp": "2026-12-29T05:30:00.000Z"
  }
}
```

### Error

```json
{
  "success": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-safe error message",
    "details": []
  },
  "meta": {
    "requestId": "uuid",
    "timestamp": "2026-12-29T05:30:00.000Z"
  }
}
```

---

## Authentication & CSRF Rules

- **Cookies Issued on Login / Refresh:**
  - `gymmy_access`: `HttpOnly`, `Path=/`, short-lived JWT (`JWT_ACCESS_EXPIRES_IN`, default `15m`)
  - `gymmy_refresh`: `HttpOnly`, `Path=/api/v1/auth`, rotating opaque token (`REFRESH_TOKEN_EXPIRES_IN`, default `7d`)
  - `gymmy_csrf`: readable (`HttpOnly=false`), `Path=/`, mirrored in `X-CSRF-Token` response header and JSON body `data.csrfToken`
- **CSRF Requirement:** Any state-changing request (`POST`, `PUT`, `PATCH`, `DELETE`) carrying `gymmy_access` or `gymmy_refresh` cookies (except unauthenticated `/auth/login` and `/auth/register`) **must** send matching `X-CSRF-Token` header equal to `gymmy_csrf` cookie, and any `Origin`/`Referer` header must belong to `ALLOWED_ORIGINS`.
- **Rate Limiting:** `/auth/register`, `/auth/login`, and `/auth/refresh` enforce IP-based limits (`AUTH_RATE_LIMIT_WINDOW_MS`, `AUTH_RATE_LIMIT_MAX`), returning `429 RATE_LIMIT_EXCEEDED` with standard `RateLimit-*` headers.

---

## Endpoints

| Method & Path                                                                                |                Auth                 | Rate Limited | Description                                                                                                                     |
| :------------------------------------------------------------------------------------------- | :---------------------------------: | :----------: | :------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/health`                                                                         |               Public                |      No      | Application & MongoDB health (`200` or `503`)                                                                                   |
| `GET /api/v1/auth/csrf`                                                                      |               Public                |      No      | Issues fresh `gymmy_csrf` cookie + token                                                                                        |
| `POST /api/v1/auth/register`                                                                 |               Public                |     Yes      | Registers `member` (`pending_verification`); returns `201`                                                                      |
| `POST /api/v1/auth/login`                                                                    |               Public                |     Yes      | Verifies active verified account; sets cookies; returns `200`                                                                   |
| `POST /api/v1/auth/refresh`                                                                  |        Refresh cookie + CSRF        |     Yes      | Atomically rotates refresh token; supports optional `Idempotency-Key` crash/timeout recovery; detects unkeyed/mismatched replay |
| `POST /api/v1/auth/logout`                                                                   |  Cookie (+ CSRF if cookie present)  |      No      | Idempotently revokes current session and clears cookies (`200`)                                                                 |
| `POST /api/v1/auth/logout-all`                                                               |   Access auth (+ CSRF if cookie)    |      No      | Revokes all active sessions + increments `tokenVersion` (`200`)                                                                 |
| `POST /api/v1/auth/change-password`                                                          |   Access auth (+ CSRF if cookie)    |      No      | Verifies current password, updates Argon2id hash, revokes prior sessions, and rotates credentials (`200`)                       |
| `GET /api/v1/auth/me`                                                                        |             Access auth             |      No      | Returns safe `UserPublicDto` (`200`)                                                                                            |
| `/api/v1/auth/verify-email`, `/forgot-password`, `/reset-password`, `/sessions`              |          Reserved (`501`)           |      —       | Scheduled for Stage 4.2                                                                                                         |
| `GET /api/v1/users/profile`, `PATCH /api/v1/users/profile`                                   |    Access auth (+ CSRF on PATCH)    |      No      | Read/update own safe profile attributes (`name`, training preferences); strict whitelist (`200`)                                |
| `/api/v1/users/account`                                                                      |          Reserved (`501`)           |      —       | Scheduled for Stage 6.2                                                                                                         |
| `GET /api/v1/admin/overview`                                                                 | Access auth (`admin`/`super_admin`) |      No      | Real user/session counts, recent audit logs, and Phase 2+ unsupported capability flags                                          |
| `GET /api/v1/admin/users`                                                                    | Access auth (`admin`/`super_admin`) |      No      | Paginated user search & filtering (`role`, `status`, `search`)                                                                  |
| `GET /api/v1/admin/users/:id`                                                                | Access auth (`admin`/`super_admin`) |      No      | Single safe `AdminUserDto` user view                                                                                            |
| `POST /api/v1/admin/users`                                                                   |  `super_admin` (+ CSRF if cookie)   |      No      | Create `member` or `admin` account (`201`)                                                                                      |
| `PATCH /api/v1/admin/users/:id`                                                              |   `admin`/`super_admin` (+ CSRF)    |      No      | Update user details (`role` changes restricted to `super_admin`)                                                                |
| `PATCH /api/v1/admin/users/:id/status`                                                       |   `admin`/`super_admin` (+ CSRF)    |      No      | Suspend/reactivate account and revoke sessions immediately on suspension                                                        |
| `DELETE /api/v1/admin/users/:id`                                                             |  `super_admin` (+ CSRF if cookie)   |      No      | Delete non-`super_admin` account + revoke active sessions                                                                       |
| `GET /api/v1/admin/audit-logs`                                                               | Access auth (`admin`/`super_admin`) |      No      | Filtered paginated audit ledger                                                                                                 |
| `/api/v1/admin/programs`, `/nutrition`, `/subscriptions`, `/payments`, `/trials`, `/pricing` |    `admin`/`super_admin` (`501`)    |      —       | Reserved for Phase 2+ (strict RBAC + `501` without fake data)                                                                   |
