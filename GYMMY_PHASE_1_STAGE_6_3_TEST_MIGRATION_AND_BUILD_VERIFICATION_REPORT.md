# GYMMY — Phase 1 / Stage 6.3

## Test Suite Migration, Security Regression Verification & Build Stabilisation Report

| Field        | Value                                                                                 |
| :----------- | :------------------------------------------------------------------------------------ |
| Workspace    | `C:\Users\pc\Desktop\gymmy-backend`                                                   |
| Application  | Gymmy unified Next.js 16.5.3 full-stack app (App Router, Turbopack)                   |
| Node / npm   | `v22.20.0` / `>=10.0.0`                                                               |
| Report date  | 2026-12-29                                                                            |
| Stage status | **COMPLETE** — with two documented deviations in §10 and §14                          |
| Git          | No repository exists. Nothing was initialised, committed, pushed, merged or deployed. |

---

## 1. Executive Summary

Stage 6.2 delivered a working Next.js full-stack application but left the repository unable to
pass validation: `npm run typecheck` reported **129 errors**, `npm run build` failed, and **15 of
the 15 Express-era test files could not even load**. The application code was not the problem —
every single error originated in `tests/`.

Stage 6.3 migrated the entire test suite to the Next.js architecture, restored and extended the
security regression coverage, fixed the remaining lint and formatting failures, resolved the
Turbopack file-tracing warning, and hardened the rate limiter to fail closed. All five mandatory
validation commands now exit `0`, and the production build was smoke-tested in production mode.

| Metric                            | Stage 6.2 (before)                          | Stage 6.3 (after)                                     |
| :-------------------------------- | :------------------------------------------ | :---------------------------------------------------- |
| `npm run typecheck`               | exit 2 — 129 errors                         | **exit 0**                                            |
| `npm test`                        | 15 test files failed to load                | **exit 0 — 17 files, 156 tests, 0 failed, 0 skipped** |
| `npm run lint`                    | exit 1 — 1 error                            | **exit 0**                                            |
| `npm run format:check`            | exit 1 — 13 files                           | **exit 0**                                            |
| `npm run build`                   | exit 1                                      | **exit 0, no warnings**                               |
| Production-mode smoke test        | never run                                   | **16/16 checks pass**                                 |
| Rate limiter when MongoDB is down | silently degraded to a per-instance counter | **fails closed with `503`**                           |

No file under `src/` was changed to make a test pass. The three `src/` changes made in this stage
(§7, §8, §11) each strengthen or clarify behaviour, and each is covered by a new test.

---

## 2. Original Stage 6.2 Blockers and Their Root Cause

### 2.1 The 129 TypeScript errors

Every error was in `tests/`; a control experiment confirmed it. A temporary
`tsconfig.simvercel.json` identical to `tsconfig.json` except for `"exclude": ["tests/**"]` was
created, compiled, and then deleted along with its `.tsbuildinfo`:

```
npx tsc --noEmit -p tsconfig.simvercel.json   -> exit 0
```

That proved **100 % of the failures were the unmigrated test suite**, not the migrated application.

The errors fell into three groups:

| Group                                                           | Count (approx.) | Cause                                                                                                                       |
| :-------------------------------------------------------------- | :-------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| `Cannot find module 'supertest'` / `'express'`                  | 11 files        | The suite drove an Express app through supertest. Neither package exists in the Next.js app.                                |
| `Cannot find module '../src/modules/...'`                       | all 15 files    | Stage 6.2 replaced `src/modules/<domain>/**` with `src/{models,repositories,services,lib}/**`. Every import path was stale. |
| `Cannot find name 'createApp'` / `ReturnType<typeof createApp>` | several         | The Express app factory no longer exists.                                                                                   |

### 2.2 The other three blockers

| Blocker                                                                                                          | Resolution     |
| :--------------------------------------------------------------------------------------------------------------- | :------------- |
| `npm run lint` — `@typescript-eslint/consistent-type-imports` at `src/lib/http/handler.ts:2`                     | Fixed in §8.   |
| `npm run format:check` — 13 unformatted files                                                                    | Fixed in §8.   |
| Turbopack warning: `existsSync()` in `src/lib/config/env.ts` traces the whole project into the serverless bundle | Fixed in §9.2. |

### 2.3 A Windows-specific tooling failure discovered during the work

Vitest failed on _every_ test, including a trivial `describe/it`, with
`Vitest failed to find the current suite` and `Cannot read properties of undefined (reading 'config')`.

Root cause: running vitest from a shell whose working directory is the Git-Bash-style
`/c/Users/...` (lower-case drive letter) breaks vitest's module identity on Windows. Running from
PowerShell at `C:\Users\pc\Desktop\gymmy-backend` works. **Every test run in this report was
executed from PowerShell at the capitalised absolute path.**

During diagnosis a wrong hypothesis was briefly tested (`npm install -D vite@7.3.8`). It did not
help and was fully reverted: `package.json` and `package-lock.json` were restored from backups
taken beforehand, `npm install` was re-run, vite returned to `8.4.6`, and `package.json` was
verified byte-identical to its pre-experiment state. **There is no net dependency change in this
stage.**

---

## 3. Test Architecture Adopted

Express and supertest are gone, but the suite still had to exercise the _real_ production
pipeline — not a re-implementation of it. The solution is a three-layer harness, all of it inside
`tests/helpers/`, with no network sockets and no HTTP server.

```
          tests/*.test.ts
                 │
      ┌──────────┴───────────┐
      │                      │
tests/helpers/          tests/helpers/
 routeAgent.ts   ──────► routeClient.ts
 (supertest-shaped       (builds a real NextRequest,
  agent over the          invokes the handler,
  real route table)       parses the response)
      │                      │
      └──────────┬───────────┘
                 ▼
   src/lib/api-handlers/*.handlers.ts
                 ▼
   src/lib/http/handler.ts  ← the PRODUCTION pipeline, unchanged
      requestId → CORS → Origin/Referer → CSRF → bounded JSON body
      → DB connect → rate limit → auth → RBAC → handler → headers
                 ▼
   tests/helpers/dbTestEnv.ts → mongodb-memory-server (gymmy_test)
```

### 3.1 `tests/helpers/routeClient.ts` (new, 235 lines)

The core primitive. `callRoute(handler, options)` constructs a genuine `NextRequest` — method,
path, query string, headers, cookies, body (parsed or raw), and a `params: Promise<...>` route
context exactly as Next.js 16 supplies it — invokes the route handler, and returns a
`RouteResponse` with `status`, parsed `body`, `headers` and `Set-Cookie` entries extracted via
`headers.getSetCookie()`. Also exports `CookieJar`, `expectErrorEnvelope()` and
`expectSuccessEnvelope()`.

**Nothing is stubbed.** The handler under test is the same function the route file exports, so
every middleware stage in `createApiHandler` executes for real.

### 3.2 `tests/helpers/routeAgent.ts` (new, 299 lines)

