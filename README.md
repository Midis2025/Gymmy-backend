# Gymmy

Unified **Next.js 16 full-stack application** for the Gymmy fitness platform: the admin web UI and the
entire `/api/v1` backend run in a single Next.js process.

> **Current Phase:** Phase 1 — Stage 6.3 (test-suite migration, security regression coverage, build stabilisation).

> **There is no separate Express backend and no port 4000.** The Express implementation was
> migrated in Stage 6.2 and is retained read-only under `_migration_backup/` for reference.
> Everything is served from `http://localhost:3000`.

---

## Tech Stack

| Concern          | Choice                                                                           |
| :--------------- | :------------------------------------------------------------------------------- |
| Runtime          | Node.js `>=22.0.0` (verified on `v22.20.0`), npm `>=10.0.0`                      |
| Framework        | Next.js `16.5.3` (App Router, Turbopack) + React `19.1`                          |
| Language         | TypeScript `5.8`, strict mode (`noUncheckedIndexedAccess`, `noImplicitOverride`) |
| API layer        | Route Handlers under `src/app/api/v1/**`, all `runtime = 'nodejs'`               |
| Database         | MongoDB Atlas via Mongoose `9.x`                                                 |
| Password hashing | Argon2id (`argon2`)                                                              |
| Tokens           | `jsonwebtoken` (HS256 access JWT) + opaque CSPRNG refresh tokens                 |
| Validation       | Zod `4.x`                                                                        |
| Logging          | Pino `9.x` with sensitive-field redaction                                        |
| Testing          | Vitest `5.x`, `mongodb-memory-server`, `@testing-library/react`                  |
| Tooling          | ESLint (`typescript-eslint` strictTypeChecked), Prettier                         |
| Deployment       | Vercel (serverless)                                                              |

---

## Local Setup

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Create your local `.env` from the template**

   ```bash
   cp .env.example .env
   ```

   Generate distinct high-entropy values for `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_SECRET` and
   (optionally) `REFRESH_RECOVERY_SECRET` — at least 32 characters each:

   ```bash
   openssl rand -hex 32
   ```

   Set `MONGODB_URI` to a connection string whose path segment names the database explicitly, e.g.
   `mongodb+srv://<user>:<password>@<cluster-host>/gymmy_dev`. The application refuses to start
   against a URI with no explicit database name. Never commit `.env`.

3. **Start the development server**

   ```bash
   npm run dev
   ```

   The whole application — UI **and** API — is served from `http://localhost:3000`.

4. **Verify**

   ```bash
   curl http://localhost:3000/api/v1/health
   curl http://localhost:3000/api/v1/auth/setup-status
   ```

   Then open <http://localhost:3000/admin>.

### Production mode locally

```bash
npm run build
npm start          # next start -p 3000
```

`next start` runs with `NODE_ENV=production`, which makes the environment schema **require**
`COOKIE_SECURE=true`. Over plain `http://localhost` that would prevent cookies from being set, so
production-mode smoke testing on localhost is limited to unauthenticated routes. For an
authenticated local run, use `npm run dev`.

---

## Database Selection

| Environment       | Database            | Notes                                                                      |
| :---------------- | :------------------ | :------------------------------------------------------------------------- |
| Local development | `gymmy_dev`         | Approved non-production Atlas database. Named explicitly in `MONGODB_URI`. |
| Automated tests   | `gymmy_test`        | In-memory (`mongodb-memory-server`). Never Atlas — see below.              |
| Production        | (to be provisioned) | Injected through Vercel environment variables only.                        |

The test harness enforces isolation in `tests/helpers/dbTestEnv.ts`: it refuses to run if the
connected database is named `gymmy`, `gymmy_dev`, `gymmy_prod` or `gymmy_production`, or if the
name does not contain `test`. There is no silent fallback to a live database.

---

## First-Time Super Admin Setup

Exactly one `super_admin` can exist, enforced by the partial unique index
`unique_single_super_admin_role` on the `users` collection. There are two provisioning paths:

### 1. Web setup (recommended)

1. Visit `http://localhost:3000/admin/setup`.
2. `GET /api/v1/auth/setup-status` reports `{ setupRequired: true, superAdminExists: false }` while
   no `super_admin` exists.
