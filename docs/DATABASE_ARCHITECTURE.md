# Database Architecture

**Engine:** MongoDB Atlas (via Mongoose `9.13.7` / MongoDB Node.js driver `7.9.1`)  
**Stage:** Phase 1 / Stage 4.1.2 — Core Collections, Rotation Crash Recovery & Reliability  
**Collections:** `users`, `sessions`, `refresh_recoveries`, `audit_logs`

> **Scope Boundary:** Subscription, payment, workout program, workout tracking, and nutrition collections are intentionally excluded from Phase 1 and will be added in later phases without mixing subscription status into `User.accountStatus`.

---

## 1. Architecture & Central Registration

- **Lifecycle Management (`src/config/database.ts`):** `createDatabaseManager(env, logger)` owns Mongoose connection initialization, connection pooling, timeout settings, connection deduplication, event listeners, health probing, and bounded graceful disconnection (`DISCONNECT_TIMEOUT_MS = 5000`).
- **Central Model Registry (`src/lib/config/models.ts`):** Exports `{ UserModel, SessionModel, RefreshRecoveryModel, AuditLogModel, ensureCoreIndexes }` from a single non-circular module. Each model file uses the `mongoose.models.<Name> ?? mongoose.model(...)` guard so Next.js hot reloads and warm serverless instances never trigger `OverwriteModelError` and individual model files remain independently testable.
- **Timestamps & Strictness:** All schemas set `strict: 'throw'` to reject unknown fields rather than silently storing arbitrary attributes, and use Mongoose-managed timestamps (`createdAt`/`updatedAt` for `users` and `sessions`; immutable `createdAt` only for `audit_logs`).

---

## 2. Collection Schemas & Relationships

```text
User (users)
  ├── 1 : N ──► Session (sessions.userId -> users._id)
  │                └── self-ref ──► Session (sessions.replacedBySessionId -> sessions._id)
  └── 0..1 : N ► AuditLog (audit_logs.actorUserId -> users._id, nullable for system events)
```

### 2.1 `users` (`src/models/user.model.ts`)

Stores canonical identity, credentials, role, account status, and frontend-aligned training preferences.

| Field                    | Type             | Constraints / Defaults                                                             | Security / Normalization                                              |
| :----------------------- | :--------------- | :--------------------------------------------------------------------------------- | :-------------------------------------------------------------------- |
| `_id`                    | `ObjectId`       | Auto-generated primary key                                                         | —                                                                     |
| `name`                   | `String`         | Required, trimmed, `2..100` chars                                                  | —                                                                     |
| `email`                  | `String`         | Required, unique, `<= 254` chars, email regex                                      | Trimmed & lowercased in setter + `pre('validate')`                    |
| `emailVerified`          | `Boolean`        | Required, default `false`                                                          | Server-controlled only                                                |
| `passwordHash`           | `String`         | Required, `minlength: 10`, `select: false`                                         | Stripped in `toJSON` / `toObject` transforms; never plaintext         |
| `role`                   | `String`         | Enum `member \| admin \| super_admin`, default `member`                            | Never assignable from public registration                             |
| `accountStatus`          | `String`         | Enum `active \| suspended \| pending_verification`, default `pending_verification` | Separate from future billing/subscription status                      |
| `fitnessLevel`           | `String`         | Enum `Beginner \| Intermediate \| Advanced`, default `Beginner`                    | Aligned with frontend `ProfileForm`                                   |
| `preferredEnvironment`   | `String`         | Enum `Gym \| Home \| Hybrid`, default `Hybrid`                                     | Aligned with frontend `ProfileForm`                                   |
| `weeklyGoalSessions`     | `Number`         | Integer `1..7`, default `3`                                                        | Validated integer bounds                                              |
| `passwordChangedAt`      | `Date \| null`   | Default `null`                                                                     | Used in Stage 4 to invalidate older tokens                            |
| `tokenVersion`           | `Number`         | Integer `>= 0`, default `0`                                                        | Supports global token invalidation                                    |
| `bootstrapState`         | `String \| null` | Enum `pending_audit \| recovering \| completed \| null`, `select: false`           | Internal two-phase crash-recovery marker for standalone CLI bootstrap |
| `createdAt`, `updatedAt` | `Date`           | Managed by Mongoose `timestamps: true`                                             | —                                                                     |