A supertest-shaped façade over `callRoute`, with a route table mirroring `src/app/api/v1/**`
including `:id` parameters and the catch-all 404. It provides `.get/.post/.patch/.put/.delete`,
chainable `.set()`/`.send()`, automatic cookie persistence, and an `AgentResponse` whose shape
(`status`, `body`, `text`, lower-cased `headers`, `set-cookie` array) matches what the old suite
expected.

This existed for a specific reason: `refresh-recovery.security.test.ts` (590 lines) and
`refresh-orphan-consistency.security.test.ts` (487 lines) are the two most security-critical and
most intricate suites in the project. Mechanically rewriting their assertion bodies would have
risked silently weakening them. The agent let their behavioural assertions migrate **unchanged**.

### 3.3 `tests/helpers/dbTestEnv.ts` (new, 123 lines)

Database isolation and fixtures — see §6.

### 3.4 `tests/helpers/testEnv.ts` (rewritten)

Generates a complete, valid `AppEnv` with **freshly random 32-byte secrets per call**
(`randomBytes(32).toString('hex')`), so no test shares key material and no test can accidentally
pass because of a hard-coded secret. It never reads the project `.env`.

### 3.5 `vitest.config.ts` (rewritten)

Two projects, both with an explicit `@` → `src` alias:

| Project    | Environment | Include               | Notes                                                               |
| :--------- | :---------- | :-------------------- | :------------------------------------------------------------------ |
| `backend`  | `node`      | `tests/**/*.test.ts`  | `fileParallelism: false`, `testTimeout: 30 s`, `hookTimeout: 120 s` |
| `frontend` | `jsdom`     | `tests/**/*.test.tsx` | `setupFiles: ['./tests/setup.ts']`                                  |

`fileParallelism: false` is deliberate: each Mongo-backed file owns an isolated in-memory server,
so sequential execution keeps memory predictable **and makes cross-file ordering dependencies
structurally impossible**.

`__dirname` was replaced with `import.meta.dirname`, removing a Vite `configLoader: 'native'`
warning caused by `"type": "module"`.

---

## 4. All Migrated Test Files

17 files, 156 tests, 0 failed, 0 skipped.

|   # | File                                                | Tests | Migration performed                                                                                                                                                |
| --: | :-------------------------------------------------- | ----: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | `tests/env.test.ts`                                 |    13 | Import paths rewritten to `@/lib/config/env`; `PORT` expectation `4000` → `3000`.                                                                                  |
|   2 | `tests/models.unit.test.ts`                         |    14 | Import paths rewritten to `@/models/**`.                                                                                                                           |
|   3 | `tests/health.test.ts`                              |     4 | Rewritten onto `createHealthHandlers` + `callRoute`. Version `0.1.0` → `0.2.0`. Helmet header assertions relocated to `http-security`.                             |
|   4 | `tests/http-security.test.ts`                       |    28 | **New.** Replaces the deleted `cors-and-app.test.ts` and `routing-and-errors.test.ts`.                                                                             |
|   5 | `tests/database.integration.test.ts`                |    10 | Supertest section swapped for `createHealthHandlers` + `callRoute`; new block for `extractExplicitDatabaseName` / `assertVerifiedDatabaseConnection`.              |
|   6 | `tests/lifecycle.test.ts`                           |     8 | Rewritten. `createServerLifecycle` tests (no custom server exists) replaced by serverless fail-closed equivalents; **plus 2 new rate-limiter fail-closed tests**.  |
|   7 | `tests/auth.security.test.ts`                       |    15 | Fully rewritten onto `callRoute`; **plus** a new `RateLimit-*` header test and new 429-header assertions.                                                          |
|   8 | `tests/refresh-rotation.security.test.ts`           |     6 | Service-level tests ported directly; HTTP tests onto `callRoute`; **plus a new lease-expiry reclaim test**.                                                        |
|   9 | `tests/refresh-recovery.security.test.ts`           |    10 | Migrated to `createAgent`; the ephemeral `node:http` server removed; test 3 reframed as a "response never reached the client" retry with the same Idempotency-Key. |
|  10 | `tests/refresh-orphan-consistency.security.test.ts` |     4 | Migrated to `createAgent`; assertions unchanged.                                                                                                                   |
|  11 | `tests/admin.security.test.ts`                      |     4 | Migrated to `createAgent`.                                                                                                                                         |
|  12 | `tests/user-profile-and-password.security.test.ts`  |     2 | Migrated to `createAgent`.                                                                                                                                         |
|  13 | `tests/bootstrap-super-admin.security.test.ts`      |     6 | Migrated; CLI import extension fixed; a **pre-existing broken assertion** corrected (see §5.4).                                                                    |
|  14 | `tests/bootstrap-crash-recovery.security.test.ts`   |     4 | Migrated to the new helpers.                                                                                                                                       |
|  15 | `tests/invitations.security.test.ts`                |    10 | **New** — coverage group F had no tests at all.                                                                                                                    |
|  16 | `tests/super-admin-web-setup.security.test.ts`      |     8 | **New** — the web Super Admin setup path had no tests.                                                                                                             |
|  17 | `tests/admin-auth-and-dashboard.test.tsx`           |    10 | **Restored** from `_migration_backup/gymmy-admin-pre-merge/`, with component import paths remapped to the merged tree.                                             |

### 4.1 Import path rewrite map

Applied across all migrated files:

| Express-era path                                         | Next.js path                                 |
| :------------------------------------------------------- | :------------------------------------------- |
| `../src/config/env.js`                                   | `@/lib/config/env`                           |
| `../src/config/models.js`                                | `@/lib/config/models`                        |
| `../src/config/database.js`                              | `@/lib/db/database`                          |
| `../src/config/logger.js`                                | `@/lib/config/logger`                        |
| `../src/modules/users/user.model.js`                     | `@/models/user.model`                        |
| `../src/modules/users/user.mapper.js`                    | `@/lib/users/user.mapper`                    |
| `../src/modules/sessions/session.model.js`               | `@/models/session.model`                     |
| `../src/modules/sessions/session.repository.js`          | `@/repositories/session.repository`          |
| `../src/modules/sessions/refresh-recovery.model.js`      | `@/models/refresh-recovery.model`            |
| `../src/modules/sessions/refresh-recovery.repository.js` | `@/repositories/refresh-recovery.repository` |
| `../src/modules/audit-logs/audit-log.model.js`           | `@/models/audit-log.model`                   |
| `../src/modules/audit-logs/audit-log.service.js`         | `@/services/audit-log.service`               |
| `../src/modules/auth/auth.service.js`                    | `@/services/auth.service`                    |
| `../src/modules/auth/password.utils.js`                  | `@/lib/auth/password.utils`                  |
| `../src/modules/auth/token.utils.js`                     | `@/lib/auth/token.utils`                     |
| `../src/modules/auth/cookie.utils.js`                    | `@/lib/auth/cookie.utils`                    |
| `../src/modules/admin/admin.service.js`                  | `@/services/admin.service`                   |
| `../src/modules/admin/super-admin-bootstrap.service.js`  | `@/services/super-admin-bootstrap.service`   |
| `../src/utils/AppError.js`                               | `@/lib/utils/AppError`                       |
| `'../scripts/bootstrap-super-admin.js'`                  | `'../scripts/bootstrap-super-admin'`         |
| `./helpers/<x>.js`                                       | `./helpers/<x>`                              |