3. `POST /api/v1/auth/initial-setup` creates the account, records the mandatory
   `ADMIN_SUPER_ADMIN_INITIALIZED` audit entry, and issues a session immediately.
4. Once a `super_admin` exists the endpoint is **permanently closed** and returns `409`. The role
   cannot be chosen by the client; it is assigned server-side.

The endpoint requires a CSRF token (`GET /api/v1/auth/csrf`), an allowed `Origin`, and is rate
limited.

### 2. Bootstrap CLI (local MongoDB)

```bash
npm run bootstrap:super-admin
```

See [scripts/README.md](./scripts/README.md) for the full safety contract.

### Subsequent administrators

A `super_admin` invites further administrators; `admin` accounts cannot create or delete users.

| Capability                                  | `member` | `admin` | `super_admin` |
| :------------------------------------------ | :------: | :-----: | :-----------: |
| `GET /api/v1/admin/overview`                |    ✗     |    ✓    |       ✓       |
| `GET /api/v1/admin/users`                   |    ✗     |    ✓    |       ✓       |
| `POST /api/v1/admin/users`                  |    ✗     |    ✗    |       ✓       |
| `PATCH /api/v1/admin/users/:id`             |    ✗     |    ✓    |       ✓       |
| `PATCH /api/v1/admin/users/:id/status`      |    ✗     |    ✓    |       ✓       |
| `DELETE /api/v1/admin/users/:id`            |    ✗     |    ✗    |       ✓       |
| `GET /api/v1/admin/audit-logs`              |    ✗     |    ✓    |       ✓       |
| `GET/POST /api/v1/admin/invitations`        |    ✗     |    ✗    |       ✓       |
| `POST /api/v1/admin/invitations/:id/resend` |    ✗     |    ✗    |       ✓       |

Invitation acceptance (`POST /api/v1/admin/invitations/accept`) is unauthenticated by design — it
is gated by a single-use, hashed, 48-hour invitation token — and the resulting role is assigned by
the server, never taken from the request body.

---

## Available Scripts

| Script                          | Description                                                      |
| :------------------------------ | :--------------------------------------------------------------- |
| `npm run dev`                   | Start Next.js dev server (UI + API) on `http://localhost:3000`   |
| `npm run build`                 | Production build (`next build`, includes a full type check)      |
| `npm start`                     | Serve the production build on `http://localhost:3000`            |
| `npm run typecheck`             | Strict TypeScript type-check (`tsc --noEmit`)                    |
| `npm run lint`                  | ESLint across the repository                                     |
| `npm run format`                | Format with Prettier                                             |
| `npm run format:check`          | Verify Prettier formatting without writing                       |
| `npm test`                      | Run the full Vitest suite (backend + frontend projects)          |
| `npm run test:watch`            | Vitest in watch mode                                             |
| `npm run typegen`               | Regenerate Next.js route types                                   |
| `npm run bootstrap:super-admin` | Interactive CLI to provision the initial local `super_admin`     |
| `npm run db:ensure-indexes`     | Create any missing MongoDB index; deploy step, fails loudly      |
| `npm run env:check`             | Validate configuration against the real schema; prints no values |

---

## Running Tests

```bash
npm test                                # both projects
npx vitest run --project backend        # Node environment, MongoDB Memory Server
npx vitest run --project frontend       # jsdom + Testing Library
npx vitest run tests/auth.security.test.ts
```

- The **backend** project spins up an isolated in-memory MongoDB per test file and resets every
  collection between tests, so no test depends on another's data or on file ordering.
- The **frontend** project renders admin pages in jsdom with `tests/setup.ts`.
- Tests never contact MongoDB Atlas and never read the project `.env`; `tests/helpers/testEnv.ts`
  generates fresh random secrets per test run.

---

## API Surface

Base prefix: `/api/v1`. Every route handler returns the same envelope and sets `X-Request-Id`.