### 2.2 `sessions` (`src/models/session.model.ts`)

Stores hashed refresh-token sessions and token rotation families.

| Field                        | Type               | Constraints / Defaults                                            | Security Notes                                                           |
| :--------------------------- | :----------------- | :---------------------------------------------------------------- | :----------------------------------------------------------------------- |
| `_id`                        | `ObjectId`         | Auto-generated primary key                                        | —                                                                        |
| `userId`                     | `ObjectId`         | Required, `ref: 'User'`                                           | Scopes session ownership                                                 |
| `refreshTokenHash`           | `String`           | Required, unique, `32..256` chars, `select: false`                | Raw refresh tokens are **never** stored; stripped in `toJSON`/`toObject` |
| `familyId`                   | `String`           | Required, `8..128` chars                                          | Groups rotated tokens for reuse detection                                |
| `rotationStatus`             | `String`           | Enum `active \| rotating \| rotated \| revoked`, default `active` | Distinguishes in-flight concurrency from completed rotation & revocation |
| `rotationStartedAt`          | `Date \| null`     | Default `null`                                                    | Timestamp when active rotation lease began                               |
| `rotationLeaseExpiresAt`     | `Date \| null`     | Default `null`                                                    | Bounded crash-recovery lease timestamp; cleared on finalisation/revoke   |
| `rotationIdempotencyKeyHash` | `String \| null`   | Default `null`, `select: false`, `<= 128` chars                   | Bound HMAC hash of client `Idempotency-Key` during rotation; stripped    |
| `expiresAt`                  | `Date`             | Required                                                          | TTL index (`expireAfterSeconds: 0`)                                      |
| `revokedAt`                  | `Date \| null`     | Default `null`                                                    | Remains persisted until `expiresAt` for reuse detection & auditing       |
| `replacedBySessionId`        | `ObjectId \| null` | `ref: 'Session'`, default `null`                                  | Links rotated token chain                                                |
| `ipAddress`                  | `String \| null`   | Trimmed, `<= 64` chars, default `null`                            | Session metadata                                                         |
| `userAgent`                  | `String \| null`   | Trimmed, `<= 512` chars, default `null`                           | Session metadata                                                         |
| `createdAt`, `updatedAt`     | `Date`             | Managed by Mongoose `timestamps: true`                            | —                                                                        |

### 2.3 `refresh_recoveries` (`src/models/refresh-recovery.model.ts`)

Short-lived AES-256-GCM encrypted idempotent recovery cache used across retries and multi-instance concurrency when `Idempotency-Key` is supplied.

| Field                                                      | Type           | Constraints / Defaults                     | Security Notes                                                                               |
| :--------------------------------------------------------- | :------------- | :----------------------------------------- | :------------------------------------------------------------------------------------------- |
| `_id`                                                      | `ObjectId`     | Auto-generated primary key                 | —                                                                                            |
| `userId`, `sourceSessionId`, `targetSessionId`, `familyId` | Refs / Strings | Required                                   | Bound into AES-GCM Additional Authenticated Data (AAD)                                       |
| `idempotencyKeyHash`                                       | `String`       | Required, `select: false`, `32..128` chars | Session/user/family-bound HMAC-SHA256 digest of client `Idempotency-Key`                     |
| `encryptedCiphertext`, `encryptedIv`, `encryptedAuthTag`   | `String`       | Required, `select: false`                  | AES-256-GCM payload; stripped in `toJSON`/`toObject`; encrypted via HKDF-derived 256-bit key |
| `recoveryCount`, `lastRecoveredAt`                         | `Number/Date`  | Default `0` / `null`                       | Telemetry for idempotent recovery hits                                                       |
| `expiresAt`                                                | `Date`         | Required, TTL (`expireAfterSeconds: 0`)    | Short bounded expiry (`REFRESH_RECOVERY_TTL_MS <= 300000`); eagerly purged on consumption    |

### 2.4 `audit_logs` (`src/models/audit-log.model.ts`)

