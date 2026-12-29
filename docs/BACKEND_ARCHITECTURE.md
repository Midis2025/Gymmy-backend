# Backend Architecture

The backend is **not a separate server**. Since Stage 6.2 it is the `/api/v1` Route Handler tree of
the same Next.js 16 App Router application that serves the admin UI. There is no Express app, no
`src/app.ts`/`src/server.ts`, no `createServerLifecycle()`, and no port 4000. The pre-migration
Express implementation is preserved read-only under `_migration_backup/`.

---

## 1. Design Principles

- **One deployable unit.** UI and API share a process, a build, and an origin
  (`http://localhost:3000` locally), which makes `SameSite=Lax` first-party cookies work without a
  proxy or CORS exception.
- **Handler factories over module-level singletons.** Each API group is produced by a factory
  (`createAuthHandlers`, `createAdminHandlers`, `createInvitationHandlers`, `createUserHandlers`,
  `createHealthHandlers`, `createUnimplementedRouteHandlers`, `createNotFoundRouteHandlers`) that
  accepts `{ env, logger, dbProbe, version, verificationHook }`. Route files pass nothing; tests
  inject isolated config, silent loggers and in-memory probes. The production pipeline is therefore
  exercised verbatim by the test suite.
- **One middleware pipeline.** `createApiHandler(options, handler)` in `src/lib/http/handler.ts`
  applies every cross-cutting concern in a fixed order, so no route can accidentally skip a control.
- **Consistent envelope.** Every response carries `meta.requestId` and `meta.timestamp` and an
  `X-Request-Id` header.
- **Serverless-first.** Connections are cached on `globalThis`, coordination is database-backed, and
  no state that affects a security decision lives only in process memory.

---

## 2. Folder Structure

