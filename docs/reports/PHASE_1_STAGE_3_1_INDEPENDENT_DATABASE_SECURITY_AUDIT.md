# GYMMY — PHASE 1 / STAGE 3.1

# Independent MongoDB Architecture, Data Integrity & Security Audit

**Audit Date:** 2026-12-29  
**Project:** `gymmy-backend` (`C:\Users\pc\Desktop\gymmy-backend`)  
**Audit Mode:** Strictly Read-Only (no source files, schemas, indexes, dependencies, `.env`, database contents, or Git history were modified)  
**Overall Classification:** **FAIL — Requires correction before authentication implementation**

> **Classification Rationale:** Application code, TypeScript strictness, index design, and isolated test execution (`37/37` tests passing) are solid, **but** `npm audit` reports unresolved **Critical** and **High** advisories in production dependencies (`mongodb` driver via `mongoose@8.24.15`, and `zod@3.25.76`), including an Atlas-relevant `mongodb+srv://` SRV validation advisory (`GHSA-qmhq-mh7j-xr7c`) and multi-user reply-exposure advisory (`GHSA-77w5-j825-v4qm`). In addition, `AuditLogModel` lacks a `pre('save')` guard for existing documents, allowing `doc.save()` to bypass query-level immutability hooks. Under the audit rule prohibiting a passing classification while Critical or High risks remain unresolved, this audit is classified **FAIL** until remediated or explicitly risk-accepted via approved major upgrades.

---

## 1. Executive Summary

- **Code & Test Baseline:** All static checks (`typecheck`, `lint`, `format:check`, `build`) and all **37** tests across **6** test files pass against an isolated in-memory `gymmy_test` database.
- **Strengths Verified in Source:**
  - `UserModel` enforces strict schema mode, email normalization (`trim().toLowerCase()`), unique email index, `select: false` + `toJSON`/`toObject` redaction of `passwordHash`, and validated enums/integer bounds.
  - `SessionModel` never stores raw refresh tokens, excludes `refreshTokenHash` via `select: false` + transform redaction, links to `User`, tracks `familyId` + `replacedBySessionId`, and defines a `0`-second TTL index on `expiresAt` with documented async caveat.
  - `DatabaseManager` deduplicates concurrent `connect()` calls, clears failed connection promises, redacts `mongodb://` / `mongodb+srv://` credentials in logs, bounds `disconnect()` to 5 seconds, and fails startup before `app.listen()` if a configured database fails initial connection.
- **Key Blockers / Gaps Identified:**
  - **Critical / High Production Dependency Advisories (`npm audit`):** `mongodb` (`< 7.8.0` via `mongoose@8.24.15`) and `zod` (`< 4.6.6`) have Critical and High advisories requiring major-version upgrades (`mongoose@9.13.7`, `zod@4.6.7`).
  - **Medium Audit-Log Mutation Bypass (`audit-log.model.ts`):** Existing-document `.save()`, `bulkWrite()`, `bulkSave()`, and direct collection access are not blocked by the current Mongoose hooks.
  - **Medium Prototype-Key & Metadata Gaps (`audit-log.model.ts`):** `__proto__`, `constructor`, and `prototype` are absent from `FORBIDDEN_AUDIT_METADATA_KEYS`, and `sanitizeAuditMetadata()` writes onto `{}` (`Object.prototype`).
  - **Medium Health Ping Timeout (`database.ts`):** `db.admin().ping()` in `getHealth()` has no short bounded timeout.

---

## 2. Audit Scope

Reviewed the Stage 3 MongoDB connection lifecycle, environment validation, central model registry, `User`, `Session`, and `AuditLog` Mongoose schemas, index strategy, health service integration, server startup/shutdown lifecycle, isolated test harness, unit/integration test suites, and dependency security/freshness (`npm audit`, `npm outdated`).

---

## 3. Files Inspected

