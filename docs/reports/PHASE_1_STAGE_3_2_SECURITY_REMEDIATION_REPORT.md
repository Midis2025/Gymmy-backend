# GYMMY — PHASE 1 / STAGE 3.2

# Dependency Security Remediation, Database Hardening & Independent Verification Report

**Date:** 2026-12-29  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Previous Audit Baseline:** Stage 3.1 Independent Audit (`FAIL` due to `DEP-01`, `DEP-02`, `DEP-03`, and Medium `AUDIT-01`, `AUDIT-02`, `DB-01`, `DB-02`)  
**Current Classification:** **PASS** (All Critical, High, and Medium Stage 3.1 findings remediated; `npm audit`: **0 vulnerabilities**; **45/45** tests passing)

---

## 1. Executive Summary

Remediated all Stage 3.1 dependency advisories and database/audit hardening findings without implementing Stage 4 authentication or business logic and without touching unrelated dependencies (`express`, `helmet`, `pino`, `typescript`), production databases, or Git history.

Key outcomes:

- Upgraded `mongoose` (`8.24.15 -> 9.13.7`, resolving `mongodb@7.9.1`), `zod` (`3.25.76 -> 4.6.7`), and dev-only `vitest` (`3.2.7 -> 5.1.2`, resolving `@vitest/mocker@5.1.2` and removing `tinypool`).
- `npm audit` dropped from **6** vulnerabilities (4 Critical, 1 High, 1 Moderate) to **0 vulnerabilities**.
- Hardened `AuditLogModel` (`pre('save')` existing-document rejection, `immutable: true` on `createdAt`, recursive prototype-key blocking, `Object.create(null)` sanitization, nested-array recursion, and sensitive-value detection/redaction).
- Bounded database health pings to `2000ms` (`maxTimeMS` + `Promise.race`), registered process signal handlers before initial `connect()`, handled external `connecting` state, detached listeners on `disconnect()`, and upgraded `mongoTestEnv.ts` to normalize replica-set seedlists and reordered query parameters.

---

## 2. Files Changed

### Source & Config

- `package.json`, `package-lock.json` — upgraded `mongoose@^9.13.7`, `zod@^4.6.7`, and `-D vitest@^5.1.2`
- `src/config/env.ts` — migrated to Zod 4 APIs (`error` param, `'custom'` issue code) and added explicit `.max()` string/array bounds
- `src/config/database.ts` — added 2000ms bounded health ping timeout, `waitForExistingConnection` for external `connecting` state, listener detach on `disconnect()`, and race-safe error cleanup
- `src/server.ts` — extracted `createServerLifecycle()`, registered `SIGINT`/`SIGTERM`/`unhandledRejection`/`uncaughtException` before `connect()`, aborted HTTP startup if shutdown occurs mid-connect, deduplicated repeated shutdowns
- `src/modules/audit-logs/audit-log.model.ts` — added Mongoose 9 `pre('save')` `!this.isNew` guard, `immutable: true` on `createdAt`, prototype-key blocking (`__proto__`, `constructor`, `prototype`), `Object.create(null)` in `sanitizeAuditMetadata()`, recursive nested-array handling, and sensitive value detection/redaction

### Tests & Documentation

- `tests/helpers/mongoTestEnv.ts` — added `parseMongoTarget()` supporting multi-host replica-set URIs and host+dbName equivalence across reordered query params
- `tests/routing-and-errors.test.ts` — updated `z.string().email()` to Zod 4 `z.email()`
- `tests/env.test.ts` — added Zod 4 explicit size/origin-count bound tests
- `tests/models.unit.test.ts` — added prototype-key, sensitive-value, null-prototype, and nested-array tests
- `tests/database.integration.test.ts` — added existing-doc `.save()` rejection, `createdAt` immutability, sanitized nested-array persistence, replica-set/query-reorder URI guard, and health ping timeout/recovery tests
- `tests/lifecycle.test.ts` — added lifecycle tests for `connecting` state, disconnect timeout, failed-connect HTTP prevention, shutdown during connect, and deduplicated signals
- `docs/DATABASE_ARCHITECTURE.md`, `docs/SECURITY_BASELINE.md`, `docs/ENVIRONMENT_CONFIGURATION.md`, `docs/BACKEND_ARCHITECTURE.md` — updated documentation
- `PHASE_1_STAGE_3_2_SECURITY_REMEDIATION_REPORT.md` — this report

Preserved `FRONTEND_INTEGRATION_AUDIT.md` and all Stage 2, Stage 3, and Stage 3.1 reports intact.

---

## 3. MongoDB / Mongoose Dependency Remediation (`DEP-01`)

- **Prior State (`package-lock.json`):** `mongoose@8.24.15` resolved `mongodb@6.20.0`, which carried:
  - `GHSA-qmhq-mh7j-xr7c` (Critical) — MongoDB driver `< 7.8.0` SRV validation redirection (`mongodb+srv://`)
  - `GHSA-77w5-j825-v4qm` (High) — MongoDB driver `< 6.22.0` `timeoutMS` cross-operation reply exposure _(conditional on `timeoutMS`; note that our config used `serverSelectionTimeoutMS`, `socketTimeoutMS`, and `connectTimeoutMS`, not `timeoutMS`)_
  - `GHSA-c5cf-gf4q-92vj` (Moderate) — MongoDB driver `< 7.9.0` OIDC `ALLOWED_HOSTS` issue