---

## 5. Security Coverage Restored

All seven required coverage groups are present and passing.

### Group A — Environment & Database (`env.test.ts`, `models.unit.test.ts`, `database.integration.test.ts`, `lifecycle.test.ts`) — 45 tests

- Zod schema validation: required vars, bounds, weak/placeholder/low-entropy secret rejection,
  identical-secret rejection, `COOKIE_SECURE` must be `true` in production, wildcard origin
  rejection, `EnvValidationError` never echoes values.
- Model registry, index definitions, `select: false` on `passwordHash` / `refreshTokenHash`,
  `toJSON`/`toObject` stripping, audit-log immutability and prototype-key blocking.
- `extractExplicitDatabaseName` requires an explicit DB name; refuses the implicit `test` default
  outside `NODE_ENV=test`; `DATABASE_NOT_CONFIGURED`; target-mismatch detection.
- Connection lifecycle: connecting-state wait, bounded disconnect, fail-closed `503` with the
  handler body **never** executed, and no credential material in the error response.

### Group B — Authentication (`auth.security.test.ts`) — 15 tests

Registration (validation, server-assigned `member` role, duplicate handling); login (unknown
email timing mitigation, wrong password, suspended account, `pending_verification` refusal);
access-token verification (algorithm confusion, issuer/audience, `tokenVersion`, session
revocation); RBAC on an authenticated route; CSRF enforcement; rate limiting with `RateLimit-*`
headers on both success and `429`; log redaction verified by capturing the Pino stream.

### Group C — Refresh-token security (`refresh-rotation`, `refresh-recovery`, `refresh-orphan-consistency`) — 20 tests

This is the critical area and **nothing was simplified**. The database-backed coordination was
preserved exactly; no in-memory-only lock was substituted.

| Behaviour                                                                                                        | Covered |
| :--------------------------------------------------------------------------------------------------------------- | :------ |
| Rotation issues a new token and invalidates the old one                                                          | ✓       |
| Single-use enforcement                                                                                           | ✓       |
| Atomic `active → rotating` claim                                                                                 | ✓       |
| Bounded rotation lease (`REFRESH_ROTATION_LEASE_MS`)                                                             | ✓       |
| **Lease expiry reclaim** — a crashed `rotating` session with a lapsed lease is reclaimable                       | ✓ (new) |
| `rollbackClaim` on downstream failure                                                                            | ✓       |
| Replay detection → family revocation + `AUTH_REFRESH_REUSE_DETECTED` + `401 REFRESH_TOKEN_REUSED`                | ✓       |
| Concurrent refresh without a matching key → `401 REFRESH_IN_PROGRESS`, no family revocation, cookies not cleared | ✓       |
| Lost-response recovery (response never reached the client) with the same Idempotency-Key                         | ✓       |
| Idempotency-key format validation (length, distinct-character floor)                                             | ✓       |
| AEAD-encrypted recovery payload, AAD-bound, stored in `refresh_recoveries`                                       | ✓       |
| Recovery TTL expiry and cleanup                                                                                  | ✓       |
| Orphaned-rotation recovery (crash after `S2` creation)                                                           | ✓       |
| Password change invalidates outstanding sessions and recoveries                                                  | ✓       |
| Logout / logout-all during rotation                                                                              | ✓       |
| Cross-instance concurrency resolved through database state                                                       | ✓       |

### Group D — Super Admin bootstrap — 18 tests

- `bootstrap-super-admin.security.test.ts` (6): production refusal, remote/Atlas host refusal,
  forbidden DB names, CLI credential arguments rejected, single-super-admin index enforcement,
  compensating rollback when the mandatory audit write fails.
- `bootstrap-crash-recovery.security.test.ts` (4): partial-state recovery and idempotence.
- `super-admin-web-setup.security.test.ts` (8, **new**): `setup-status` before and after; first
  creation plus immediate login plus the mandatory `ADMIN_SUPER_ADMIN_INITIALIZED` audit entry;
  permanent `409` closure; concurrent-setup single winner; CSRF required with no session present;
  disallowed Origin refused; **no client-supplied role escalation**; rate limiting.

### Group E — Admin & RBAC (`admin.security.test.ts`, `user-profile-and-password.security.test.ts`) — 6 tests

Role matrix enforcement, `super_admin`-only create/delete, self-demotion and self-deletion
protection, audit trail on administrative mutations, profile update authorisation, password change
requiring the current password and invalidating other sessions.

### Group F — Invitations (`invitations.security.test.ts`, **new**) — 10 tests

`super_admin`-only creation; token stored **hashed**, never in plaintext; 48-hour expiry;
admin/member/unauthenticated refusal; duplicate-pending and existing-account `409`s; single-use
atomic acceptance with a **server-assigned** `admin` role; unknown and expired token rejection;
concurrent acceptance race produces exactly one account; resend rotates the token; CSRF required;
the list endpoint never exposes token hashes.

### Group G — HTTP & application security (`http-security.test.ts`, **new**) — 28 tests

CORS allowlist, preflight, denial, and no-Origin handling; Origin **and** Referer validation;
CSRF modes (`auto` / `required` / `exempt`) and timing-safe comparison; request-ID acceptance and
generation; body limits via `parseBodyLimitToBytes` and `413`; malformed JSON → `400 INVALID_JSON`;
`404 ROUTE_NOT_FOUND`; `501` stubs returning **after** auth and RBAC; `handleRouteError` behaviour
for `AppError`, `ZodError` and unexpected errors, including production detail suppression; and the
`next.config.ts` header set (CSP, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy,
`poweredByHeader: false`, `serverExternalPackages`).

### 5.4 A pre-existing broken assertion, corrected

`bootstrap-super-admin.security.test.ts` asserted
`.toThrow(/BOOTSTRAP_FORBIDDEN_IN_PRODUCTION/i)`. Jest/Vitest match that regex against the error
**message**, but the message is `"Super-admin bootstrap CLI is forbidden when NODE_ENV=production."`
— the string `BOOTSTRAP_FORBIDDEN_IN_PRODUCTION` is the `AppError.code`, not the message.

This was verified against `_migration_backup/.../super-admin-bootstrap.service.ts` to be
**byte-identical pre-merge**, so it is a pre-existing defective assertion, not a migration
regression. (One call site at line 257 happened to pass because it also matched `|forbidden`; the
one at line 353 did not.) It is now asserted correctly in a `try`/`catch` against **both** the
message regex and the `AppError.code` / `statusCode`.

---

## 6. Database Isolation Strategy

**Automated tests never contact MongoDB Atlas.** Every Mongo-backed suite runs against
`mongodb-memory-server` in a database named `gymmy_test`.