| File                                         | Purpose Reviewed                                                                          |
| :------------------------------------------- | :---------------------------------------------------------------------------------------- |
| `src/config/database.ts`                     | Connection lifecycle, pooling, timeouts, events, redaction, `getHealth()`, `disconnect()` |
| `src/config/env.ts`                          | Zod validation of `MONGODB_URI`, pool sizes, and timeouts                                 |
| `src/config/models.ts`                       | Central model registration & `ensureCoreIndexes()`                                        |
| `src/modules/users/user.model.ts`            | User schema, normalization, serialization transforms, indexes                             |
| `src/modules/sessions/session.model.ts`      | Session schema, token-hash protection, TTL & family indexes                               |
| `src/modules/audit-logs/audit-log.model.ts`  | Audit schema, metadata validation/sanitization, immutability hooks, indexes               |
| `src/modules/health/health.service.ts`       | Health HTTP status & degraded state mapping                                               |
| `src/server.ts`                              | Startup ordering, signal registration, graceful shutdown                                  |
| `tests/helpers/mongoTestEnv.ts`              | Isolated `mongodb-memory-server` & `TEST_MONGODB_URI` safety checks                       |
| `tests/models.unit.test.ts`                  | Schema validation, serialization, and index unit tests                                    |
| `tests/database.integration.test.ts`         | Isolated MongoDB integration tests                                                        |
| `tests/health.test.ts` & `tests/env.test.ts` | Health state mapping and env validation tests                                             |
| `package.json` & `package-lock.json`         | Installed production and dev dependency versions                                          |

---

## 4. User Model Security Findings (`src/modules/users/user.model.ts`)

### Verified Controls

- **Email Normalization (`lines 33–35, 63, 149–153`):** `email` applies `trim: true`, `lowercase: true`, `set: normalizeEmail`, and a `pre('validate')` hook calling `normalizeEmail()`. Verified against case/whitespace duplicates in `tests/database.integration.test.ts:107-123`.
- **Unique Email Index (`line 61`):** `{ unique: true }` creates a unique index on normalized `email`.
- **Password Hash Protection (`lines 37–44, 71–75, 144–145`):** `passwordHash` has `select: false` and is explicitly deleted in both `toJSON` and `toObject` transforms.
- **Strict Unknown-Field Rejection (`line 143`):** `strict: 'throw'` prevents unmodeled attributes from being persisted.
- **Role & Account Status Boundaries (`lines 3, 6, 77–95`):** `role` is restricted to `['member', 'admin', 'super_admin']` with default `'member'`; `accountStatus` is restricted to `['active', 'suspended', 'pending_verification']` with default `'pending_verification'` (cleanly decoupled from subscription status).
- **Profile Enums & Bounds (`lines 9–15, 96–139`):** `fitnessLevel` (`Beginner | Intermediate | Advanced`, default `Beginner`), `preferredEnvironment` (`Gym | Home | Hybrid`, default `Hybrid`), `weeklyGoalSessions` (integer `1..7`, default `3`), `passwordChangedAt` (`Date | null`, default `null`), `tokenVersion` (integer `>= 0`, default `0`).

### Model-Level Bypasses Future Services Must Prevent

1. **`.lean()` + `.select('+passwordHash')` Bypass (`LOW` — `USER-01`):** `.lean()` returns plain JavaScript objects and bypasses `toJSON` / `toObject` transforms (`lines 144–145`). Without `.select('+passwordHash')`, `select: false` still omits it, **but** login/password-change services that explicitly call `.select('+passwordHash').lean()` must never return that object to callers or serializers.
2. **Query-Update Hook & Validator Bypass (`LOW` — `USER-02`):** `findOneAndUpdate()`, `updateOne()`, and `updateMany()` skip `pre('validate')` (`line 149`) and skip schema validators (`enum`, `min`, `max`, `validate`) unless `{ runValidators: true }` is passed. Future Stage 6/7 services must validate inputs with Zod and either pass `{ runValidators: true }` or load-and-`.save()`.
3. **Mass Assignment of Privileged Fields (`INFO`):** Because `UserSchema` permits `role: 'admin' | 'super_admin'` for Stage 5/7 administrative flows, Stage 4 registration and Stage 6 profile services must explicitly whitelist fields (never passing raw `req.body` into `UserModel.create()` or updates).

---

## 5. Session Model Security Findings (`src/modules/sessions/session.model.ts`)

### Verified Controls