```text
gymmy-backend/
├── docs/                              # Architecture & API documentation
├── scripts/
│   └── bootstrap-super-admin.ts       # Interactive local super_admin CLI
├── src/
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── page.tsx                   # Redirects to /admin
│   │   ├── (auth)/admin/              # Unauthenticated admin pages
│   │   │   ├── login/page.tsx
│   │   │   ├── setup/page.tsx         # First-time super_admin setup
│   │   │   └── invite/accept/page.tsx
│   │   ├── admin/                     # Authenticated admin pages
│   │   │   ├── page.tsx
│   │   │   ├── users/page.tsx
│   │   │   ├── users/[id]/page.tsx
│   │   │   ├── administrators/page.tsx
│   │   │   ├── audit-logs/page.tsx
│   │   │   └── settings/page.tsx
│   │   └── api/v1/                    # The entire HTTP API (32 route files)
│   │       ├── health/route.ts
│   │       ├── auth/**/route.ts
│   │       ├── admin/**/route.ts
│   │       ├── users/**/route.ts
│   │       └── [...notFound]/route.ts # Catch-all 404
│   ├── components/
│   │   ├── admin/                     # AdminGuard, AdminShell, ConfirmDialog
│   │   ├── layout/GymmyLogo.tsx
│   │   └── ui/ToastProvider.tsx
│   ├── lib/
│   │   ├── api/                       # Browser-side fetch client (client components only)
│   │   ├── api-handlers/              # Handler factories: the API's business entry points
│   │   ├── auth/                      # AuthProvider (client), cookie/password/token utils (server)
│   │   ├── config/                    # env.ts (Zod schema), logger.ts, models.ts
│   │   ├── db/database.ts             # Connection manager, serverless cache, DatabaseProbe
│   │   ├── http/                      # handler.ts, security.ts, cors.ts, rateLimit.ts,
│   │   │                              # apiResponse.ts, errorHandler.ts
│   │   ├── users/user.mapper.ts
│   │   ├── utils/AppError.ts
│   │   └── validation/                # Zod request schemas
│   ├── models/                        # Mongoose models (user, session, audit-log,
│   │                                  # refresh-recovery, admin-invitation, rate-limit)
│   ├── repositories/                  # Atomic data-access operations
│   ├── services/                      # auth, admin, invitation, audit-log, email,
│   │                                  # health, super-admin-bootstrap
│   ├── types/api.ts
│   └── proxy.ts                       # Next.js 16 renamed `middleware.ts` → `proxy.ts`
├── tests/
│   ├── helpers/                       # testEnv, dbTestEnv, routeClient, routeAgent, mongoTestEnv
│   └── *.test.ts / *.test.tsx
├── _migration_backup/                 # Read-only pre-migration Express source (never deployed)
├── .env.example
├── next.config.ts
├── eslint.config.mjs
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

---

## 3. Request Pipeline

Every API route is built by `createApiHandler`. The stages run in this order, and any stage that
throws short-circuits to the error handler — so a handler body never executes after a failed check:

| #   | Stage                       | Behaviour on failure                                                                                                                                                                              |
| --- | :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Request ID                  | Accepts a valid inbound `X-Request-Id` (`^[A-Za-z0-9_-]{1,64}$`), otherwise generates a UUIDv4.                                                                                                   |
| 2   | CORS evaluation             | `Origin` checked against `ALLOWED_ORIGINS`; a disallowed origin yields `403 CORS_ORIGIN_DENIED`. Wildcards are never emitted; `credentials` is always allowed for permitted origins.              |
| 3   | Origin / Referer validation | State-changing methods must present an allowed `Origin` or `Referer`. `X-Forwarded-Host` is never trusted.                                                                                        |
| 4   | CSRF                        | Double-submit: `gymmy_csrf` cookie must equal the `X-CSRF-Token` header, compared with `crypto.timingSafeEqual`. Modes: `auto` (enforced when a session cookie is present), `required`, `exempt`. |
| 5   | Bounded JSON body           | Parsed only for `POST`/`PUT`/`PATCH` and capped at `BODY_LIMIT`. Oversize → `413 PAYLOAD_TOO_LARGE`; malformed → `400 INVALID_JSON`.                                                              |
| 6   | Database connection         | `ensureServerlessDatabaseConnection` unless `requireDb: false`. Unreachable → `503 DATABASE_CONNECTION_FAILED`, with the connection string never echoed.                                          |
| 7   | Rate limit                  | MongoDB-backed fixed window. Exceeded → `429 RATE_LIMIT_EXCEEDED` with `RateLimit-*` and `Retry-After`. Counter unavailable → `503 RATE_LIMIT_UNAVAILABLE` (fail closed).                         |
| 8   | Authentication              | Verifies the access JWT, loads the user, checks `accountStatus === 'active'`, `tokenVersion`, and an active session row. Failure → `401 AUTHENTICATION_REQUIRED`.                                 |
| 9   | Authorization (RBAC)        | `allowedRoles` membership. Failure → `403 INSUFFICIENT_PERMISSIONS`.                                                                                                                              |
| 10  | Handler                     | Receives `{ req, requestId, env, logger, auth, body, meta, params }`.                                                                                                                             |
| 11  | Response headers            | `RateLimit-*`, `X-Request-Id`, CORS headers applied to the outgoing response.                                                                                                                     |

Unmatched `/api/v1/*` paths fall through to `src/app/api/v1/[...notFound]/route.ts`, which returns
`404 ROUTE_NOT_FOUND`. Reserved Phase 2 groups return an honest `501` **after** authentication and
RBAC, so a stub never reveals its existence to an unauthorised caller.

`handleRouteError` (`src/lib/http/errorHandler.ts`) normalises `AppError` (status/code/message,
with `details` suppressed for 5xx in production), `ZodError` (`400 VALIDATION_ERROR` with
field-level issues), and anything else (`500 INTERNAL_SERVER_ERROR` with no internal detail).

---

## 4. HTTP Security Headers

Applied globally by `next.config.ts` (`headers()`), not by Helmet:

- `Content-Security-Policy` (no `unsafe-eval` in production; `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`)
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()`
- `X-DNS-Prefetch-Control: off`
- `Strict-Transport-Security` (production only)
- `poweredByHeader: false` removes `X-Powered-By`

---

## 5. Standard API Response Envelope

### Success

```json
{
  "success": true,
  "data": {},
  "meta": {
    "requestId": "550e8400-e29b-41d4-a716-446655440000",
    "timestamp": "2026-12-29T05:00:00.000Z"
  }
}
```

### Error

```json
{
  "success": false,
  "error": {
    "code": "ROUTE_NOT_FOUND",
    "message": "Route GET /api/v1/unknown was not found."
  },
  "meta": {
    "requestId": "550e8400-e29b-41d4-a716-446655440000",
    "timestamp": "2026-12-29T05:00:00.000Z"
  }
}
```

---

## 6. Connection Lifecycle in a Serverless Runtime

There is no process lifecycle to manage, so the Express start/shutdown contract was replaced by
per-invocation connection management:

1. `ensureServerlessDatabaseConnection(env, logger)` reuses a connection cached on
   `globalThis.__gymmyMongoCache`, so a warm Lambda does not reconnect.
2. An in-flight connection promise is shared, so concurrent invocations on one instance do not open
   duplicate connections.
3. `extractExplicitDatabaseName` requires the URI to name a database; a URI without one is rejected
   rather than silently using `test`.
4. `assertVerifiedDatabaseConnection` confirms the connected database matches the configured target
   before any query runs.
5. A failed connection produces `503 DATABASE_CONNECTION_FAILED`; the handler body never runs and
   credentials never appear in the response or the logs.
6. Once the connection is verified, `createCoreIndexes()` runs once per process to create any
   missing index. This is required because `autoIndex` is disabled in production, so without it a
   deployment would run with no indexes — including the partial unique index that stops two Super
   Admins being created concurrently and the TTL indexes that bound collection growth. It is
   additive only, deduplicated by an in-flight promise on `globalThis`, and best-effort: a failure
   is logged and retried rather than failing the request. See
   [DATABASE_ARCHITECTURE.md](./DATABASE_ARCHITECTURE.md).

`GET /api/v1/health` is deliberately declared `requireDb: false` so it can report an outage instead
of failing with one. As a consequence the **first** request to a cold instance reports
`status: "degraded"` with HTTP `503` until some other route establishes the connection.

---

## 7. Logging

`src/lib/config/logger.ts` configures Pino with redaction of `password`, `token`, `authorization`,
cookie headers and related fields. Request bodies are never logged. `handleRouteError` logs 5xx at
`error` level with the error object and `requestId`, and 4xx at `warn` level with only the code,
status and `requestId`.