The interlock lives in `tests/helpers/dbTestEnv.ts` and runs before every reset:

```ts
const FORBIDDEN_DB_NAMES = new Set(['gymmy_dev', 'gymmy', 'gymmy_prod', 'gymmy_production']);

export function assertConnectedToTestDatabase(): string {
  // ...
  if (FORBIDDEN_DB_NAMES.has(lower)) {
    throw new Error(
      `Safety violation: tests attempted to run against non-test database "${dbName}"`,
    );
  }
  if (!lower.includes('test')) {
    throw new Error(`Safety violation: test database name "${dbName}" must contain "test"`);
  }
}
```

| Requirement                                           | How it is met                                                                                                                      |
| :---------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| Isolated database                                     | `mongodb-memory-server`, one instance per test file.                                                                               |
| Never silently fall back to `gymmy_dev`               | Explicit deny-list **plus** a positive requirement that the name contain `test`. Both must pass.                                   |
| Reject execution if the target is not a test database | `assertConnectedToTestDatabase()` throws before any reset or seed.                                                                 |
| Separate secrets                                      | `createTestEnv()` generates fresh random 32-byte secrets per call; the project `.env` is never read by tests.                      |
| Cleanup between tests                                 | `resetTestDatabase()` runs `deleteMany({})` on **every** collection, including `rate_limits`.                                      |
| Repeatable                                            | No ambient state; each file builds its own env and fixtures.                                                                       |
| Concurrency-safe fixtures                             | `seedUser()` produces a real Argon2id hash and unique identifiers per call.                                                        |
| No file-order dependence                              | `fileParallelism: false` plus a full reset in `beforeEach` makes ordering irrelevant; files were also run individually to confirm. |

The frontend project (`jsdom`) touches no database at all.

---

## 7. TypeScript Fixes

`npm run typecheck`: **129 errors → 0**. No compiler setting was weakened. `tsconfig.json`
retains `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`,
and `tests/**` remains **inside** the type-check scope.

| Fix                                                                                                                                                | Scope                             |
| :------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------- |
| Removed all `supertest` / `express` imports; replaced with `callRoute` / `createAgent`                                                             | 11 files                          |
| Rewrote every `../src/modules/**` import to the Stage 6.2 layout (§4.1)                                                                            | 15 files                          |
| `ReturnType<typeof createApp>` → `ReturnType<typeof createAgent>` in the `loginAs` helper                                                          | `tests/admin.security.test.ts:75` |
| Typed the new helpers fully (`RouteHandler`, `RouteResponse`, `CallRouteOptions`, `RouteAgent`, `AgentResponse`) — no `any`, no `@ts-expect-error` | `tests/helpers/*`                 |

`src/` had **zero** TypeScript errors before this stage and has zero now.

---

## 8. Lint & Formatting Fixes

`npm run lint`: **1 error → 0**. No blanket `eslint-disable` comment was added anywhere, and no
rule was relaxed in `eslint.config.mjs`.

| File                            | Rule                                         | Fix                                                                                                                                                                                                                      |
| :------------------------------ | :------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/http/handler.ts:1-2`   | `@typescript-eslint/consistent-type-imports` | `NextResponse` was imported as a value but used only in type positions (lines 60, 65, 147). Merged into the existing `import type { NextRequest } ...` → `import type { NextRequest, NextResponse } from 'next/server';` |
| `tests/http-security.test.ts:1` | same rule (introduced by the new file)       | `import { NextResponse }` → `import type { NextResponse }`                                                                                                                                                               |

Both were verified to be genuinely type-only before changing them.

`npm run format:check`: **13 files → 0**. `npm run format` (Prettier) was run across the
repository; it reformatted the 13 files carried over from Stage 6.2
(`next.config.ts`, `src/app/(auth)/admin/setup/page.tsx`, `src/app/admin/users/[id]/page.tsx`,
`src/app/admin/users/page.tsx`, `src/lib/api-handlers/{admin,auth}.handlers.ts`,
`src/lib/db/database.ts`, `src/lib/http/{apiResponse,handler,security}.ts`,
`src/services/{auth,email,invitation}.service.ts`) plus the new and modified test files and docs.
Formatting is now clean repository-wide.

---

## 9. Production Build Results

### 9.1 Result

```
npm run build   -> exit 0
```

```
▲ Next.js 16.5.3 (Turbopack)
- Environments: .env
✓ Running next.config.ts took 46ms
  Creating an optimized production build ...
✓ Compiled successfully in 1654ms
  Running TypeScript ...
  Finished TypeScript in 5.7s ...
✓ Generating static pages using 11 workers (11/11) in 544ms
  Finalizing page optimization ...
