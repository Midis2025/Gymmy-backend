# Operational Scripts — Super-Admin Bootstrap CLI

## Purpose

`scripts/bootstrap-super-admin.ts` provisions the **initial** `super_admin` account in an approved **local** MongoDB database through an interactive, hardened terminal workflow.

### Relationship to the web setup flow

Since Stage 6.2 there are **two** provisioning paths, and they are mutually exclusive in effect
because the `unique_single_super_admin_role` partial unique index permits exactly one
`super_admin` document:

| Path                                | Entry point                                        | Allowed target                                                 | Audit action                     |
| :---------------------------------- | :------------------------------------------------- | :------------------------------------------------------------- | :------------------------------- |
| **Web setup** (normal)              | `/admin/setup` → `POST /api/v1/auth/initial-setup` | Any configured database, including Atlas `gymmy_dev`           | `ADMIN_SUPER_ADMIN_INITIALIZED`  |
| **This CLI** (operational fallback) | `npm run bootstrap:super-admin`                    | Loopback MongoDB only, unless `ALLOW_ATLAS_DEV_BOOTSTRAP=true` | `ADMIN_SUPER_ADMIN_BOOTSTRAPPED` |

The web endpoint is not an unguarded hole: it requires an allowed `Origin` and a CSRF token, is
rate limited, assigns the role server-side (a `role` field in the request body is ignored), and
returns `409` permanently once a `super_admin` exists. The CLI remains the only path that works
with no HTTP server running and is refused outright when `NODE_ENV=production`.

---

## Prerequisites & Local MongoDB Setup

1. Ensure Node.js `>= 22.0.0` and npm `>= 10.0.0` are installed and `npm install` has completed.
2. Start a local MongoDB instance (e.g. MongoDB Community Server or Docker `mongo:8`) listening on `127.0.0.1:27017` (`localhost`).
3. Configure `.env` in the backend root (`gymmy-backend/.env`) with required Stage 2/4/5 settings and an explicit development URI:

```env
NODE_ENV=development
MONGODB_URI=mongodb://127.0.0.1:27017/gymmy_dev
# Or, when explicitly authorized for the dedicated Atlas dev cluster (cluster0.v9tzhkk.mongodb.net / gymmy_dev):
ALLOW_ATLAS_DEV_BOOTSTRAP=true
```

_(Never place production credentials or Atlas SRV URIs in local `.env`; bootstrap strictly rejects them.)_

---

## Execution & Secure Password Entry

Run from the backend project root (`C:\Users\pc\Desktop\gymmy-backend`):

```powershell
npm run bootstrap:super-admin
```

- **CLI arguments containing credentials (`--password`, positional strings) are rejected (`CLI_ARGS_FORBIDDEN`).**
- Passwords (`Password (hidden)` and `Confirm password (hidden)`) are read in TTY raw mode without echoing characters to the terminal and never logged.
- Before provisioning, the CLI displays the target `NODE_ENV`, host, normalized email, `role: super_admin`, and `accountStatus: active`, and requires typing exact `CONFIRM` to proceed.

---

## Expected Success & Failure Behaviour

- **Success (Exit `0`):** Syncs schema indexes (`unique_single_super_admin_role`), hashes the password with **Argon2id** (`64 MiB`, `t=3`, `p=1`), persists the active verified `super_admin` user, records `ADMIN_SUPER_ADMIN_BOOTSTRAPPED` in `audit_logs`, prints safe summary (`User ID`, `Email`, `Role`, `Account status`), and disconnects Mongoose cleanly.
- **Common Safe Failures (Exit `1`):**
  - `[BOOTSTRAP_FORBIDDEN_IN_PRODUCTION]` — `NODE_ENV=production` is blocked.
  - `[BOOTSTRAP_REMOTE_DB_FORBIDDEN]` / `[BOOTSTRAP_UNAUTHORIZED_HOST]` — `mongodb+srv://` Atlas and remote/non-loopback hosts are rejected.
  - `[BOOTSTRAP_MISSING_MONGODB_URI]` / `[BOOTSTRAP_AMBIGUOUS_DB_NAME]` / `[BOOTSTRAP_FORBIDDEN_DB_NAME]` — Missing URI, missing DB name, system DBs (`admin`, `local`, `config`), or `*prod*` DB names are rejected.
  - `[SUPER_ADMIN_ALREADY_EXISTS]` — Existing `super_admin` detected or concurrent insert rejected at the MongoDB partial unique index (`unique_single_super_admin_role`), preserving all existing `super_admin` and `admin` accounts.
  - `[BOOTSTRAP_AUDIT_FAILED]` — Compensating rollback deletes the newly inserted user if mandatory audit persistence fails.

---

## Verification via Authentication & Admin APIs

After provisioning, start the unified Next.js application with `npm run dev` (UI and API on `http://localhost:3000` — there is no separate backend process and no port 4000) and verify:

1. Authenticate via `POST /api/v1/auth/login` with your bootstrapped email and password (`200 OK`, HTTP-only `gymmy_access`, `gymmy_refresh`, and `gymmy_csrf` cookies set).
2. Verify identity with `GET /api/v1/auth/me` (`role: "super_admin"`).
3. Verify administrative privilege with `GET /api/v1/admin/overview` (`200 OK`) and `GET /api/v1/admin/audit-logs?action=ADMIN_SUPER_ADMIN_BOOTSTRAPPED`.

   (Accounts created through the web setup flow are recorded as `ADMIN_SUPER_ADMIN_INITIALIZED` instead.)
