# GYMMY — BACKEND STARTUP RECOVERY REPORT

**Date:** 2026-12-29  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Status:** **RECOVERED** (`npm run dev` starts cleanly, `GET /api/v1/health` returns `200`, graceful shutdown verified)

---

## 1. Root Cause of the Startup Failure

`npm run dev` (`tsx watch src/server.ts`) failed during startup with `EnvValidationError`:

```text
EnvValidationError: Invalid environment configuration:
FRONTEND_URL: Invalid input: expected string, received undefined;
ALLOWED_ORIGINS: Invalid input: expected string, received undefined;
JWT_ACCESS_SECRET: Invalid input: expected string, received undefined;
REFRESH_TOKEN_SECRET: Invalid input: expected string, received undefined
```

Two issues caused this failure:

1. **Missing Local `.env` File:** Only `.env.example` existed in `C:\Users\pc\Desktop\gymmy-backend`; no `.env` file had been provisioned locally, leaving all required environment variables `undefined`.
2. **Working-Directory-Coupled `loadEnv()`:** `src/config/env.ts` previously called `dotenv.config()` with no explicit `path`, relying implicitly on `process.cwd()`. Running the backend from any parent directory (e.g. `C:\Users\pc\Desktop`) failed to locate `.env` even when present, and produced no guidance distinguishing a missing `.env` file from missing keys.

---

## 2. Environment-Loading Fixes Applied (`src/config/env.ts`)

- Added `resolveBackendRoot()` using `import.meta.url` (`fileURLToPath` walking up to `package.json`), resolving `<backend-root>/.env` independently of the caller's PowerShell working directory.
- Updated `loadEnv(options?: LoadEnvOptions)` to call `dotenv.config({ path: envFilePath, override: false, quiet: true, processEnv })` when `.env` exists:
  - Preserves existing injected runtime/production environment variables (`override: false`).
  - Preserves fail-fast Zod validation (`parseEnv`) for missing or invalid configuration.
  - Emits an actionable `envFile` validation message when `.env` is absent without logging any secret values.
- Added automated unit coverage in `tests/env.test.ts` verifying root resolution, `override: false` preservation of injected variables, and safe missing-file errors.

---

## 3. Local Environment Variables Configured (`.env`)

Created `C:\Users\pc\Desktop\gymmy-backend\.env` (ignored by `.gitignore`) with local development configuration and freshly generated cryptographically random 256-bit (64-hex-character) distinct secrets (**actual values intentionally omitted**):

| Variable Group            | Variables Configured                                                                                                           | Notes / Security Status                                                   |
| :------------------------ | :----------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ |
| **Runtime & Server**      | `NODE_ENV=development`, `PORT=4000`, `LOG_LEVEL=info`, `BODY_LIMIT=100kb`                                                      | Local development defaults                                                |
| **Origins & CORS**        | `FRONTEND_URL=http://localhost:3000`, `ALLOWED_ORIGINS=http://localhost:3000,https://gymmy-beta.vercel.app`                    | Strict explicit allowlist (wildcard `*` rejected by Zod)                  |
| **Cryptographic Secrets** | `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_SECRET`, `REFRESH_RECOVERY_SECRET`                                                         | Distinct CSPRNG 64-hex-char keys (`crypto.randomBytes(32)`)               |
| **Token & Lease Policy**  | `JWT_ACCESS_EXPIRES_IN=15m`, `REFRESH_TOKEN_EXPIRES_IN=7d`, `REFRESH_RECOVERY_TTL_MS=120000`, `REFRESH_ROTATION_LEASE_MS=5000` | Explicit Stage 4.1.2 recovery bounds                                      |
| **Cookies & Limits**      | `COOKIE_SAME_SITE=lax`, `COOKIE_SECURE=false`, `ACCESS/REFRESH/CSRF_COOKIE_NAME`, `AUTH_RATE_LIMIT_*`                          | Local HTTP dev defaults (`COOKIE_SECURE=true` enforced in production)     |
| **Database & Email**      | `MONGODB_URI=` (empty), `RESEND_API_KEY=` (empty)                                                                              | No local MongoDB service (`127.0.0.1:27017` closed) or Atlas URI provided |

---

## 4. Startup & Health Verification

1. **Started `npm run dev`:**
   - Logged `MONGODB_URI is not set; skipping database connection` (`dbStatus: "not_configured"`).
   - Logged `Gymmy backend server started` on `port: 4000` (`nodeEnv: "development"`).
2. **Verified `GET http://127.0.0.1:4000/api/v1/health`:**
   - Returned HTTP `200` with `database: { status: "not_configured", configured: false }`, accurately reflecting that MongoDB is not configured locally.
3. **Graceful Shutdown:** Dev server process terminated cleanly after verification.

---

## 5. Local MongoDB Setup Path

Because port `127.0.0.1:27017` has no local MongoDB server running and production Atlas must not be touched:

- Automated tests continue to use isolated in-memory MongoDB (`mongodb-memory-server`, database `gymmy_test`).
- For live local development persistence with `npm run dev`, install MongoDB Community Server locally (or run Docker `mongo:8`) and set `MONGODB_URI=mongodb://127.0.0.1:27017/gymmy_dev` (or a dedicated non-production dev Atlas cluster URI) in `.env`.