Append-only security and administrative audit ledger.

| Field         | Type               | Constraints / Defaults                                      | Security Notes                                                                |
| :------------ | :----------------- | :---------------------------------------------------------- | :---------------------------------------------------------------------------- |
| `_id`         | `ObjectId`         | Auto-generated primary key                                  | —                                                                             |
| `actorUserId` | `ObjectId \| null` | `ref: 'User'`, default `null`                               | Supports `null` for system/background events                                  |
| `action`      | `String`           | Required, trimmed, `2..100` chars                           | e.g. `USER_STATUS_UPDATED`, `ADMIN_CREATED`                                   |
| `targetType`  | `String`           | Required, trimmed, `2..64` chars                            | e.g. `User`, `Session`                                                        |
| `targetId`    | `String \| null`   | Trimmed, `<= 128` chars, default `null`                     | Stringified target identifier                                                 |
| `metadata`    | `Mixed (Object)`   | Required, default `{}`                                      | Bounded (`<= 20` keys, depth `<= 3`, `<= 4096` bytes); rejects sensitive keys |
| `ipAddress`   | `String \| null`   | Trimmed, `<= 64` chars, default `null`                      | Request context                                                               |
| `userAgent`   | `String \| null`   | Trimmed, `<= 512` chars, default `null`                     | Request context                                                               |
| `createdAt`   | `Date`             | Managed by Mongoose (`updatedAt: false`), `immutable: true` | Immutable timestamp                                                           |

**Immutability & Metadata Protection (Updated in Stage 3.2):**

- Mongoose 9 `pre` hooks (promise/throw-based, no `next()` callback) on `save` (rejecting `!this.isNew`), `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`, `deleteOne`, `deleteMany`, and `findOneAndDelete` prevent application-layer updates and deletions, and `createdAt` is marked `immutable: true`.
- **Important Boundary:** Mongoose middleware cannot block `bulkWrite()`, `bulkSave()`, or direct native `.collection.*` operations. Production deployments must additionally provision a dedicated least-privilege MongoDB Atlas role restricting `audit_logs` to `insert` and `find` privileges.
- **Strict Rejection vs Sanitization:** `validateAuditMetadata()` strictly rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`), sensitive key names, sensitive string values (`Bearer` tokens, `mongodb(+srv)://` credentials, JWTs, Argon2/bcrypt hashes, `re_` keys, cookie headers, password key=value pairs), nested objects/arrays exceeding depth `4` or `20` items or `4096` bytes. `sanitizeAuditMetadata()` provides a null-prototype (`Object.create(null)`) scrubbing helper that strips forbidden keys, recursively sanitizes nested arrays, and redacts sensitive string values with `'[REDACTED]'` before persistence.

---

## 3. Index Strategy

| Collection           | Index Definition                                | Type                          | Query / Purpose Supported                                                                              |
| :------------------- | :---------------------------------------------- | :---------------------------- | :----------------------------------------------------------------------------------------------------- |
| `users`              | `{ email: 1 }`                                  | Unique                        | Duplicate check on registration, login lookup, password recovery lookup                                |
| `users`              | `{ role: 1 }` (`role: 'super_admin'`)           | Partial Unique                | `unique_single_super_admin_role`: enforces database-level one-time `super_admin` uniqueness            |
| `users`              | `{ role: 1, accountStatus: 1 }`                 | Compound                      | Admin user filtering by role & status; active `super_admin` count checks                               |
| `users`              | `{ accountStatus: 1 }`                          | Single                        | Admin user filtering by account status                                                                 |
| `sessions`           | `{ refreshTokenHash: 1 }`                       | Unique                        | Fast token verification and atomic rotation lookup                                                     |
| `sessions`           | `{ userId: 1, revokedAt: 1 }`                   | Compound                      | List active user sessions; revoke all active sessions for a user (prefix also covers `userId` queries) |
| `sessions`           | `{ familyId: 1 }`                               | Single                        | Revoke entire token family upon refresh-token reuse detection                                          |
| `sessions`           | `{ expiresAt: 1 }`                              | TTL (`expireAfterSeconds: 0`) | Automatic background expiration cleanup                                                                |
| `refresh_recoveries` | `{ sourceSessionId: 1, idempotencyKeyHash: 1 }` | Unique                        | Enforces single recovery entry per source session + bound idempotency key                              |
| `refresh_recoveries` | `{ targetSessionId: 1 }`                        | Single                        | Eager deletion once replacement session `S2` is presented for subsequent rotation                      |
| `refresh_recoveries` | `{ familyId: 1 }`                               | Single                        | Eager deletion on logout or replay-triggered family revocation                                         |
| `refresh_recoveries` | `{ userId: 1 }`                                 | Single                        | Eager deletion on `logoutAll` or user-wide invalidation                                                |
| `refresh_recoveries` | `{ expiresAt: 1 }`                              | TTL (`expireAfterSeconds: 0`) | Short-lived automatic cleanup (`<= 300s`)                                                              |
| `audit_logs`         | `{ actorUserId: 1, createdAt: -1 }`             | Compound                      | Chronological queries by actor                                                                         |
| `audit_logs`         | `{ action: 1, createdAt: -1 }`                  | Compound                      | Chronological queries by action type                                                                   |
| `audit_logs`         | `{ targetType: 1, targetId: 1, createdAt: -1 }` | Compound                      | Chronological history for a specific target record                                                     |
| `audit_logs`         | `{ createdAt: -1 }`                             | Single                        | Recent global audit trail                                                                              |

