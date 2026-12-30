# Gymmy — Unified Frontend + Backend Migration Report

**Date:** 2026-12-29
**Final project root:** `C:\Users\pc\Desktop\gymmy-backend`
**Repository:** https://github.com/Midis2025/Gymmy-backend (branch `main`)
**Outcome:** Migration complete and verified. `C:\Users\pc\Desktop\gymmy-admin` has been backed up and deleted.

---

## 1. Original architecture

Before unification the product was split across two Desktop folders and two runtimes:

| Project         | Role                                 | Runtime                                                                                 |
| --------------- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| `gymmy-admin`   | Next.js 16 admin dashboard (UI only) | Next.js on port 3000, proxying `/api/v1/*` to the backend via `next.config.ts` rewrites |
| `gymmy-backend` | Express REST API                     | Express on port 4000                                                                    |

The admin project reached the API through `BACKEND_INTERNAL_URL=http://127.0.0.1:4000` — a second
server process and a cross-process hop on every request.

## 2. Final architecture

One Next.js 16 App Router application. The Express server is gone; its modules were re-homed as
Next.js route handlers plus a service/repository layer.

- One `package.json`, one `package-lock.json`, one `node_modules`
- One dev command (`npm run dev`), one build (`npm run build`), one Vercel deployment
- Admin UI at `/admin`, login at `/admin/login`
- APIs at their existing documented `/api/v1/*` paths, served same-origin (no rewrites, no CORS hop)
- Server-side database access only (Mongoose, `runtime = 'nodejs'`)

## 3. Migration matrix — file level

Every file that existed in `gymmy-admin` has an equivalent in the unified project. `diff` was run
file-by-file. "Adapted" means the content was carried over with the changes listed under Notes.

