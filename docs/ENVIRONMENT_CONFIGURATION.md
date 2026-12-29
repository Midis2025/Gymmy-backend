# Environment Configuration

Environment variables are loaded via `dotenv` and validated using **Zod 4** (`zod@4.6.7`) in `src/lib/config/env.ts` with explicit string and origin-list size bounds (`MONGODB_URI <= 2048`, `FRONTEND_URL <= 512`, `ALLOWED_ORIGINS <= 4096` / `20` origins). If any required variable is missing, malformed, oversized, or uses a known weak/placeholder secret, startup aborts immediately with `EnvValidationError` without printing secret values.

---

## Variable Reference

| Variable                              | Required | Default               | Validation / Notes                                                                                                                                              |
| :------------------------------------ | :------: | :-------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                            |    No    | `development`         | `development \| test \| production`                                                                                                                             |
| `PORT`                                |    No    | `3000`                | Integer `1..65535`. **Informational only** — the HTTP port is set by the Next.js CLI (`next dev -p 3000` / `next start -p 3000`) and on Vercel by the platform. |
| `LOG_LEVEL`                           |    No    | `info`                | `fatal \| error \| warn \| info \| debug \| trace \| silent` (`silent` used automatically in `test` when `LOG_LEVEL=info`)                                      |
| `BODY_LIMIT`                          |    No    | `100kb`               | Matches `^\d+(b\|kb\|mb)$`                                                                                                                                      |
| `MONGODB_URI`                         | Stage 3+ | _(unset)_             | Optional in foundation mode; if set, must start with `mongodb://` or `mongodb+srv://` and contain no `<username>`/`<password>` placeholders                     |
| `ALLOW_ATLAS_DEV_BOOTSTRAP`           |    No    | `false`               | Must be `"true"` (with `NODE_ENV=development`, exact cluster host `cluster0.v9tzhkk.mongodb.net`, exact DB `gymmy_dev`) for Atlas CLI bootstrap                 |
| `MONGODB_MAX_POOL_SIZE`               |    No    | `10`                  | Integer `1..100`                                                                                                                                                |
| `MONGODB_MIN_POOL_SIZE`               |    No    | `2`                   | Integer `0..50`; must not exceed `MONGODB_MAX_POOL_SIZE`                                                                                                        |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` |    No    | `5000`                | Integer `1000..60000`                                                                                                                                           |
| `MONGODB_SOCKET_TIMEOUT_MS`           |    No    | `20000`               | Integer `1000..120000`                                                                                                                                          |
| `MONGODB_CONNECT_TIMEOUT_MS`          |    No    | `10000`               | Integer `1000..60000`                                                                                                                                           |
| `FRONTEND_URL`                        | **Yes**  | _(none)_              | Valid `http://` or `https://` origin (no path/query/hash; trailing slash normalized)                                                                            |
| `ALLOWED_ORIGINS`                     | **Yes**  | _(none)_              | Comma-separated explicit origins; `*` wildcard is forbidden; must include `FRONTEND_URL`                                                                        |
| `JWT_ACCESS_SECRET`                   | **Yes**  | _(none)_              | Minimum 32 chars (max 512); rejects placeholder markers and low-entropy strings; no default fallback                                                            |
| `JWT_ACCESS_EXPIRES_IN`               |    No    | `15m`                 | Matches `^\d+(s\|m\|h\|d)$`                                                                                                                                     |
| `JWT_ISSUER`                          |    No    | `gymmy-api`           | JWT `iss` claim (`1..128` chars)                                                                                                                                |
| `JWT_AUDIENCE`                        |    No    | `gymmy-web`           | JWT `aud` claim (`1..128` chars)                                                                                                                                |
| `REFRESH_TOKEN_SECRET`                | **Yes**  | _(none)_              | Minimum 32 chars (max 512); must differ from `JWT_ACCESS_SECRET`; no default fallback                                                                           |
| `REFRESH_TOKEN_EXPIRES_IN`            |    No    | `7d`                  | Matches `^\d+(s\|m\|h\|d)$`                                                                                                                                     |
| `REFRESH_RECOVERY_SECRET`             |    No    | _(derived via HKDF)_  | Optional >= 32 char secret for AES-256-GCM recovery cache encryption; must differ from access/refresh secrets when set                                          |
| `REFRESH_RECOVERY_TTL_MS`             |    No    | `120000`              | Integer `1000..300000` ms (max 5 min recovery window for idempotent retries)                                                                                    |
| `REFRESH_ROTATION_LEASE_MS`           |    No    | `5000`                | Integer `1000..60000` ms lease after which stalled `rotating` sessions can be recovered                                                                         |
| `COOKIE_DOMAIN`                       |    No    | _(unset)_             | Leave blank for host-only/localhost cookies; set e.g. `.gymmy.com` for same-site subdomains                                                                     |
| `COOKIE_SAME_SITE`                    |    No    | `lax`                 | `strict \| lax \| none` (`none` requires `COOKIE_SECURE=true`)                                                                                                  |
| `COOKIE_SECURE`                       |    No    | `NODE_ENV=production` | `"true"` or `"false"`; must be `true` in production and whenever `COOKIE_SAME_SITE=none`                                                                        |
| `ACCESS_COOKIE_NAME`                  |    No    | `gymmy_access`        | `3..64` chars (`[a-zA-Z0-9_-]+`); must be distinct from refresh/CSRF cookie names                                                                               |
| `REFRESH_COOKIE_NAME`                 |    No    | `gymmy_refresh`       | `3..64` chars (`[a-zA-Z0-9_-]+`); scoped to `Path=/api/v1/auth`                                                                                                 |
| `CSRF_COOKIE_NAME`                    |    No    | `gymmy_csrf`          | `3..64` chars (`[a-zA-Z0-9_-]+`); readable double-submit CSRF cookie                                                                                            |
| `AUTH_RATE_LIMIT_WINDOW_MS`           |    No    | `900000`              | Integer `1000..3600000` (ms)                                                                                                                                    |
| `AUTH_RATE_LIMIT_MAX`                 |    No    | `20`                  | Integer `1..1000` requests per window                                                                                                                           |
| `RESEND_API_KEY`                      | Stage 4+ | _(unset)_             | Optional in Stage 2; minimum 10 chars when set                                                                                                                  |
| `EMAIL_FROM`                          | Stage 4+ | _(unset)_             | Optional in Stage 2; must be valid email or `Name <email@domain>` when set                                                                                      |

---

## Generating Secrets Locally

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Run twice to generate distinct values for `JWT_ACCESS_SECRET` and `REFRESH_TOKEN_SECRET`.