| Group               | Status      | Endpoints                                                                                                                                                                                                                           |
| :------------------ | :---------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Health              | Implemented | `GET /health`                                                                                                                                                                                                                       |
| Authentication      | Implemented | `GET /auth/csrf`, `GET /auth/setup-status`, `POST /auth/initial-setup`, `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`, `GET /auth/me`, `POST /auth/change-password` |
| Account recovery    | `501`       | `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`, `/auth/sessions` (Stage 4.2)                                                                                                                                 |
| Admin & RBAC        | Implemented | `/admin/overview`, `/admin/users`, `/admin/users/:id`, `/admin/users/:id/status`, `/admin/audit-logs`                                                                                                                               |
| Invitations         | Implemented | `/admin/invitations`, `/admin/invitations/accept`, `/admin/invitations/:id/resend`                                                                                                                                                  |
| User self-service   | Implemented | `GET /users/profile`, `PATCH /users/profile`                                                                                                                                                                                        |
| Reserved Phase 2    | `501`       | `/admin/{programs,nutrition,subscriptions,payments,pricing,trials}`, `/users/account`                                                                                                                                               |
| Unknown `/api/v1/*` | `404`       | Catch-all returns `ROUTE_NOT_FOUND`                                                                                                                                                                                                 |

Full reference: [docs/API_DOCUMENTATION.md](./docs/API_DOCUMENTATION.md) and
[docs/openapi.yaml](./docs/openapi.yaml).

---

## Deploying to Vercel

Prerequisites:

1. Set every required environment variable in the Vercel project (see
   [docs/ENVIRONMENT_CONFIGURATION.md](./docs/ENVIRONMENT_CONFIGURATION.md)). `.env` is **not**
   deployed; production values come from Vercel only.
2. `COOKIE_SECURE=true` is mandatory — the environment schema rejects `false` when
   `NODE_ENV=production`.
3. `ALLOWED_ORIGINS` must list the exact deployed origins. Wildcards are rejected.
4. Allow Vercel's egress addresses in the MongoDB Atlas network access list, and point
   `MONGODB_URI` at the production database with an explicit database name in the path.
5. `ALLOW_ATLAS_DEV_BOOTSTRAP` must be absent or `false` in production.
6. Keep `argon2`, `mongoose`, `mongodb` and `pino` in `serverExternalPackages` (already configured
   in `next.config.ts`) so the native and CommonJS packages are not bundled.
7. Run `npm run db:ensure-indexes` against the production database as a deploy step. The app also
   creates missing indexes best-effort on cold start, but `autoIndex` is disabled in production,
   so this step is what makes index creation a verified precondition rather than a retry. It is
   additive only — it never drops an index and never touches documents.

8. Validate the configuration before deploying:

   ```bash
   npm run env:check -- --production
   ```

   This runs the application's own schema against the current process environment with
   `NODE_ENV=production` and no `.env` file, exactly as a Vercel function sees it. It reports
   variable names and constraint messages only, never values. Any variable it rejects is one the
   deployed API will answer with `503 SERVICE_CONFIGURATION_ERROR` on **every** endpoint,
   because the environment is validated before any route logic runs.

No `vercel.json` is required; the framework preset handles the build. `.vercelignore` excludes
`_migration_backup`, `tests`, `docs` and `*.md` from the deployment.

---

## Documentation

- [docs/BACKEND_ARCHITECTURE.md](./docs/BACKEND_ARCHITECTURE.md) — folder layout, request pipeline, response envelope
- [docs/AUTHENTICATION_ARCHITECTURE.md](./docs/AUTHENTICATION_ARCHITECTURE.md) — cookies, CSRF, refresh rotation, crash recovery
- [docs/API_DOCUMENTATION.md](./docs/API_DOCUMENTATION.md) — endpoint reference
- [docs/openapi.yaml](./docs/openapi.yaml) — OpenAPI 3.1 schema
- [docs/DATABASE_ARCHITECTURE.md](./docs/DATABASE_ARCHITECTURE.md) — collections, indexes, TTLs
- [docs/ENVIRONMENT_CONFIGURATION.md](./docs/ENVIRONMENT_CONFIGURATION.md) — environment variables and validation
- [docs/SECURITY_BASELINE.md](./docs/SECURITY_BASELINE.md) — security controls
- [scripts/README.md](./scripts/README.md) — Super Admin bootstrap CLI
