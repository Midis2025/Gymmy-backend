# GYMMY — PHASE 1 / STAGE 3: DATABASE ARCHITECTURE REPORT

**Date:** 2026-12-29  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Stack:** Node.js 22.20.0, Express.js 4, TypeScript 5, Mongoose 8.24.15, Zod, Vitest, Supertest  
**Stage Scope:** MongoDB Database Architecture, Mongoose Models & Database Reliability (no authentication endpoints, password hashing, tokens, Resend, or business logic implemented)

---

## 1. Implementation Summary

Implemented the MongoDB connection lifecycle, three core Mongoose models (`User`, `Session`, `AuditLog`), central model registration, explicit index strategy, health endpoint database integration, and isolated database unit/integration tests.

No production database or live MongoDB Atlas cluster was connected or modified.

---

## 2. Files Created and Modified

### Created

- `src/modules/users/user.model.ts` — `UserModel`, `userSchema`, `normalizeEmail`, role/status/fitness/environment enums
- `src/modules/sessions/session.model.ts` — `SessionModel`, `sessionSchema`, TTL & family/user indexes
- `src/modules/audit-logs/audit-log.model.ts` — `AuditLogModel`, `auditLogSchema`, `validateAuditMetadata`, `sanitizeAuditMetadata`, immutability hooks
- `src/config/models.ts` — central non-circular model registration & `ensureCoreIndexes()`
- `docs/DATABASE_ARCHITECTURE.md` — full database architecture, schemas, relationships, indexes, TTL caveat, and isolation rules
- `tests/helpers/mongoTestEnv.ts` — isolated `mongodb-memory-server` test lifecycle & `assertSafeTestUri` safety guard
- `tests/models.unit.test.ts` — schema validation, enum/boundary enforcement, normalization, serialization, and index tests
- `tests/database.integration.test.ts` — live isolated MongoDB connection lifecycle, duplicate-key, TTL, and immutability tests
- `PHASE_1_STAGE_3_DATABASE_ARCHITECTURE_REPORT.md` — this report

### Modified

- `package.json` / `package-lock.json` — added test-only `mongodb-memory-server` to `devDependencies`
- `.env.example` — added MongoDB pool size and timeout placeholder configuration
- `src/config/env.ts` — added Zod validation for `MONGODB_MAX_POOL_SIZE`, `MONGODB_MIN_POOL_SIZE`, `MONGODB_SERVER_SELECTION_TIMEOUT_MS`, `MONGODB_SOCKET_TIMEOUT_MS`, and `MONGODB_CONNECT_TIMEOUT_MS`
- `src/config/database.ts` — implemented `createDatabaseManager` (Atlas-compatible Mongoose connection, pool/timeout config, deduplicated `connect()`, event listeners, credential redaction, `ping()` health check, bounded `disconnect()`)
- `src/modules/health/health.service.ts` — aligned health mapping (`not_configured` / `connected` -> `200 ok`; `connecting` / `disconnected` / `degraded` -> `503 degraded`)
- `src/server.ts` — wired `await dbManager.connect()` before `app.listen()` and `dbManager.disconnect()` on shutdown
- `eslint.config.mjs` — disabled Mongoose 8 `SchemaTypeOptions` class false-positive rule only for `src/**/*.model.ts`
- `docs/BACKEND_ARCHITECTURE.md` & `docs/ENVIRONMENT_CONFIGURATION.md` — documented `src/config/models.ts` and database pool/timeout env vars
- `tests/health.test.ts` & `tests/env.test.ts` — expanded coverage for all 5 database health states and pool bounds

---

## 3. Final Folder Structure