---

## 4. TTL Behavior & Security Caveat

> [!IMPORTANT]
> MongoDB's TTL background monitor runs **asynchronously** (approximately once every 60 seconds) and is not guaranteed to delete expired documents instantaneously. Therefore, TTL on `sessions.expiresAt` is strictly for **storage hygiene**, never an immediate security boundary. Authentication and refresh logic must always validate `session.revokedAt === null` and `session.expiresAt.getTime() > Date.now()` at query/verification time.

---

## 5. Connection Lifecycle & Health Monitoring

- **Pool & Timeouts:** Configurable via `MONGODB_MAX_POOL_SIZE` (default `10`), `MONGODB_MIN_POOL_SIZE` (default `2`), `MONGODB_SERVER_SELECTION_TIMEOUT_MS` (default `5000`), `MONGODB_SOCKET_TIMEOUT_MS` (default `20000`), and `MONGODB_CONNECT_TIMEOUT_MS` (default `10000`).
- **Deduplication & Concurrency:** Concurrent calls to `dbManager.connect()` share a single in-flight connection promise; external `connecting` state waits cleanly for connection settlement; failed attempts clear stale promises.
- **Credential Safety:** `sanitizeDatabaseErrorMessage()` strips `mongodb://` / `mongodb+srv://` credentials before logging. `GET /api/v1/health` never exposes connection strings, hostnames, or raw driver errors.
- **Bounded Health Probe (`GET /api/v1/health`):**
  - `not_configured` (`200 ok`): `MONGODB_URI` omitted.
  - `connected` (`200 ok`): `readyState === 1` and `db.admin().ping({ maxTimeMS: 2000 })` completes within the 2000ms bounded `Promise.race` timeout.
  - `connecting` (`503 degraded`): `readyState === 2`.
  - `disconnected` (`503 degraded`): `readyState === 0` or `3` when configured.
  - `degraded` (`503 degraded`): ping failure, ping timeout, driver error event, or probe exception.
- **Serverless Connection Management:** There is no long-lived server process to shut down. `ensureServerlessDatabaseConnection()` (`src/lib/db/database.ts`) reuses a connection cached on `globalThis.__gymmyMongoCache` and shares a single in-flight connect promise, so a warm instance never reconnects and concurrent invocations never open duplicates. `extractExplicitDatabaseName()` requires the URI to name a database (no silent fallback to `test`), and `assertVerifiedDatabaseConnection()` confirms the connected database matches the configured target before any query runs. A failed connection yields `503 DATABASE_CONNECTION_FAILED` with no credential material in the response or logs. `disconnect()` remains available (detaching listeners, racing `mongoose.disconnect()` against a 5-second `unref()`ed timeout) and is used by the bootstrap CLI and the test harness.

---