```

**No warnings.** 10 static pages, 1 dynamic page, 32 dynamic API routes, 1 Proxy (Middleware).

### 9.2 Turbopack file-tracing warning — resolved

Stage 6.2 emitted:

> Static analysis determined that this filesystem access causes the whole project to be traced and
> included in the output. … leads to all source files (including the public folder) to be deployed
> as part of the server code.

Three `existsSync()` calls in `src/lib/config/env.ts` (lines 362, 367, 380) build their paths
dynamically, so Turbopack cannot bound them and conservatively traces everything.

Two of Next.js's four suggested remedies were rejected:

- _"Only use them in development"_ — **unsafe here.** `next start` sets `NODE_ENV=production`, so
  gating on it would break local `.env` loading for the production-mode smoke test required by §9.
- _"Make the path statically scoped to a subfolder"_ — not applicable; the target _is_ the project
  root.

The documented opt-out was applied, with an explanatory comment on `resolveBackendRoot`:

```ts
if (existsSync(/*turbopackIgnore: true*/ resolve(process.cwd(), 'package.json'))) {
```

The hint affects **build-time file tracing only**; the runtime lookup is byte-for-byte unchanged,
so `.env` loading works identically in development, test and `next start`.

**Verified effective.** The route trace for `/api/v1/users/profile` was inspected after the fix:

```
traced files: 700
entries under public/, tests/, _migration_backup/ or .env: 0
```

(The single incidental match was `node_modules/sonic-boom/types/tests/test.ts`, a dependency's own
type file.) The trace is now scoped to `node_modules` dependencies.

### 9.3 Build-compatibility inspection

| Check                                 | Result                                                                                                                                                                                                                                                                                                       |
| :------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server/client boundary                | Every `'use client'` file imports only client-safe modules. The nine apparent hits on `@/lib/auth/...` are all `AuthProvider.tsx`, which is itself `'use client'` and imports only React and the browser fetch client. No client component imports `@/services`, `@/models`, `@/repositories` or `@/lib/db`. |
| Node runtime for Mongoose / Argon2id  | **32 of 32** route files declare `export const runtime = 'nodejs'`.                                                                                                                                                                                                                                          |
| Dynamic rendering                     | **32 of 32** route files declare `export const dynamic = 'force-dynamic'`.                                                                                                                                                                                                                                   |
| Native / CJS package bundling         | `serverExternalPackages: ['argon2', 'mongoose', 'mongodb', 'pino']` in `next.config.ts`.                                                                                                                                                                                                                     |
| Accidental client exposure of secrets | `.next/static` (21 files) scanned for every `.env` value of ≥16 characters and for the names `MONGODB_URI`, `JWT_SECRET`, `REFRESH_TOKEN_SECRET`, `REFRESH_RECOVERY_SECRET`, `CSRF_SECRET`, `mongodb+srv`. **0 matches.** There are no `NEXT_PUBLIC_*` variables.                                            |
| Unnecessary deployment files          | `.vercelignore` excludes `_migration_backup`, `tests`, `docs` and `*.md`. Confirmed absent from the function trace. No `vercel.json` is needed.                                                                                                                                                              |

---

## 10. Production-Mode Smoke Test Results

```
npm run build && npx next start -p 3100     (NODE_ENV=production, COOKIE_SECURE=true)
```

### 10.1 Two deviations, stated plainly

**(a) Port 3100 instead of 3000.** Port 3000 was occupied by a `next dev` server (PID 8800) that
was already running when this session began. I did not start it, and the operating instruction is
to stop only processes I started, so it was left alone and the production server was bound to a
free port. The port is purely a CLI flag (`next start -p`); nothing about routing, middleware or
handler behaviour differs. **Port 4000 was confirmed to have no listener at all**, and a direct
request to `http://127.0.0.1:4000/api/v1/health` fails to connect — the Express backend is not
required.

**(b) `COOKIE_SECURE=true` injected as a process environment variable for the run.** This is not a
workaround for a defect — it is the correct security control firing. The local `.env` has
`COOKIE_SECURE=false` (right for `http://localhost` development), and the Zod schema **refuses** it
under `NODE_ENV=production`:

```
EnvValidationError: Invalid environment configuration:
  COOKIE_SECURE: COOKIE_SECURE must be true in production
```

Without the override, every API route returned `500`. No file was modified; the variable was
supplied for that process only. The consequence is that cookies are marked `Secure` and therefore
cannot be set over plain HTTP, so **authenticated** flows cannot be smoke-tested on localhost in
production mode. Authenticated behaviour is covered instead by the 156-test suite.

### 10.2 Results — all 10 required routes plus 6 additional security checks

|   # | Route / check                                                     | Expected            | Actual                                                                                             | Verdict |
| --: | :---------------------------------------------------------------- | :------------------ | :------------------------------------------------------------------------------------------------- | :------ |
|   1 | `GET /`                                                           | redirect to admin   | `307` → `/admin`                                                                                   | PASS    |
|   2 | `GET /admin`                                                      | `200` HTML          | `200` `text/html`, 7 156 B                                                                         | PASS    |
|   3 | `GET /admin/login`                                                | `200` HTML          | `200` `text/html`, 13 808 B                                                                        | PASS    |
|   4 | `GET /admin/setup`                                                | `200` HTML          | `200` `text/html`, 10 816 B                                                                        | PASS    |
|   5 | `GET /admin/users`                                                | `200` guarded shell | `200` `text/html`, 7 653 B                                                                         | PASS    |
|   6 | `GET /admin/audit-logs`                                           | `200` guarded shell | `200` `text/html`, 7 663 B                                                                         | PASS    |
|   7 | `GET /api/v1/health`                                              | `200` healthy       | `200` `{"status":"ok","database":"connected"}`                                                     | PASS    |
|   8 | `GET /api/v1/auth/setup-status`                                   | `200`               | `200` `{"setupRequired":false,"superAdminExists":true}`                                            | PASS    |
|   9 | `GET /api/v1/auth/me` (no cookie)                                 | `401`               | `401 AUTHENTICATION_REQUIRED`                                                                      | PASS    |
|  10 | `GET /api/v1/admin/users` (no cookie)                             | `401`               | `401 AUTHENTICATION_REQUIRED`                                                                      | PASS    |
|  11 | `GET /api/v1/does-not-exist`                                      | `404`               | `404 ROUTE_NOT_FOUND`                                                                              | PASS    |
|  12 | `GET /api/v1/admin/programs` (501 stub, no auth)                  | `401`, not `501`    | `401 AUTHENTICATION_REQUIRED`                                                                      | PASS    |
|  13 | `POST /api/v1/auth/login` with `Origin: https://evil.example.com` | rejected            | `403 CORS_ORIGIN_DENIED`                                                                           | PASS    |
|  14 | `POST /api/v1/auth/initial-setup` with no CSRF token              | rejected            | `403 CSRF_TOKEN_INVALID`                                                                           | PASS    |
|  15 | Security headers on `/`                                           | present             | CSP present, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `X-Powered-By` **absent** | PASS    |
|  16 | `X-Request-Id` on API responses                                   | present             | present                                                                                            | PASS    |
|   — | Port 4000 listener                                                | none                | no service; connection refused                                                                     | PASS    |

**16 / 16 pass.** Guarded admin pages were additionally inspected: the server-rendered HTML for
`/admin/users` contains **0 email-like strings** and no `super_admin` reference — it is a shell,
with data fetched client-side after `AdminGuard` authenticates.

### 10.3 One behaviour worth knowing

`GET /api/v1/health` on the **very first** request to a cold instance returned
`503 {"status":"degraded","database":{"status":"disconnected"}}`, then `200 "ok"` on every
subsequent request. This is by design: the health route declares `requireDb: false` so that it can
_report_ an outage rather than _fail with_ one, which means it does not itself establish the
connection. See §11.4.

---

## 11. Serverless Security Review

### 11.1 Database connection caching — sound

`ensureServerlessDatabaseConnection()` caches on `globalThis.__gymmyMongoCache` and shares a single
in-flight connect promise, so a warm instance never reconnects and concurrent invocations on one
instance never open duplicates. `extractExplicitDatabaseName()` requires the URI to name a
database — no silent fallback to the driver default `test` — and
`assertVerifiedDatabaseConnection()` confirms the connected database matches the configured target
before any query. On failure: `503 DATABASE_CONNECTION_FAILED`, handler body never executed, no
credential material in the response or logs. Covered by `lifecycle.test.ts`.

### 11.2 Distributed rate limiting — **changed to fail closed**

**Finding (the principal one of this review).** `enforceRateLimit` previously fell back to a
process-local `Map` whenever `mongoose.connection.readyState !== connected`:

```ts
if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
  return consumeInMemoryBucket(bucketId, options.max, windowEndMs, nowMs); // REMOVED
}
```

On Vercel each serverless instance has its own memory, so this fallback **multiplies the effective
quota by the number of concurrently warm instances** — it removes brute-force protection precisely
when the platform is already unhealthy, and does so silently.

All five rate-limited endpoints are security-critical: `/auth/initial-setup`, `/auth/register`,
`/auth/login`, `/auth/refresh`, `/admin/invitations/accept`. All declare `requireDb: true`, so the
connection check at pipeline stage 6 usually runs first — but a connection dropping between stage 6
and stage 7 still reaches the fallback, and nothing structurally prevented a future
`requireDb: false` route from being rate limited.

**Resolution.** The in-memory fallback was removed entirely. `src/lib/http/rateLimit.ts` now
defines `RateLimitUnavailableError` (`503 RATE_LIMIT_UNAVAILABLE`) and raises it both when Mongoose
is not connected and when the `findOneAndUpdate` throws. The limiter remains a single atomic upsert
with a TTL index, so concurrent instances cannot race past the limit.

Per the stage instruction, **no new infrastructure dependency was introduced** — no Redis, no
Upstash, nothing paid. The existing MongoDB collection remains the only coordination substrate.

Two new tests in `tests/lifecycle.test.ts` prove it: with Mongoose disconnected, a rate-limited
handler returns `503 RATE_LIMIT_UNAVAILABLE` and the business logic is **never invoked**, and ten
repeated attempts all fail the same way.

### 11.3 `429` responses now advertise the window — fixed

**Finding.** `RateLimit-*` headers were attached only on the non-throwing path in
`createApiHandler`, so a `429` carried none of them. A well-behaved client had no way to know when
to retry and would simply retry into the same wall.

**Resolution.** `RateLimitExceededError` now carries the window state, and the `catch` block in
`createApiHandler` attaches `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` and
`Retry-After` to the `429`. Asserted in `auth.security.test.ts`.

### 11.4 Health endpoint cold-start reporting — documented, not changed

`GET /api/v1/health` declares `requireDb: false` so it can report an outage instead of failing with
one. The consequence is that the first request to a cold instance reports `degraded` / `503`. This
is the correct trade-off for a health probe, but it means **health must be treated as a readiness
signal only once the instance is warm**; a platform health check that fires exactly once per cold
start will see a false negative. Recorded in `docs/SECURITY_BASELINE.md` §7.

### 11.5 Rotation coordination and `inFlightRefreshes` — sound as designed

`AuthService.inFlightRefreshes` is process-local, which looks alarming in a serverless context. It
is **not** the coordination mechanism — it is a same-instance fast path that coalesces concurrent
refreshes sharing an `Idempotency-Key`. Correctness across instances rests entirely on database
state: the atomic `active → rotating` claim, the bounded `rotationLeaseExpiresAt` lease, the
AEAD-encrypted `refresh_recoveries` records, and family-wide revocation. A second instance that
misses the in-process map simply follows the database path (`handleNonActiveSession`) and reaches
the same outcome. This is exercised by the cross-instance concurrency test. **No change made.**

### 11.6 Lease handling — sound

`REFRESH_ROTATION_LEASE_MS` (default 5 000 ms) bounds a claim. A crashed instance that left a
session in `rotating` does not strand it: once the lease lapses, the next request atomically
reclaims it, revoking any orphaned pre-recovery `S2` and rolling `S1` back. A new test in
`refresh-rotation.security.test.ts` proves this explicitly.

### 11.7 Session recovery — sound

`refresh_recoveries` is MongoDB-backed with a TTL index, AES-256-GCM encrypted, and AAD-bound to
`userId|sourceSessionId|targetSessionId|familyId|idempotencyKeyHash`. It works across instances and
across cold starts. **The mechanism was not simplified in any way.**

### 11.8 Audit logging — sound

Audit writes are mandatory where they matter: the Super Admin bootstrap performs a compensating
rollback (deleting the just-created user) if the audit write fails, so an unaudited `super_admin`
cannot exist. `AuditLogModel` blocks updates, marks `createdAt` immutable, strips prototype keys,
and redacts sensitive values.

### 11.9 Behaviour when MongoDB is unavailable — summary

| Endpoint class                        | Behaviour                                            | Assessment                                                     |
| :------------------------------------ | :--------------------------------------------------- | :------------------------------------------------------------- |
| `requireDb: true` (almost everything) | `503 DATABASE_CONNECTION_FAILED`, handler never runs | Fail closed                                                    |
| Rate-limited endpoints                | `503 RATE_LIMIT_UNAVAILABLE`, handler never runs     | Fail closed (changed this stage)                               |
| `GET /api/v1/health`                  | `503` with `status: "degraded"`                      | Correct — reports the outage                                   |
| `GET /api/v1/auth/csrf`               | `200`, issues a token                                | Acceptable — a CSRF token is self-contained and grants nothing |
| `404` catch-all                       | `404 ROUTE_NOT_FOUND`                                | Correct                                                        |

---

## 12. Documentation Updated

| File                                  | Change                                                                                                                                                                                                                                                                                                                                                                                               |
| :------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`                           | **Rewritten.** Was "Express.js + TypeScript backend … listens on `http://localhost:4000`". Now documents the unified Next.js architecture, correct `npm run dev` on `http://localhost:3000`, the real script table, database selection per environment, first-time Super Admin setup (both paths), the full RBAC capability matrix, test execution, the API surface, and Vercel prerequisites.       |
| `docs/BACKEND_ARCHITECTURE.md`        | **Rewritten.** Removed `src/app.ts` / `src/server.ts` / `createServerLifecycle()` / `src/modules/**` / the Express middleware list / Helmet. Added the real folder tree, the 11-stage `createApiHandler` pipeline with failure behaviour per stage, the `next.config.ts` header set, and serverless connection lifecycle.                                                                            |
| `docs/AUTHENTICATION_ARCHITECTURE.md` | Topology table row 4 replaced (`localhost:3000 → localhost:4000` is gone; the unified app is now the documented topology). CSRF section rewritten to describe the three real modes. Rate-limiting section rewritten for the MongoDB-backed fail-closed limiter. New section on where authentication runs and on cross-instance rotation coordination.                                                |
| `docs/openapi.yaml`                   | Title/version → `Gymmy API` / `0.2.0`; description rewritten; server URL `http://localhost:4000/api/v1` → `http://localhost:3000/api/v1`; "Express.js" removed. **10 missing paths added** (`/auth/setup-status`, `/auth/initial-setup`, the three invitation endpoints, the four Stage 4.2 `501` stubs, `/users/account`). 15 → 25 documented paths. Verified to parse as valid YAML / OpenAPI 3.1. |
| `scripts/README.md`                   | Corrected the false claim _"No public HTTP endpoint exists for `super_admin` creation"_ — `POST /api/v1/auth/initial-setup` does exactly that. Added a comparison table of the two provisioning paths with their distinct audit actions (`ADMIN_SUPER_ADMIN_INITIALIZED` vs `ADMIN_SUPER_ADMIN_BOOTSTRAPPED`) and the web endpoint's guards. Removed port-4000 instructions.                         |
| `docs/SECURITY_BASELINE.md`           | Helmet → `next.config.ts` headers; `src/config/cors.ts` → `src/lib/http/cors.ts`; redaction list corrected against `LOG_REDACT_PATHS`. **New §6** (fail-closed distributed rate limiting) and **§7** (known limitations).                                                                                                                                                                            |
| `docs/DATABASE_ARCHITECTURE.md`       | All `src/modules/**` and `src/config/models.ts` paths corrected; the `src/server.ts` graceful-shutdown paragraph replaced with the serverless connection-management description.                                                                                                                                                                                                                     |
| `docs/ENVIRONMENT_CONFIGURATION.md`   | `src/config/env.ts` → `src/lib/config/env.ts`; `PORT` default `4000` → `3000` with a note that it is informational only (the Next.js CLI and Vercel set the real port).                                                                                                                                                                                                                              |
| `docs/API_DOCUMENTATION.md`           | Header updated: unified app, one origin, no Express, no port 4000.                                                                                                                                                                                                                                                                                                                                   |
| `.env.example`                        | `PORT=4000` → `PORT=3000` with an explanatory comment; `FRONTEND_URL` comment clarified.                                                                                                                                                                                                                                                                                                             |

No secret, credential, connection string or token value appears in any documentation file.

---

## 13. Files Created, Modified and Removed

### Created

| Path                                                                      | Lines | Purpose                                                                |
| :------------------------------------------------------------------------ | ----: | :--------------------------------------------------------------------- |
| `tests/helpers/routeClient.ts`                                            |   235 | Core harness: real `NextRequest` → route handler → parsed response     |
| `tests/helpers/routeAgent.ts`                                             |   299 | Supertest-shaped agent over the real route table                       |
| `tests/helpers/dbTestEnv.ts`                                              |   123 | Isolated test DB, safety interlock, reset, fixtures                    |
| `tests/setup.ts`                                                          |     8 | jsdom setup (restored from `_migration_backup/gymmy-admin-pre-merge/`) |
| `tests/http-security.test.ts`                                             |   435 | Coverage group G (new)                                                 |
| `tests/invitations.security.test.ts`                                      |   327 | Coverage group F (new)                                                 |
| `tests/super-admin-web-setup.security.test.ts`                            |   284 | Coverage group D, web path (new)                                       |
| `tests/admin-auth-and-dashboard.test.tsx`                                 |   438 | Frontend suite (restored from backup, imports remapped)                |
| `GYMMY_PHASE_1_STAGE_6_3_TEST_MIGRATION_AND_BUILD_VERIFICATION_REPORT.md` |     — | This report                                                            |

### Modified — application source (3 files)

| Path                        | Change                                                                                                                                                                  | Covered by                                      |
| :-------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------- |
| `src/lib/http/rateLimit.ts` | Removed the process-local fallback; added `RateLimitExceededError` and `RateLimitUnavailableError`; added `buildRateLimitHeaders`; documented the fail-closed rationale | 2 new tests in `lifecycle.test.ts`              |
| `src/lib/http/handler.ts`   | `import type` fix; use `buildRateLimitHeaders`; attach `RateLimit-*` and `Retry-After` to `429` responses                                                               | `auth.security.test.ts`                         |
| `src/lib/config/env.ts`     | Three `/*turbopackIgnore: true*/` hints plus an explanatory comment; **no runtime behaviour change**                                                                    | `env.test.ts` (13 tests, unchanged and passing) |

Twelve further `src/` files were touched by `npm run format` (whitespace only, no semantic change).

### Modified — tests, config and documentation

`vitest.config.ts`; `tests/helpers/testEnv.ts`; the 13 migrated test files listed in §4;
`README.md`; `docs/{BACKEND_ARCHITECTURE,AUTHENTICATION_ARCHITECTURE,API_DOCUMENTATION,DATABASE_ARCHITECTURE,ENVIRONMENT_CONFIGURATION,SECURITY_BASELINE}.md`;
`docs/openapi.yaml`; `scripts/README.md`; `.env.example`.

### Removed

| Path                               | Reason                                                                                                                                           |
| :--------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/cors-and-app.test.ts`       | Tested the Express `createApp()` factory, which no longer exists. Every behaviour it covered was reimplemented in `tests/http-security.test.ts`. |
| `tests/routing-and-errors.test.ts` | Same; superseded by `tests/http-security.test.ts`.                                                                                               |

Nothing else was deleted. **`_migration_backup/` is intact** (both `gymmy-admin-pre-merge` and
`gymmy-backend-express-pre-merge`), and the separate `C:\Users\pc\Desktop\gymmy-admin` folder is
present and untouched.

---

## 14. Remaining Risks and Architectural Limitations

|   # | Item                                                          | Severity       | Detail                                                                                                                                                                                                                    |
| --: | :------------------------------------------------------------ | :------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
|   1 | Authenticated flows not smoke-tested in local production mode | Low            | `COOKIE_SECURE=true` is mandatory under `NODE_ENV=production`, so cookies cannot be set over `http://localhost`. Covered by the 156-test suite instead. A deployed HTTPS environment would close this gap.                |
|   2 | Production-mode smoke test ran on port 3100, not 3000         | Informational  | Port 3000 was held by a pre-existing `next dev` server that I did not start and therefore did not stop. The port is a CLI flag only. Port 4000 was confirmed unused.                                                      |
|   3 | Rate limiting keys on client IP only                          | Medium         | Users behind a shared NAT share a bucket; an attacker with a wide address pool is slowed, not stopped. Account-scoped limiting is not implemented.                                                                        |
|   4 | Fixed-window burst                                            | Low            | Up to `2 × AUTH_RATE_LIMIT_MAX` requests are possible across a window boundary. A sliding window would remove this at the cost of more writes.                                                                            |
|   5 | `/api/v1/health` reports `degraded` on cold start             | Low            | By design (`requireDb: false`). A platform probe that fires once per cold start will see a false negative. Documented.                                                                                                    |
|   6 | Fail-closed limiter couples auth availability to MongoDB      | Accepted       | If MongoDB is unreachable, login and registration return `503`. This is intentional and is in any case moot: those endpoints need MongoDB to function at all.                                                             |
|   7 | `registeredModels` omits `AdminInvitation` and `RateLimit`    | Low            | Both models work (they self-register on import), but they are absent from the central registry used by `ensureCoreIndexes`, so their indexes are not created by that path. Worth tidying; no functional failure observed. |
|   8 | Stale `PORT=4000` in the local `.env`                         | Cosmetic       | Ignored at runtime (the Next.js CLI sets the port). `.env.example` was corrected to `3000`; the user's `.env` was deliberately left untouched.                                                                            |
|   9 | Vitest requires PowerShell on this machine                    | Tooling        | Running from a Git-Bash-style `/c/...` path breaks vitest on Windows. Document for CI: use a capitalised absolute Windows path.                                                                                           |
|  10 | Email delivery unverified                                     | Out of scope   | `RESEND_API_KEY` is unset; invitation emails are not actually sent locally. Invitation _logic_ is fully tested.                                                                                                           |
|  11 | Vercel deployment not performed                               | By instruction | Build and local production mode are verified; the deployed environment is not. Deployment was not authorised.                                                                                                             |

---

## 15. Exact Commands Executed and Exit Codes

All commands run from PowerShell at `C:\Users\pc\Desktop\gymmy-backend`, in this order, on the
final code state.

|   # | Command                                   | Exit code | Result                                                        |
| --: | :---------------------------------------- | --------: | :------------------------------------------------------------ |
|   1 | `npm run typecheck`                       |     **0** | **PASS** — 0 errors                                           |
|   2 | `npm test`                                |     **0** | **PASS** — 17 files, 156 tests, 0 failed, 0 skipped (76.95 s) |
|   3 | `npm run lint`                            |     **0** | **PASS** — 0 errors, 0 warnings                               |
|   4 | `npm run format:check`                    |     **0** | **PASS** — "All matched files use Prettier code style!"       |
|   5 | `npm run build`                           |     **0** | **PASS** — compiled in 1.65 s, no warnings                    |
|   6 | `npx next start -p 3100` + 16 HTTP checks |     **0** | **PASS** — 16/16 (§10.2)                                      |

### Test counts

| Scope          |   Total |  Passed | Failed | Skipped |
| :------------- | ------: | ------: | -----: | ------: |
| Test **files** |      17 |      17 |      0 |       — |
| **Tests**      | **156** | **156** |  **0** |   **0** |

### Per-file breakdown

| File                                                |   Total |  Passed | Failed | Skipped |
| :-------------------------------------------------- | ------: | ------: | -----: | ------: |
| `tests/admin-auth-and-dashboard.test.tsx`           |      10 |      10 |      0 |       0 |
| `tests/admin.security.test.ts`                      |       4 |       4 |      0 |       0 |
| `tests/auth.security.test.ts`                       |      15 |      15 |      0 |       0 |
| `tests/bootstrap-crash-recovery.security.test.ts`   |       4 |       4 |      0 |       0 |
| `tests/bootstrap-super-admin.security.test.ts`      |       6 |       6 |      0 |       0 |
| `tests/database.integration.test.ts`                |      10 |      10 |      0 |       0 |
| `tests/env.test.ts`                                 |      13 |      13 |      0 |       0 |
| `tests/health.test.ts`                              |       4 |       4 |      0 |       0 |
| `tests/http-security.test.ts`                       |      28 |      28 |      0 |       0 |
| `tests/invitations.security.test.ts`                |      10 |      10 |      0 |       0 |
| `tests/lifecycle.test.ts`                           |       8 |       8 |      0 |       0 |
| `tests/models.unit.test.ts`                         |      14 |      14 |      0 |       0 |
| `tests/refresh-orphan-consistency.security.test.ts` |       4 |       4 |      0 |       0 |
| `tests/refresh-recovery.security.test.ts`           |      10 |      10 |      0 |       0 |
| `tests/refresh-rotation.security.test.ts`           |       6 |       6 |      0 |       0 |
| `tests/super-admin-web-setup.security.test.ts`      |       8 |       8 |      0 |       0 |
| `tests/user-profile-and-password.security.test.ts`  |       2 |       2 |      0 |       0 |
| **TOTAL (17 files)**                                | **156** | **156** |  **0** |   **0** |

### Supporting commands also executed

| Command                                       | Purpose                                                                                        |
| :-------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| `npm run format`                              | Applied Prettier before `format:check`                                                         |
| `npx vitest run --project frontend`           | Isolated frontend verification (1 file, 10 tests)                                              |
| `npx vitest run --reporter=json`              | Produced the per-file counts above                                                             |
| `npx tsc --noEmit -p tsconfig.simvercel.json` | Control experiment (§2.1); the temporary config and its `.tsbuildinfo` were deleted afterwards |

---

## 16. Confirmation: No Production Database Was Modified

- **No production database was contacted.** No production `MONGODB_URI` exists in this workspace.
- **Every automated test ran against `mongodb-memory-server`** in a database named `gymmy_test`.
  The suite physically cannot run against `gymmy_dev`: `assertConnectedToTestDatabase()` throws on
  the deny-list and on any database name not containing `test` (§6).
- **The Atlas `gymmy_dev` database was read but never written.** The only contact was the
  production-mode smoke test, which issued:
  - `GET` requests only to `/api/v1/health`, `/api/v1/auth/setup-status`, `/api/v1/auth/me`,
    `/api/v1/admin/users` and the admin pages — all read paths, and the last two returned `401`
    before touching data;
  - two `POST` requests that were **rejected by the security pipeline before reaching any database
    write**: the login attempt was refused at the CORS/Origin stage (`403 CORS_ORIGIN_DENIED`,
    pipeline stage 2) and the `initial-setup` attempt at the CSRF stage (`403 CSRF_TOKEN_INVALID`,
    pipeline stage 4). Both stages precede the rate limiter (stage 7) and the handler (stage 10),
    so not even a `rate_limits` document was created.
- **No user data in `gymmy_dev` was created, altered or deleted.**
- No secret, password, JWT, refresh token or connection string appears in this report, in any
  updated documentation file, or in any log output quoted here.

---

## 17. Confirmation: No Git Operation and No Deployment

- **No Git repository exists** in `C:\Users\pc\Desktop\gymmy-backend` — there is no `.git`
  directory, verified at the end of this stage.
- `git init` was **not** run. No commit, push, merge, tag, branch or remote operation was
  performed.
- **No deployment was performed.** `vercel`, `vercel deploy` and `vercel --prod` were never
  invoked. No `vercel.json` was created. Deployment readiness was assessed statically (§9.3) and by
  running the production build locally (§10).
- **No production environment variable was modified.** The one environment override used
  (`COOKIE_SECURE=true`) was set for a single local `next start` process and wrote to no file.
- `_migration_backup/` was **not** deleted. The separate `C:\Users\pc\Desktop\gymmy-admin` folder
  was **not** deleted.

---

## Stage 6.3 Completion Assessment

| Criterion                                                     | Status                                                      |
| :------------------------------------------------------------ | :---------------------------------------------------------- |
| Full test suite executes                                      | **PASS** — 17 files, 156 tests                              |
| Critical authentication and refresh-token security tests pass | **PASS** — 35 tests across groups B and C                   |
| Super Admin bootstrap tests pass                              | **PASS** — 18 tests                                         |
| RBAC tests pass                                               | **PASS** — 6 tests, plus the role matrix in groups F and G  |
| Database isolation proven                                     | **PASS** — §6                                               |
| `npm run typecheck` exits 0                                   | **PASS**                                                    |
| `npm test` exits 0                                            | **PASS**                                                    |
| `npm run lint` exits 0                                        | **PASS**                                                    |
| `npm run format:check` exits 0                                | **PASS**                                                    |
| `npm run build` exits 0                                       | **PASS**                                                    |
| Production-mode smoke tests pass                              | **PASS** — 16/16, with the two deviations declared in §10.1 |

### **Stage 6.3: COMPLETE**

Every completion criterion is met. Two execution details deviate from the literal instruction and
are declared rather than hidden: the production server ran on port 3100 because port 3000 was held
by a pre-existing process I was not authorised to stop, and `COOKIE_SECURE=true` was supplied for
that process because the production environment schema correctly refuses `false` — which in turn
limited local production-mode testing to unauthenticated routes.