```text
gymmy-backend/
├── docs/
│   ├── BACKEND_ARCHITECTURE.md
│   ├── DATABASE_ARCHITECTURE.md
│   ├── ENVIRONMENT_CONFIGURATION.md
│   └── SECURITY_BASELINE.md
├── scripts/
│   └── README.md
├── src/
│   ├── config/
│   │   ├── cors.ts
│   │   ├── database.ts
│   │   ├── env.ts
│   │   ├── logger.ts
│   │   └── models.ts
│   ├── middleware/
│   │   ├── errorHandler.ts
│   │   ├── notFound.ts
│   │   ├── requestId.ts
│   │   └── requestLogger.ts
│   ├── modules/
│   │   ├── audit-logs/
│   │   │   ├── audit-log.model.ts
│   │   │   └── README.md
│   │   ├── health/
│   │   │   ├── health.controller.ts
│   │   │   ├── health.routes.ts
│   │   │   └── health.service.ts
│   │   ├── sessions/
│   │   │   ├── session.model.ts
│   │   │   └── README.md
│   │   ├── users/
│   │   │   ├── user.model.ts
│   │   │   └── README.md
│   │   └── (admin, auth, nutrition, payments, programs, subscriptions, workouts)/README.md
│   ├── routes/
│   ├── types/
│   ├── utils/
│   ├── app.ts
│   └── server.ts
├── tests/
│   ├── helpers/
│   │   ├── mongoTestEnv.ts
│   │   └── testEnv.ts
│   ├── cors-and-app.test.ts
│   ├── database.integration.test.ts
│   ├── env.test.ts
│   ├── health.test.ts
│   ├── models.unit.test.ts
│   └── routing-and-errors.test.ts
├── .env.example
├── eslint.config.mjs
├── FRONTEND_INTEGRATION_AUDIT.md
├── package.json
├── PHASE_1_STAGE_2_BACKEND_INITIALIZATION_REPORT.md
├── PHASE_1_STAGE_3_DATABASE_ARCHITECTURE_REPORT.md
├── README.md
├── tsconfig.build.json
├── tsconfig.json
└── vitest.config.ts
```

---

## 4. Database Connection Architecture

Implemented in `src/config/database.ts` via `createDatabaseManager(env, logger)`:

- Reads `MONGODB_URI` and pool/timeout settings exclusively from validated `AppEnv`.
- Supports `mongodb://` and `mongodb+srv://` (MongoDB Atlas) URIs; sets `autoIndex: env.NODE_ENV !== 'production'`.
- Pool & timeout defaults: `maxPoolSize: 10`, `minPoolSize: 2`, `serverSelectionTimeoutMS: 5000`, `socketTimeoutMS: 20000`, `connectTimeoutMS: 10000`.
- Deduplicates concurrent `connect()` calls with an in-flight promise guard.
- Listens to `connected`, `reconnected`, `disconnected`, and `error` events, stripping credentials via `sanitizeDatabaseErrorMessage()` before logging.
- `disconnect()` races `mongoose.disconnect()` against a 5-second `unref()`ed timeout so shutdown cannot hang indefinitely.

---

## 5. User Schema Details (`users`)

`src/modules/users/user.model.ts`:

- Fields: `_id`, `name`, `email`, `emailVerified`, `passwordHash`, `role` (`member | admin | super_admin`, default `member`), `accountStatus` (`active | suspended | pending_verification`, default `pending_verification`), `fitnessLevel` (`Beginner | Intermediate | Advanced`, default `Beginner`), `preferredEnvironment` (`Gym | Home | Hybrid`, default `Hybrid`), `weeklyGoalSessions` (`1..7` integer, default `3`), `passwordChangedAt`, `tokenVersion`, `createdAt`, `updatedAt`.
- Security: email normalized via setter + `pre('validate')` (`trim().toLowerCase()`); `passwordHash` marked `select: false` and deleted in `toJSON` / `toObject` transforms; `strict: 'throw'`; no default `super_admin` user created.

---

## 6. Session Schema Details (`sessions`)

`src/modules/sessions/session.model.ts`:

- Fields: `_id`, `userId` (`ref: 'User'`), `refreshTokenHash` (`select: false`, `unique: true`), `familyId`, `expiresAt`, `revokedAt`, `replacedBySessionId` (`ref: 'Session'`), `ipAddress`, `userAgent`, `createdAt`, `updatedAt`.
- Security: raw refresh tokens are never stored; `refreshTokenHash` is stripped from `toJSON` / `toObject`; revoked sessions remain persisted until `expiresAt` for reuse detection and auditing; documented that MongoDB's TTL monitor is asynchronous (~60s) and never replaces runtime expiry/revocation checks.

---

## 7. Audit Log Schema Details (`audit_logs`)

`src/modules/audit-logs/audit-log.model.ts`:

- Fields: `_id`, `actorUserId` (`ref: 'User'`, nullable for system events), `action`, `targetType`, `targetId`, `metadata`, `ipAddress`, `userAgent`, `createdAt` (`updatedAt: false`).
- Security: `validateAuditMetadata` enforces plain objects, max depth 3, max 20 keys, max 4096 bytes, and rejects sensitive keys (`password`, `passwordHash`, `token`, `refreshToken`, `accessToken`, `secret`, `cookie`, `authorization`, `apiKey`, `mongodb_uri`, etc.); `sanitizeAuditMetadata` strips forbidden keys; pre-hooks block `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`, `deleteOne` (query & document), `deleteMany`, and `findOneAndDelete`.