- **No Raw Tokens Stored (`lines 42–49`):** `refreshTokenHash` requires `32..256` characters, has `unique: true`, and `select: false`.
- **Serialization Redaction (`lines 18–24, 86–87`):** `stripSensitiveSessionFields` deletes `refreshTokenHash` and `__v` in `toJSON` and `toObject`.
- **User & Rotation References (`lines 37–41, 65–69`):** `userId` references `'User'` (`ObjectId`), `familyId` groups token chains for reuse detection, and `replacedBySessionId` references `'Session'`.
- **Revocation Retention & TTL (`lines 26–33, 56–64, 96–97`):** Revoked sessions retain `revokedAt` until `expiresAt` passes, allowing reuse detection. `expiresAt` has `{ expireAfterSeconds: 0 }`, with explicit code comments warning that MongoDB TTL deletion (~60s monitor) is asynchronous.

### Risks for Stage 4 Refresh-Token Rotation

1. **Concurrent Rotation Race (`LOW` — `SESS-01`):** Stage 4 must consume refresh tokens atomically via `findOneAndUpdate({ _id, revokedAt: null, expiresAt: { $gt: now } }, { $set: { revokedAt: now, replacedBySessionId } })` rather than read-then-write.
2. **Missing `expiresAt > createdAt` Schema Guard (`LOW` — `SESS-02`):** `expiresAt` (`lines 56–59`) has no validator rejecting past dates on creation; Stage 4 service must compute `expiresAt` server-side from validated `REFRESH_TOKEN_EXPIRES_IN`.
3. **`.lean()` + `.select('+refreshTokenHash')` (`INFO`):** Same `.lean()` transform bypass caveat as `UserModel`.

---

## 6. Audit Log Integrity Findings (`src/modules/audit-logs/audit-log.model.ts`)

### Mutation Path Matrix