- **Migration & Verification:** Upgraded to `mongoose@9.13.7` (requires Node `>= 20.19.0`; runtime is `v22.20.0`), which resolved **`mongodb@7.9.1`** (and `mongodb-memory-server-core` resolved `mongodb@7.10.1`). Reviewed Mongoose 9 breaking changes (`migrating_to_9.html`), notably removal of the `next()` callback in `pre` hooks; verified all `pre` hooks use synchronous throw/async semantics without `next()`. Zero vulnerable `mongodb` copies remain in the dependency tree.

---

## 4. Zod Remediation (`DEP-02`)

- **Prior State:** `zod@3.25.76` carried High advisory `GHSA-mrhx-c7xc-m3w5` (`< 4.6.6`, memory exhaustion on oversized constrained collections).
- **Migration & Verification:** Upgraded to **`zod@4.6.7`**. Migrated `src/config/env.ts` and `tests/routing-and-errors.test.ts` to Zod 4 APIs (`{ error: '...' }`, `code: 'custom'`, `z.email()`), eliminating all deprecation lint errors, and added explicit `.max()` string/array bounds (`MONGODB_URI <= 2048`, `FRONTEND_URL <= 512`, `ALLOWED_ORIGINS <= 4096` / `20` origins, secrets `<= 512`, etc.).

---

## 5. Vitest Remediation (`DEP-03`)

- **Prior State:** Dev-only `vitest@3.2.7` pulled in vulnerable `tinypool@1.1.1` (Critical `GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr`) and `@vitest/mocker@3.2.7` (Moderate `GHSA-82fw-gwwq-j7x9`, `GHSA-qxg6-89mg-rqv8`).
- **Migration & Verification:** Upgraded `-D vitest@^5.1.2` (resolved `vitest@5.1.2` and `@vitest/mocker@5.1.2`; `tinypool` is no longer present in `node_modules`). Verified `vitest.config.ts` and all 7 test suites pass cleanly. Did not upgrade `express`, `helmet`, `pino`, or `typescript`.

---

## 6. Audit-Log Immutability Improvements (`AUDIT-01`)

In `src/modules/audit-logs/audit-log.model.ts`:

- Added `auditLogSchema.pre('save', ...)` rejecting `!this.isNew` while permitting new inserts.
- Marked `createdAt` `immutable: true` alongside `timestamps: { createdAt: true, updatedAt: false }`.
- Retained query/document hooks covering `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`, `deleteOne`, `deleteMany`, and `findOneAndDelete`.
- Verified in `tests/database.integration.test.ts` that `fetchedAudit.save()` throws and leaves both `action` and `createdAt` unmodified in MongoDB.
- Explicitly documented that Mongoose hooks cannot prevent `bulkWrite()`, `bulkSave()`, or direct `.collection.*` calls; production Atlas deployments must assign a dedicated `insert` + `find`-only role on `audit_logs`.

---

## 7. Metadata Security Improvements (`AUDIT-02`)

In `src/modules/audit-logs/audit-log.model.ts`:

- Added `FORBIDDEN_PROTOTYPE_KEYS` (`__proto__`, `constructor`, `prototype`) checked recursively via `Object.getOwnPropertyNames()` across all nesting depths (catching JSON-parsed `__proto__` own properties).
- Updated `sanitizeAuditMetadata()` to construct objects via `Object.create(null)` and `Object.defineProperty(...)`, avoiding `Object.prototype` assignment.
- Added `sanitizeMetadataArray()` so nested arrays (`[[{ ... }]]`) are recursively sanitized, and aligned depth (`MAX_METADATA_DEPTH = 4`) between `sanitizeAuditMetadata()` and `validateAuditMetadata()`.
- Added `SENSITIVE_VALUE_PATTERNS` detecting `Bearer` tokens, `mongodb(+srv)://` credentials, JWTs, Argon2/bcrypt hashes, `re_...` API keys, cookie headers, and `password=...` strings under harmless keys (`validateAuditMetadata()` strictly rejects them; `sanitizeAuditMetadata()` replaces them with `'[REDACTED]'`).

---

## 8. Health Timeout Improvements (`DB-01`)

In `src/config/database.ts`:

- Bounded `db.admin().ping({ maxTimeMS: healthPingTimeoutMs })` (`2000ms` default) with `Promise.race` and `unref()`ed timer cleanup.
- Attached `.catch(() => undefined)` to the background `pingPromise` so late rejections after timeout never cause unhandled promise rejections.
- Verified in `tests/database.integration.test.ts` across successful ping (`connected` / `200`), failed ping (`degraded` / `503`), hanging ping timeout (`degraded` / `503` in `< 1s`), and recovery (`connected` / `200`).

---

## 9. Database Lifecycle Improvements (`DB-02`)