---

## 8. Index Definitions and Reasoning

- **`users`:** `{ email: 1 }` (unique — login/registration/recovery lookup), `{ role: 1, accountStatus: 1 }` (admin role+status filtering & active `super_admin` checks), `{ accountStatus: 1 }` (status filtering).
- **`sessions`:** `{ refreshTokenHash: 1 }` (unique — token lookup), `{ userId: 1, revokedAt: 1 }` (user active session listing & bulk revocation; prefix covers `userId`), `{ familyId: 1 }` (token reuse family revocation), `{ expiresAt: 1 }` (`expireAfterSeconds: 0` TTL cleanup).
- **`audit_logs`:** `{ actorUserId: 1, createdAt: -1 }`, `{ action: 1, createdAt: -1 }`, `{ targetType: 1, targetId: 1, createdAt: -1 }`, `{ createdAt: -1 }` (chronological audit queries).

---

## 9. Health Endpoint Integration

`GET /api/v1/health` (`HealthService` + `createDatabaseManager`):

- `not_configured` -> HTTP `200`, `data.status: "ok"`
- `connected` (verified with `db.admin().ping()`) -> HTTP `200`, `data.status: "ok"`
- `connecting` -> HTTP `503`, `data.status: "degraded"`
- `disconnected` (when configured) -> HTTP `503`, `data.status: "degraded"`
- `degraded` (ping or probe failure / error event) -> HTTP `503`, `data.status: "degraded"`

---

## 10. Test Database Isolation Strategy

- Integration tests run against an ephemeral `mongodb-memory-server` instance (`gymmy_test`) configured only in `devDependencies` via `tests/helpers/mongoTestEnv.ts`.
- `assertSafeTestUri()` forbids `TEST_MONGODB_URI` from matching `MONGODB_URI` and requires `"test"` in the database name.
- `clearVerifiedTestDatabase()` refuses to drop any database whose name does not include `"test"`.

---

## 11. Exact Test Results

Executed `npm test` (`vitest run`) after final edits:

- `tests/env.test.ts` — **9 passed**
- `tests/models.unit.test.ts` — **11 passed**
- `tests/cors-and-app.test.ts` — **4 passed**
- `tests/health.test.ts` — **4 passed**
- `tests/routing-and-errors.test.ts` — **4 passed**
- `tests/database.integration.test.ts` — **5 passed**

_(See Section 12–13 below for post-final-edit command verification.)_

---

## 12. TypeScript, Lint and Formatting Results

- `npm run typecheck` (`tsc --noEmit`): **Passed** (0 errors)
- `npm run lint` (`eslint .`): **Passed** (0 errors, 0 warnings)
- `npm run format:check` (`prettier --check .`): **Passed**

---

## 13. Build Results

- `npm run build` (`tsc -p tsconfig.build.json`): **Passed** (`dist/` compiled cleanly, exit code 0)

---

## 14. Remaining Risks or Limitations

- **Live MongoDB Atlas Connectivity Not Tested:** Because no Atlas cluster credentials exist in this local workspace, Atlas SRV network/TLS/auth connectivity has **not** been verified; only local isolated `mongodb-memory-server` integration and simulated connection-failure tests were executed.
- **MongoDB Query Operators:** `strict: 'throw'` prevents unknown document fields on insert, while Stage 4/6/7 services must still validate all query/update inputs with Zod before passing filters to Mongoose.
- **Production Index Management:** `autoIndex` is disabled when `NODE_ENV === 'production'`; deployment procedures must run `ensureCoreIndexes()` explicitly.

---

## 15. Production Database Confirmation

Confirmed: **No production database was connected to, queried, or modified.** All integration tests ran exclusively against an isolated in-memory `gymmy_test` MongoDB instance.

---

## 16. Git & Deployment Confirmation

Confirmed: **No Git commit, push, merge, pull request, or deployment occurred.**

---

## 17. Readiness Assessment for Stage 4

**Ready for Stage 4 (Authentication System).**  
`UserModel`, `SessionModel`, `AuditLogModel`, database connection lifecycle, and isolated test infrastructure are verified and passing, providing the exact data layer needed for Argon2id/bcrypt password hashing, JWT access tokens, rotating refresh-token sessions, email verification, and password recovery.