| Mutation Path                                                    | Blocked by Current Implementation? | File / Line Evidence & Technical Explanation                                                                                                                                                                                                                                                             |
| :--------------------------------------------------------------- | :--------------------------------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuditLogModel.updateOne(...)`                                   |              **Yes**               | `line 226`: `pre('updateOne', { document: true, query: true }, rejectAuditMutation)`                                                                                                                                                                                                                     |
| `AuditLogModel.updateMany(...)`                                  |              **Yes**               | `line 227`: `pre('updateMany', rejectAuditMutation)`                                                                                                                                                                                                                                                     |
| `AuditLogModel.findOneAndUpdate(...)` / `findByIdAndUpdate(...)` |              **Yes**               | `line 228`: `pre('findOneAndUpdate', rejectAuditMutation)` (`findByIdAndUpdate` delegates to `findOneAndUpdate`)                                                                                                                                                                                         |
| `AuditLogModel.replaceOne(...)`                                  |              **Yes**               | `line 229`: `pre('replaceOne', rejectAuditMutation)`                                                                                                                                                                                                                                                     |
| `AuditLogModel.findOneAndReplace(...)`                           |              **Yes**               | `line 230`: `pre('findOneAndReplace', rejectAuditMutation)`                                                                                                                                                                                                                                              |
| `AuditLogModel.deleteOne(...)` / `doc.deleteOne()`               |              **Yes**               | `line 231`: `pre('deleteOne', { document: true, query: true }, rejectAuditMutation)` (verified in `tests/database.integration.test.ts:154-158`)                                                                                                                                                          |
| `AuditLogModel.deleteMany(...)`                                  |              **Yes**               | `line 232`: `pre('deleteMany', rejectAuditMutation)`                                                                                                                                                                                                                                                     |
| `AuditLogModel.findOneAndDelete(...)` / `findByIdAndDelete(...)` |              **Yes**               | `line 233`: `pre('findOneAndDelete', rejectAuditMutation)` (`findByIdAndDelete` delegates to `findOneAndDelete`)                                                                                                                                                                                         |
| **`existingDoc.save()` after mutation**                          |          **NO (Bypass)**           | **`lines 226–233` (`AUDIT-01`, Medium):** No `pre('save')` hook checks `!this.isNew`. In Mongoose, `.save()` on a fetched document executes `save` middleware and writes via collection driver `updateOne`, bypassing `pre('updateOne')`. Also `createdAt` (`line 214`) is not marked `immutable: true`. |
| **`AuditLogModel.bulkWrite(...)` / `bulkSave(...)`**             |          **NO (Bypass)**           | Mongoose `bulkWrite` / `bulkSave` skip query/document mutation hooks.                                                                                                                                                                                                                                    |
| **Direct `AuditLogModel.collection.*` access**                   |          **NO (Bypass)**           | Native MongoDB driver collection methods (`collection.updateOne`, `collection.deleteMany`, `collection.drop`) bypass Mongoose middleware entirely.                                                                                                                                                       |

> **Important Distinction:** Mongoose schema hooks are application-layer guardrails only. True append-only immutability in production requires **MongoDB Atlas database-user privilege separation** (or a separate write-only/read-only role) that revokes `update` and `remove` privileges on `audit_logs`.

### Metadata Validation & Sanitization Audit (`lines 3–157, 188–196`)

- **Verified Protections:**
  - `validateAuditMetadata` (`lines 103–115`) enforces plain objects (`isPlainObject`), max depth `3` (`MAX_METADATA_DEPTH`), max `20` keys/array items (`MAX_METADATA_KEYS`), max `4096` UTF-8 JSON bytes (`MAX_METADATA_BYTES`), and rejects non-primitive/unsupported types (Functions, Dates, RegExps, Buffers, Symbols, Maps, Sets, class instances).
  - `inspectMetadataNode` (`lines 65–101`) recursively inspects nested objects and arrays of objects up to depth `3`.
  - `FORBIDDEN_AUDIT_METADATA_KEYS` (`lines 3–30`) rejects keys containing `password`, `passwordhash`, `token`, `refreshtoken`, `accesstoken`, `secret`, `cookie`, `authorization`, `apikey`, `privatekey`, `mongodb_uri`, etc.
- **Identified Metadata Gaps (`AUDIT-02`, Medium):**
  1. **Prototype-Related Keys:** `__proto__`, `constructor`, and `prototype` are **not** in `FORBIDDEN_AUDIT_METADATA_KEYS` (`lines 3–30`). When `raw` originates from `JSON.parse('{"__proto__":{"polluted":true}}')`, `"__proto__"` is an own enumerable property that passes `validateAuditMetadata`, and `sanitizeAuditMetadata` (`line 151`) writes `sanitized[key] = ...` onto `{}` (`Object.prototype`) instead of `Object.create(null)`.
  2. **Nested Arrays in `sanitizeAuditMetadata` (`lines 139–147`):** Array handling recurses into `isPlainObject(item)`, **not** nested arrays (`[[{ password: 'x' }]]`).
  3. **Auto-Sanitization vs Rejection:** `sanitizeAuditMetadata` is not hooked into `pre('validate')` — `validateAuditMetadata` strictly rejects sensitive keys at persistence time, so future services must call `sanitizeAuditMetadata` explicitly if logging partial/untrusted context.
  4. **Sensitive Values Under Benign Keys:** Validation checks key names only, not string values (e.g., `{ detail: "Bearer ..." }` or `{ uri: "mongodb+srv://user:pass@..." }`).

---

## 7. Database Connection Findings (`src/config/database.ts`, `src/server.ts`, `src/modules/health/health.service.ts`)

### Verified Controls

- **Pool & Timeouts (`database.ts:130–138` & `env.ts:79–87`):** Explicit validated bounds for `maxPoolSize` (`1..100`, default `10`), `minPoolSize` (`0..50`, default `2`, validated `<= maxPoolSize`), `serverSelectionTimeoutMS` (`5000`), `socketTimeoutMS` (`20000`), and `connectTimeoutMS` (`10000`).
- **Duplicate Connect Prevention (`database.ts:119–163`):** Checks `readyState === connected`, shares `connectionPromise` across concurrent `connect()` calls, and clears `connectionPromise = null` in `finally` (`line 159`) so failed initial connections do **not** leave a stale rejected promise.
- **Credential Redaction (`database.ts:53–56, 87, 146`):** `sanitizeDatabaseErrorMessage()` strips `mongodb://...user:pass@` and `mongodb+srv://...user:pass@` before logging; startup failure throws `AppError(503, 'DATABASE_CONNECTION_FAILED', ...)` without leaking URI.
- **Fail-Closed Startup (`server.ts:11–18`):** `await dbManager.connect()` executes before `app.listen()`, so the server never accepts HTTP traffic if a configured database fails initial bootstrap.
- **Graceful Shutdown (`database.ts:197–220`, `server.ts:24–71`):** `disconnect()` races `mongoose.disconnect()` against a 5s `unref()`ed timeout; `server.ts` deduplicates shutdown, sets a 10s force-exit timeout, closes the HTTP server, and disconnects MongoDB on `SIGINT`, `SIGTERM`, `unhandledRejection`, and `uncaughtException`.