## 6. Test Database Isolation

- Automated integration tests use `tests/helpers/mongoTestEnv.ts`, which boots an isolated ephemeral `mongodb-memory-server` (`12.1.0`) instance (`gymmy_test`) in `devDependencies`.
- If `TEST_MONGODB_URI` is explicitly supplied, `parseMongoTarget()` and `assertSafeTestUri()` support replica-set seedlists and compare normalized host sets + database names to block equivalent URIs (even with reordered query parameters or different credentials), while requiring `"test"` in the database name.
- Tests **never** fall back to `MONGODB_URI` and **never** execute `dropDatabase()` against an unverified database.

---

## 7. Future Migration Considerations

- In production (`NODE_ENV === 'production'`), `autoIndex` is disabled (`autoIndex: false`) so index creation does not impact live cluster latency; run an explicit migration / `ensureCoreIndexes()` script during deployment windows.
- Future phases adding `Program`, `WorkoutLog`, `NutritionGuide`, `Subscription`, and `Payment` collections should reference `User._id` rather than expanding the `users` document with unbounded arrays.

---

## Model Registration & Index Initialization

### The registry

`src/lib/config/models.ts` exports `registeredModels`, which lists **all six** core models:
`User`, `Session`, `RefreshRecovery`, `AuditLog`, `AdminInvitation` and `RateLimit`. The registry
is the single source of truth for index initialization — nothing else walks the schemas — so a
model missing from it silently has no index guarantee. A regression test asserts the registry
covers every model `mongoose.models` actually holds, so adding a model under `src/models/` without
registering it fails the suite.

### Two initialization functions, deliberately different

| Function              | Mechanism               | Drops indexes?                     | Used by                                                  |
| :-------------------- | :---------------------- | :--------------------------------- | :------------------------------------------------------- |
| `ensureCoreIndexes()` | `Model.syncIndexes()`   | **Yes** — reconciles to the schema | Bootstrap CLI, test harness, `npm run db:ensure-indexes` |
| `createCoreIndexes()` | `Model.createIndexes()` | No — additive only                 | Serverless cold start                                    |

`syncIndexes()` is reconciling and therefore destructive: it removes indexes the schema no longer
declares. That is correct for a deliberate operation where the schema is authoritative, but it must
never run automatically against live data from an arbitrary instance. The request path uses
`createIndexes()`, which only adds and treats an existing index as a no-op — safe to run
concurrently from many instances.

Both reject with `IndexInitializationError`, naming the failing model, so a partial failure can
never be mistaken for success.

### Why the runtime hook exists

`autoIndex` is `false` when `NODE_ENV === 'production'`, and `ensureCoreIndexes()` is only invoked
by the CLI and the tests. Before Stage 6.3.1 that combination meant a production deployment would
run with **no indexes at all** — including:

- `unique_single_super_admin_role`, the database-level backstop against two Super Admins being
  created by concurrent setup requests;
- the TTL indexes that bound growth of `sessions`, `refresh_recoveries` and `rate_limits`;
- the unique indexes on `users.email`, `sessions.refreshTokenHash` and
  `admin_invitations.tokenHash`.

`ensureServerlessDatabaseConnection()` now calls `createCoreIndexes()` once per process after the
connection is verified, deduplicated through an in-flight promise on `globalThis`.

### Failure policy

An index initialization failure is logged at `error` level and the per-process cache is left unset
so the next request retries. It deliberately does **not** fail the request: an index build that is
slow or transiently unavailable would otherwise take the whole application down, and index creation
is an operational concern rather than a per-request precondition. The failure is never recorded as
success.

Because that path is best-effort, operators who need a hard guarantee should run the deploy step:

```bash
npm run db:ensure-indexes
```

It exits non-zero on any failure, so a pipeline stops.

### TTL asymmetry is intentional

`sessions.expiresAt`, `refresh_recoveries.expiresAt` and `rate_limits.expiresAt` are TTL indexes
(`expireAfterSeconds: 0`). `admin_invitations.expiresAt` is a **plain** index: an expired invitation
must remain visible and auditable rather than silently disappearing. A regression test pins this
distinction so it is not "fixed" by mistake.
