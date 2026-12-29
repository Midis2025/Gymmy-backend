# Security Baseline

This document records the foundational security controls of the unified Next.js application, established in Stage 2, hardened in Stages 3/3.2, and carried through the Stage 6.2 migration unchanged.

---

## 1. Dependency Security Baseline (Stage 3.2)

- **Mongoose `9.13.7` / `mongodb` driver `7.9.1`:** Upgraded from Mongoose `8.24.15` (`mongodb@6.20.0`) to resolve `GHSA-qmhq-mh7j-xr7c` (SRV validation redirect), `GHSA-77w5-j825-v4qm` (timeout cross-operation reply exposure), and `GHSA-c5cf-gf4q-92vj` (OIDC host validation).
- **Zod `4.6.7`:** Upgraded from `3.25.76` to resolve `GHSA-mrhx-c7xc-m3w5` (memory exhaustion on oversized collections), with explicit `.max()` string and array bounds across environment schemas.
- **Vitest `5.1.2` (`@vitest/mocker@5.1.2`):** Upgraded dev test runner from `3.2.7` to eliminate vulnerable `tinypool` and `@vitest/mocker` versions.

## 2. Configuration & Secret Management

- Zero hardcoded credentials or fallback secrets in application code (`src/`).
- `.env` is gitignored; `.env.example` contains placeholders only.
- `parseEnv()` (Zod 4) rejects short (< 32 char), identical, oversized, or placeholder secrets (`replace-with`, `changeme`, etc.) and low-entropy strings (`Set(value).size < 8`).
- `EnvValidationError` reports only field names and failure reasons — never raw values.

## 3. HTTP & Transport Hardening

- `X-Powered-By` removed via `poweredByHeader: false` in `next.config.ts`.
- Security headers are applied globally by `next.config.ts` `headers()` rather than by Helmet (which is Express-only): `Content-Security-Policy` (no `unsafe-eval` in production, `frame-ancestors 'none'`, `object-src 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `X-DNS-Prefetch-Control: off`, and `Strict-Transport-Security` in production.
- Strict CORS allowlist (`src/lib/http/cors.ts`) with `credentials: true`. Wildcard `*` is rejected by environment validation, and unknown `Origin` headers receive `403 CORS_ORIGIN_DENIED`.
- Request body parsing capped at `BODY_LIMIT` (`100kb` default), returning `413 PAYLOAD_TOO_LARGE` when exceeded.

## 4. Database, Audit & Error Safety

- `UserModel` (`passwordHash`) and `SessionModel` (`refreshTokenHash`) mark secrets `select: false` and strip them in `toJSON` / `toObject` transforms.
- `AuditLogModel` enforces `pre('save')` existing-doc rejection, `immutable: true` on `createdAt`, query/document mutation hooks, prototype-key blocking (`__proto__`, `constructor`, `prototype`), null-prototype metadata sanitization (`Object.create(null)`), nested-array recursion, and sensitive-value detection/redaction.
- `pino` redacts `authorization`, `cookie`, `set-cookie`, `x-csrf-token`, idempotency keys, and sensitive nested fields (`password`, `passwordHash`, `token`, `refreshToken`, `csrfToken`, `secret`, `apiKey`, `MONGODB_URI`, encrypted recovery material, etc.) — see `LOG_REDACT_PATHS` in `src/lib/config/logger.ts`. Request bodies are never logged.
- Unhandled `500` errors return a generic message (`"An unexpected internal error occurred."`) without stack traces or internal infrastructure details.

## 5. Safe & Bounded Health Endpoint

- `GET /api/v1/health` exposes only `status`, `version`, `uptimeSeconds`, and `database: { status, configured }`, never `MONGODB_URI` or hostnames.
- Live database ping is bounded to `2000ms` (`maxTimeMS: 2000` + `Promise.race`) and safely degrades to HTTP `503` on failure or timeout without unhandled rejections.

## 6. Distributed Rate Limiting (Fail-Closed)

- Brute-force protection on `/auth/initial-setup`, `/auth/register`, `/auth/login`, `/auth/refresh`
  and `/admin/invitations/accept` is enforced by a **MongoDB-backed fixed-window limiter**
  (`src/lib/http/rateLimit.ts`, `rate_limits` collection), shared by every serverless instance.
  `express-rate-limit` was process-local and is no longer used.
- The counter is incremented with one atomic `findOneAndUpdate` upsert, so concurrent instances
  cannot race past the limit; expired windows are reclaimed by a TTL index.
- **If the shared counter cannot be consulted, these endpoints fail closed with
  `503 RATE_LIMIT_UNAVAILABLE`.** There is deliberately no process-local fallback: on a
  multi-instance platform a per-instance counter multiplies the effective quota by the number of
  warm instances, which would remove the protection exactly when the platform is already unhealthy.
- `429` responses carry `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` and
  `Retry-After`, so a well-behaved client can back off instead of retrying into the same wall.

## 7. Index-Dependent Controls

Two security controls are enforced by MongoDB indexes rather than by application code alone, so
they hold only if the indexes exist:

- `unique_single_super_admin_role` (partial unique on `users`) is the database-level backstop
  against two Super Admins being created by concurrent setup requests. The application-level check
  alone has a time-of-check/time-of-use window.
- The TTL indexes on `sessions`, `refresh_recoveries` and `rate_limits` bound how long session,
  encrypted recovery and rate-limit records persist. Without them, encrypted recovery material
  would outlive its intended window.

Because `autoIndex` is disabled in production, these indexes are created by
`createCoreIndexes()` on serverless cold start (best-effort, logged and retried) and
authoritatively by the `npm run db:ensure-indexes` deploy step, which fails loudly.

## 8. Known Limitations

- The limiter keys on client IP. Behind a shared NAT or a large corporate proxy, legitimate users
  share a bucket; conversely, an attacker with a wide address pool is slowed rather than stopped.
  Account-scoped limiting is not yet implemented.
- The fixed-window algorithm permits up to `2 x AUTH_RATE_LIMIT_MAX` requests across a window
  boundary. A sliding window or token bucket would remove that burst, at the cost of more writes.
- `GET /api/v1/health` is declared `requireDb: false` so it can report an outage rather than fail
  with one. The first request to a cold serverless instance therefore reports
  `status: "degraded"` / HTTP `503` until another route establishes the connection. Treat health
  as a readiness signal only after the instance is warm.