### Connection Findings

1. **Unbounded Health Ping Timeout (`DB-01`, Medium — `database.ts:171–183`):** `await db.admin().ping()` in `getHealth()` has no short bounded timeout (`maxTimeMS` / `Promise.race`). If a connected socket stalls silently, `/api/v1/health` can block up to `MONGODB_SOCKET_TIMEOUT_MS` (`20s`).
2. **Global Singleton Listeners & Signal Ordering (`DB-02`, Medium — `database.ts:67–96, 121–127`; `server.ts:56–61`):**
   - `attachEventListeners()` attaches listeners to the global `mongoose.connection` singleton without detaching on `disconnect()`.
   - `connect()` checks `readyState === connected` (`1`) and `connectionPromise`, but not `readyState === connecting` (`2`) from an external caller.
   - `SIGINT`/`SIGTERM` handlers in `server.ts` (`lines 56–61`) are registered _after_ `await dbManager.connect()` completes, so signals during a slow initial `connect()` trigger immediate Node exit rather than graceful `disconnect()`.

---

## 8. Index Audit

Inspected from `user.model.ts`, `session.model.ts`, and `audit-log.model.ts`:

| Collection   | Index                                           | Unique / TTL                      | Purpose                                                                                                                                                      | Assessment                                                                                   |
| :----------- | :---------------------------------------------- | :-------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| `users`      | `{ email: 1 }`                                  | **Unique**                        | Enforce case-insensitive email uniqueness (after normalization); login, duplicate registration check, password recovery lookup                               | **Optimal** — single definition (`unique: true`), no duplicate `.index()` call               |
| `users`      | `{ role: 1, accountStatus: 1 }`                 | Standard                          | Admin user filtering by role + status; active `super_admin` count checks (`last-super-admin` protection)                                                     | **Optimal** — ESR-appropriate equality fields                                                |
| `users`      | `{ accountStatus: 1 }`                          | Standard                          | Admin filtering by `accountStatus` alone (where `role` is omitted)                                                                                           | **Justified** — `{ role, accountStatus }` does not cover `accountStatus`-only queries        |
| `sessions`   | `{ refreshTokenHash: 1 }`                       | **Unique**                        | Fast unique lookup of incoming hashed refresh token during rotation and logout                                                                               | **Optimal**                                                                                  |
| `sessions`   | `{ userId: 1, revokedAt: 1 }`                   | Standard                          | List active user sessions (`userId` + `revokedAt: null`); bulk-revoke active sessions on password reset/change/deletion; prefix covers `userId`-only queries | **Optimal** — avoids redundant `{ userId: 1 }` index                                         |
| `sessions`   | `{ familyId: 1 }`                               | Standard                          | Family-wide lookup and revocation when refresh-token reuse is detected                                                                                       | **Optimal**                                                                                  |
| `sessions`   | `{ expiresAt: 1 }`                              | **TTL** (`expireAfterSeconds: 0`) | Asynchronous background cleanup of expired sessions                                                                                                          | **Optimal** (with runtime expiry check required)                                             |
| `audit_logs` | `{ actorUserId: 1, createdAt: -1 }`             | Standard                          | Chronological audit queries filtered by actor                                                                                                                | **Optimal** — equality (`actorUserId`) before sort (`createdAt: -1`)                         |
| `audit_logs` | `{ action: 1, createdAt: -1 }`                  | Standard                          | Chronological audit queries filtered by action                                                                                                               | **Optimal**                                                                                  |
| `audit_logs` | `{ targetType: 1, targetId: 1, createdAt: -1 }` | Standard                          | Chronological audit history for a specific entity                                                                                                            | **Optimal**                                                                                  |
| `audit_logs` | `{ createdAt: -1 }`                             | Standard                          | Global reverse-chronological audit log feed                                                                                                                  | **Optimal** — none of the compound indexes above cover an unfiltered sort on `createdAt: -1` |