In `src/config/database.ts` & `src/server.ts`:

- Registered `SIGINT`, `SIGTERM`, `unhandledRejection`, and `uncaughtException` handlers **before** `await lifecycle.start()` (`dbManager.connect()`).
- Added `waitForExistingConnection()` when `mongoose.connection.readyState === connecting` outside our own `connectionPromise`.
- Removed attached `mongoose.connection` listeners in `disconnect()` via `detachEventListeners()`.
- Deduplicated repeated shutdown calls by returning the single in-flight `shutdownPromise`, and aborted `app.listen()` if shutdown started while connecting.
- Verified in `tests/lifecycle.test.ts`.

---

## 10. Test Isolation Improvements

In `tests/helpers/mongoTestEnv.ts`:

- Replaced `new URL()` host parsing with `parseMongoTarget()`, supporting both `mongodb+srv://` and comma-separated replica-set `mongodb://host1,host2/db_test` URIs.
- Normalized host sets (sorted lowercase) and database names so equivalent URIs with reordered query parameters or different credentials targeting the same host + DB as `MONGODB_URI` are rejected.
- Retained `MongoMemoryServer` (`gymmy_test`) default and fail-closed `dbName.includes('test')` enforcement.

---

## 11. Exact Dependency Versions (Lockfile Verified)

| Package                    | Scope                  | Resolved Version                 |
| :------------------------- | :--------------------- | :------------------------------- |
| `mongoose`                 | Production             | `9.13.7`                         |
| `mongodb` (via `mongoose`) | Production             | `7.9.1`                          |
| `zod`                      | Production             | `4.6.7`                          |
| `express`                  | Production (unchanged) | `4.22.3`                         |
| `helmet`                   | Production (unchanged) | `8.3.1`                          |
| `pino`                     | Production (unchanged) | `9.14.0`                         |
| `typescript`               | Dev (unchanged)        | `5.9.3`                          |
| `vitest`                   | Dev                    | `5.1.2`                          |
| `@vitest/mocker`           | Dev                    | `5.1.2`                          |
| `tinypool`                 | Dev                    | _(removed — not installed)_      |
| `mongodb-memory-server`    | Dev                    | `12.1.0` (uses `mongodb@7.10.1`) |

---

## 12. `npm audit` Results

Executed `npm audit`:

```text
found 0 vulnerabilities
```

- **Production dependency advisories:** **0**
- **Development-only dependency advisories:** **0**

---

## 13. Typecheck, Lint, Formatting, Test & Build Results

Executed post-final-edit:

- `npm run typecheck` (`tsc --noEmit`): **Passed** (`0` errors)
- `npm run lint` (`eslint .`): **Passed** (`0` errors, `0` warnings)
- `npm run format:check` (`prettier --check .`): **Passed**
- `npm test` (`vitest run` v5.1.2): **Passed — 7 files, 45 tests passed, 0 failed, 0 skipped**:
  - `tests/env.test.ts`: 10 passed
  - `tests/models.unit.test.ts`: 13 passed
  - `tests/lifecycle.test.ts`: 4 passed
  - `tests/cors-and-app.test.ts`: 4 passed
  - `tests/health.test.ts`: 4 passed
  - `tests/routing-and-errors.test.ts`: 4 passed
  - `tests/database.integration.test.ts`: 6 passed
- `npm run build` (`tsc -p tsconfig.build.json`): **Passed**

---

## 14. Remaining Vulnerabilities

**None** (`npm audit` reported `0` vulnerabilities across production and development trees).

---

## 15. Remaining Security Limitations

- **Low (`INFRA-01`):** Mongoose ODM hooks cannot prevent `bulkWrite()`, `bulkSave()`, or direct `.collection.*` operations; a least-privilege MongoDB Atlas database role (`insert` + `find` only on `audit_logs`) is still required when provisioning Atlas.
- **Low (`INFRA-02`):** Live MongoDB Atlas SRV (`mongodb+srv://`) connectivity remains untested until Atlas credentials are supplied in a dedicated dev/staging environment.
- **Low (`SVC-01`):** Service-layer invariants (`USER-01` `.lean()` projection hygiene, `{ runValidators: true }` on updates, atomic `findOneAndUpdate` for session rotation) must be enforced during Stage 4–7 implementation.

---

## 16. Production Database Confirmation

Confirmed: **No production MongoDB cluster or database was accessed, queried, or modified.** All database tests ran against an isolated in-memory `gymmy_test` instance.

---

## 17. Git & Deployment Confirmation

Confirmed: **No Git commit, push, merge, pull request, or deployment occurred.**

---

## 18. Readiness Assessment for Stage 4

**PASS — Ready for Stage 4 (Authentication System).**  
All Stage 3.1 Critical, High, and Medium findings (`DEP-01`, `DEP-02`, `DEP-03`, `AUDIT-01`, `AUDIT-02`, `DB-01`, `DB-02`, `TEST-01`) are remediated and verified in code, lockfile, and tests (`45/45` passing, `0` `npm audit` vulnerabilities), and no Stage 4 authentication logic has been prematurely introduced.