| `gymmy-admin` path                                                                            | Unified path                              | Status        | Notes                                                                                                                            |
| --------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/globals.css`                                                                         | `src/app/globals.css`                     | **Identical** | byte-for-byte                                                                                                                    |
| `src/app/page.tsx`                                                                            | `src/app/page.tsx`                        | **Identical** | byte-for-byte                                                                                                                    |
| `src/app/layout.tsx`                                                                          | `src/app/layout.tsx`                      | Adapted       | 22 to 25 lines; metadata/providers for the unified app                                                                           |
| `src/app/admin/login/page.tsx`                                                                | `src/app/(auth)/admin/login/page.tsx`     | Adapted       | 169 to 203 lines; moved into the `(auth)` route group, setup-state handling added                                                |
| `src/app/admin/page.tsx`                                                                      | `src/app/admin/page.tsx`                  | Adapted       | 263 to 357 lines; extra overview metrics                                                                                         |
| `src/app/admin/users/page.tsx`                                                                | `src/app/admin/users/page.tsx`            | Adapted       | 817 to 967 lines; invitation flow added                                                                                          |
| `src/app/admin/audit-logs/page.tsx`                                                           | `src/app/admin/audit-logs/page.tsx`       | Adapted       | import paths; `AdminInvitation` filter option added                                                                              |
| `src/app/admin/settings/page.tsx`                                                             | `src/app/admin/settings/page.tsx`         | Adapted       | import paths only (280 to 280 lines)                                                                                             |
| `src/components/AdminGuard.tsx`                                                               | `src/components/admin/AdminGuard.tsx`     | Adapted       | 60 to 83 lines; setup-redirect handling                                                                                          |
| `src/components/AdminShell.tsx`                                                               | `src/components/admin/AdminShell.tsx`     | Adapted       | 193 to 195 lines; Administrators nav entry                                                                                       |
| `src/components/ConfirmDialog.tsx`                                                            | `src/components/admin/ConfirmDialog.tsx`  | **Identical** | relocated only                                                                                                                   |
| `src/components/GymmyLogo.tsx`                                                                | `src/components/layout/GymmyLogo.tsx`     | **Identical** | relocated only                                                                                                                   |
| `src/components/ToastProvider.tsx`                                                            | `src/components/ui/ToastProvider.tsx`     | **Identical** | relocated only                                                                                                                   |
| `src/lib/api/client.ts`                                                                       | `src/lib/api/client.ts`                   | Adapted       | same-origin paths; `initial-setup` and `invitations/accept` added to the public-route list; "backend server" wording generalised |
| `src/lib/api/admin.ts`                                                                        | `src/lib/api/admin.ts`                    | Adapted       | 212 to 296 lines; invitation endpoints                                                                                           |
| `src/lib/api/types.ts`                                                                        | `src/lib/api/types.ts`                    | Adapted       | 85 to 115 lines; invitation and setup types                                                                                      |
| `src/lib/auth/AuthProvider.tsx`                                                               | `src/lib/auth/AuthProvider.tsx`           | Adapted       | 108 to 115 lines                                                                                                                 |
| `tests/admin-auth-and-dashboard.test.tsx`                                                     | `tests/admin-auth-and-dashboard.test.tsx` | Adapted       | 438 lines; re-pointed at unified imports                                                                                         |
| `tests/setup.ts`                                                                              | `tests/setup.ts`                          | Migrated      | now shared by the whole suite                                                                                                    |
| `next.config.ts`                                                                              | `next.config.ts`                          | **Replaced**  | rewrites to Express removed (same-origin now); CSP and security headers added                                                    |
| `.env.example` (`BACKEND_INTERNAL_URL`)                                                       | `.env.example`                            | **Obsolete**  | no second server to point at                                                                                                     |
| `package.json` / lockfile                                                                     | merged                                    | **Replaced**  | single manifest                                                                                                                  |
| `eslint.config.mjs`, `.prettierrc`, `postcss.config.mjs`, `tsconfig.json`, `vitest.config.ts` | unified equivalents                       | **Replaced**  | single toolchain                                                                                                                 |

**No file in `gymmy-admin` was left without an equivalent.** No functionality was dropped; where the
files differ, the unified version is a superset.

## 4. Migration matrix — functionality level

| Capability                                             | Status                         | Where                                                          |
| ------------------------------------------------------ | ------------------------------ | -------------------------------------------------------------- |
| Administrator login                                    | Complete                       | `/admin/login`                                                 |
| First-time Super Admin setup                           | Complete (**new**)             | `/admin/setup`, `POST /api/v1/auth/initial-setup`              |
| Admin invitation accept                                | Complete (**new**)             | `/admin/invite/accept`                                         |
| Dashboard homepage and metrics                         | Complete                       | `/admin`                                                       |
| Navigation / sidebar                                   | Complete                       | `AdminShell`                                                   |
| User management and detail view                        | Complete (detail view **new**) | `/admin/users`, `/admin/users/[id]`                            |
| Administrator management                               | Complete (**new**)             | `/admin/administrators`                                        |
| Audit logs and filtering                               | Complete                       | `/admin/audit-logs`                                            |
| Account settings, password change, revoke sessions     | Complete                       | `/admin/settings`                                              |
| Role-based visibility (super_admin vs admin)           | Complete                       | `AdminGuard` plus per-page gating                              |
| Toasts, confirm dialogs, shared UI                     | Complete                       | `src/components/ui`, `src/components/admin`                    |
| Gymmy branding / logo                                  | Complete                       | `src/components/layout/GymmyLogo.tsx`, `public/gymmy-icon.svg` |
| Responsive desktop and mobile layout                   | Complete                       | preserved from the original Tailwind markup                    |
| Single-flight refresh-token rotation in the API client | Complete                       | `src/lib/api/client.ts`                                        |

No placeholder pages, no dead navigation links and no inert buttons were introduced.

## 5. Assets

`gymmy-admin` had **no** `public/` directory — it shipped no images, fonts or icons. All branding was
inline SVG inside `GymmyLogo.tsx`, which migrated unchanged. The unified project adds
`public/gymmy-icon.svg`. Nothing was lost.

## 6. Verification performed before deletion

| #   | Check                                    | Result                                                                                                                                               |
| --- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Every required page has an equivalent    | Pass                                                                                                                                                 |
| 2   | Every component migrated                 | Pass                                                                                                                                                 |
| 3   | All assets available                     | Pass (none existed to migrate)                                                                                                                       |
| 4   | Admin workflows present                  | Pass                                                                                                                                                 |
| 5   | API integrations working                 | Pass (local production-mode smoke test)                                                                                                              |
| 6   | Authentication working                   | Pass (`setup-status` 200, `me` 401 unauthenticated, login 401 on bad credentials)                                                                    |
| 7   | Authorization working                    | Pass (`/admin/overview` 401 unauthenticated)                                                                                                         |
| 8   | Production build                         | Pass (`npm run build`, exit 0)                                                                                                                       |
| 9   | Admin dashboard verified locally         | Pass                                                                                                                                                 |
| 10  | Runs with no reference to the old folder | Pass — grep across `src`, `scripts`, `tests` and every config file returned zero hits for `gymmy-admin`, `BACKEND_INTERNAL_URL` and `127.0.0.1:4000` |

## 7. Backup and deletion

**Backup location:** `C:\Users\pc\Desktop\gymmy-backend\_migration_backup\`

| Backup                             | Contents                                      |
| ---------------------------------- | --------------------------------------------- |
| `gymmy-admin-pre-merge/`           | Complete original admin project (32 files)    |
| `gymmy-backend-express-pre-merge/` | Complete original Express backend (107 files) |

139 files in total. Fidelity was confirmed with a recursive `diff` of the live `gymmy-admin` folder
against its backup (excluding `node_modules`, `.next`, `tsconfig.tsbuildinfo`): **identical**.
`.env.local` — which contained only `BACKEND_INTERNAL_URL=http://127.0.0.1:4000` and no secrets — was
added to the backup during this session for completeness.

`_migration_backup/` is excluded from Git (`.gitignore`) and from deployment (`.vercelignore`), so it
stays on the workstation and never reaches GitHub or Vercel.

**Deletion:** `C:\Users\pc\Desktop\gymmy-admin` was removed after all ten checks above passed, and is
verified absent. The Desktop now contains only `gymmy-backend` for this product. `npm run build` was
re-run after the deletion and exits 0.

## 8. Final structure

```text
gymmy-backend/
├── src/
│   ├── app/
│   │   ├── (auth)/admin/{login,setup,invite/accept}/
│   │   ├── admin/{,administrators,audit-logs,settings,users,users/[id]}/
│   │   └── api/v1/{auth,admin,users,health}/
│   ├── components/{admin,layout,ui}/
│   ├── lib/{api,api-handlers,auth,config,db,http,users,utils,validation}/
│   ├── models/          # Mongoose models
│   ├── repositories/
│   ├── services/
│   └── types/
├── public/gymmy-icon.svg
├── docs/                # architecture, security, API, openapi.yaml
├── scripts/             # bootstrap-super-admin, ensure-indexes, check-env
├── tests/               # 21 files, 189 tests
├── _migration_backup/   # gitignored, deploy-ignored
├── package.json         # single manifest
├── package-lock.json    # single lockfile
├── next.config.ts
├── tsconfig.json
└── README.md
```

Confirmed: one `package.json`, one lockfile, one Next.js application, one dev command, one production
build, one Vercel deployment, no missing frontend dependencies and no references to the deleted
Desktop folder.