**Duplicate / Redundant Indexes Found:** None. Zero Mongoose duplicate-index warnings occurred during test runs.

---

## 9. Test Isolation Findings (`tests/helpers/mongoTestEnv.ts`, `tests/database.integration.test.ts`)

- **Verified Isolation:**
  - `startIsolatedTestMongo()` (`mongoTestEnv.ts:24–39`) boots an isolated in-memory `MongoMemoryServer` (`gymmy_test`) by default and **never** falls back to `MONGODB_URI`.
  - `assertSafeTestUri()` (`lines 11–22`) fails closed when `TEST_MONGODB_URI` equals `process.env.MONGODB_URI` or when the database name omits `"test"`.
  - `clearVerifiedTestDatabase()` (`lines 41–50`) refuses to run `dropDatabase()` unless `verifiedTestUri` is set, connected, and `db.databaseName` includes `"test"`.
  - `afterAll` calls `stopIsolatedTestMongo()` (`lines 52–62`) to disconnect and terminate the in-memory server cleanly.
- **Minor Limitations (`TEST-01`, Low):**
  - `uri === process.env.MONGODB_URI` (`line 12`) compares exact strings only (different query parameter ordering on the same host would rely on the `dbName.includes('test')` check).
  - `new URL(...)` (`lines 15–17`) rejects multi-host replica-set `TEST_MONGODB_URI` strings (fails closed safely).

---

## 10. Dependency Vulnerability Findings (`npm audit` & `npm outdated`)

Ran `npm audit --json` and `npm outdated --json` (read-only). Summary of **6** reported vulnerabilities across **395** total packages (`116` prod, `280` dev):

| Package                     | Scope          | Severity                             | Advisory / Details                                                                                                                                                                                                                                               | Current -> Fix Reported by `npm audit`            |
| :-------------------------- | :------------- | :----------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------ |
| `mongodb` (via `mongoose`)  | **Production** | **Critical**, **High**, **Moderate** | `GHSA-qmhq-mh7j-xr7c` (Critical, CWE-180: SRV validation redirect — directly relevant to Atlas `mongodb+srv://`), `GHSA-77w5-j825-v4qm` (High, CWE-226: timeout can expose other users' DB replies), `GHSA-c5cf-gf4q-92vj` (Moderate, CWE-923: OIDC host bypass) | `mongoose@8.24.15` -> `mongoose@9.13.7` _(major)_ |
| `mongoose`                  | **Production** | **Critical** (transitive)            | Propagated from `mongodb` dependency above                                                                                                                                                                                                                       | `8.24.15` -> `9.13.7` _(major)_                   |
| `zod`                       | **Production** | **High**                             | `GHSA-mrhx-c7xc-m3w5` (CVSS 7.5, CWE-770: memory exhaustion on oversized constrained collections; partially mitigated by `BODY_LIMIT=100kb`)                                                                                                                     | `3.25.76` -> `4.6.7` _(major)_                    |
| `tinypool` (via `vitest`)   | **Dev-only**   | **Critical**                         | `GHSA-5gmw-xhrv-c9v3` & `GHSA-85c8-ppgw-ccpr` (prototype pollution to RCE in worker/run options)                                                                                                                                                                 | `vitest@3.2.7` -> `vitest@5.1.2` _(major)_        |
| `@vitest/mocker` / `vitest` | **Dev-only**   | **Moderate**                         | `GHSA-82fw-gwwq-j7x9` (path traversal in redirect mock) & `GHSA-qxg6-89mg-rqv8` (manual mock registration)                                                                                                                                                       | `vitest@3.2.7` -> `vitest@5.1.2` _(major)_        |

_(Note: All `npm outdated` entries are major-version updates: `express` `4.22.3 -> 5.3.0`, `mongoose` `8.24.15 -> 9.13.7`, `zod` `3.25.76 -> 4.6.7`, `helmet` `8.3.1 -> 9.0.0`, `pino` `9.14.0 -> 10.4.0`, `pino-http` `10.5.0 -> 11.0.0`, `dotenv` `16.6.1 -> 18.0.10`, `typescript` `5.9.3 -> 7.1.2`, `eslint` `9.39.5 -> 10.17.0`, `vitest` `3.2.7 -> 5.1.2`, `@types/node` `22.20.8 -> 26.6.12`, `@types/express` `4.17.25 -> 5.0.6`, `@types/supertest` `6.0.3 -> 7.2.1`.)_

---

## 11. Validation Results

All non-destructive checks executed cleanly with exit code `0`:

| Command                |  Result  | Exact Output Summary                                                                                                                                       |
| :--------------------- | :------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`    | **PASS** | `tsc --noEmit` — 0 errors                                                                                                                                  |
| `npm run lint`         | **PASS** | `eslint .` — 0 errors, 0 warnings                                                                                                                          |
| `npm run format:check` | **PASS** | `All matched files use Prettier code style!`                                                                                                               |
| `npm test`             | **PASS** | `6` test files passed, `37` tests passed (`env`: 9, `models.unit`: 11, `cors-and-app`: 4, `health`: 4, `routing-and-errors`: 4, `database.integration`: 5) |
| `npm run build`        | **PASS** | `tsc -p tsconfig.build.json` — compiled cleanly                                                                                                            |

---

## 12. Findings Register (Classified)

| ID           |         Severity          | Area                    | File & Line(s)                                                                  | Impact & Recommended Correction                                                                                                                                                                                                                                                                                                                                 |
| :----------- | :-----------------------: | :---------------------- | :------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DEP-01**   |       **Critical**        | Production Dependency   | `package.json:28`, `package-lock.json` (`mongoose@8.24.15` / `mongodb < 7.8.0`) | `GHSA-qmhq-mh7j-xr7c` (SRV traffic redirect on `mongodb+srv://`), `GHSA-77w5-j825-v4qm` (timeout cross-user reply exposure), `GHSA-c5cf-gf4q-92vj`. **Fix:** Request approval to upgrade `mongoose` to `9.13.7+` (with `mongodb >= 7.9.0`) and test compatibility.                                                                                              |
| **DEP-02**   |         **High**          | Production Dependency   | `package.json:31`, `package-lock.json` (`zod@3.25.76`)                          | `GHSA-mrhx-c7xc-m3w5` (memory exhaustion on oversized collections). **Fix:** Upgrade `zod` to `4.6.7+` (or enforce strict `.max()` array/string bounds on all schemas alongside `BODY_LIMIT`).                                                                                                                                                                  |
| **DEP-03**   | **Critical** _(Dev-only)_ | Dev Dependency          | `package.json:45`, `package-lock.json` (`vitest@3.2.7` / `tinypool`)            | `tinypool` prototype pollution RCE + `@vitest/mocker` traversal in test runner only (not deployed). **Fix:** Upgrade `vitest` to `5.1.2+` during dependency maintenance.                                                                                                                                                                                        |
| **AUDIT-01** |        **Medium**         | Audit Log Integrity     | `src/modules/audit-logs/audit-log.model.ts:214,226–233`                         | Existing-doc `.save()` bypasses `pre('updateOne')`; `createdAt` lacks `immutable: true`; `bulkWrite`/`bulkSave`/`.collection` bypass Mongoose hooks. **Fix:** Add `pre('save')` rejecting `!this.isNew`, mark `createdAt` `immutable: true` (via explicit schema path), and enforce MongoDB Atlas DB-user `insert`+`find` only on `audit_logs`.                 |
| **AUDIT-02** |        **Medium**         | Audit Metadata Security | `src/modules/audit-logs/audit-log.model.ts:3–30,125–157`                        | Missing `__proto__`/`constructor`/`prototype` in forbidden keys; `sanitizeAuditMetadata` uses `{}` instead of `Object.create(null)` and skips nested arrays; key-only check misses sensitive values. **Fix:** Block prototype keys, use `Object.create(null)` + nested-array recursion in `sanitizeAuditMetadata`, and redact credential URI / Bearer patterns. |
| **DB-01**    |        **Medium**         | Health Probe Timeout    | `src/config/database.ts:171–183`                                                | `db.admin().ping()` lacks a short bounded timeout, risking up to 20s health-check stalls on silent socket hangs. **Fix:** Race `ping()` against a 2000ms timeout (`{ maxTimeMS: 2000 }` + `Promise.race`).                                                                                                                                                      |
| **DB-02**    |        **Medium**         | Connection Lifecycle    | `src/config/database.ts:67–96,121–127`; `src/server.ts:56–61`                   | Global `mongoose.connection` listeners are not cleaned up on `disconnect()`; `connect()` doesn't handle external `readyState === connecting`; signal handlers attach after `connect()`. **Fix:** Register signal handlers before `connect()`, check `readyState === connecting`, and manage listener lifecycle cleanly.                                         |
| **USER-01**  |          **Low**          | Query/Update Hygiene    | `src/modules/users/user.model.ts:144–153`                                       | `.lean()` with `.select('+passwordHash')` bypasses `toJSON`; `findOneAndUpdate` skips `pre('validate')` and needs `{ runValidators: true }`. **Fix:** Enforce service-layer rules in Stages 4–7.                                                                                                                                                                |
| **SESS-01**  |          **Low**          | Rotation Invariants     | `src/modules/sessions/session.model.ts:56–59`                                   | No schema validation requiring `expiresAt > createdAt`; concurrent rotation needs atomic `findOneAndUpdate`. **Fix:** Enforce in Stage 4 session service.                                                                                                                                                                                                       |
| **TEST-01**  |          **Low**          | Test URI Guard          | `tests/helpers/mongoTestEnv.ts:11–22`                                           | Exact string equality check on `MONGODB_URI` and `new URL` failure on multi-host seedlists. **Fix:** Compare normalized host+dbName while keeping fail-closed default.                                                                                                                                                                                          |

---

## 13. Recommended Remediation Order

1. **Resolve Production Dependency Advisories (`DEP-01`, `DEP-02`):** Obtain explicit approval to upgrade `mongoose` (`8.x -> 9.13.7+` for `mongodb >= 7.9.0`) and `zod` (`3.x -> 4.6.7+`), plus dev-only `vitest` (`3.x -> 5.1.2+`), then re-run `npm test` and `npm audit`.
2. **Harden `AuditLogModel` (`AUDIT-01`, `AUDIT-02`):** Add `pre('save')` `!this.isNew` rejection, `immutable: true` on `createdAt`, prototype-key blocking (`__proto__`, `constructor`, `prototype`), `Object.create(null)` in `sanitizeAuditMetadata`, and nested-array recursion.
3. **Harden Health Ping & Shutdown Signal Order (`DB-01`, `DB-02`):** Add a 2000ms bounded timeout on `db.admin().ping()` and register `SIGINT`/`SIGTERM` handlers prior to `await dbManager.connect()` in `src/server.ts`.
4. **Enforce Service-Layer Controls in Stages 4–7 (`USER-01`, `SESS-01`):** Use atomic `findOneAndUpdate` for refresh rotation, `{ runValidators: true }` on updates, never expose `.lean()` projections containing hashes, and configure least-privilege Atlas DB roles on `audit_logs`.

---

## 14. Readiness Assessment for Stage 4 Authentication

**Current Classification: `FAIL` (Blocked pending Remediation Steps 1–3 above).**

The Stage 3 schema design, indexing, error redaction, and isolated test harness provide a strong architectural foundation, and all 37 existing tests pass. However, before implementing Stage 4 authentication against MongoDB Atlas, the Critical/High production advisories in `mongodb`/`mongoose` (`GHSA-qmhq-mh7j-xr7c`, `GHSA-77w5-j825-v4qm`) and `zod` (`GHSA-mrhx-c7xc-m3w5`) and the `AuditLogModel` `.save()` immutability gap (`AUDIT-01`) should be addressed.
