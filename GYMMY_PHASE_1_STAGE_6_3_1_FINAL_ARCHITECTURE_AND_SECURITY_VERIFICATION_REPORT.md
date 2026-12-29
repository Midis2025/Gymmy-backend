# GYMMY — Phase 1 / Stage 6.3.1

## Final Architecture Cleanup, MongoDB Index Registration & Independent Security Verification

| Field        | Value                                                         |
| :----------- | :------------------------------------------------------------ |
| Workspace    | `C:\Users\pc\Desktop\gymmy-backend`                           |
| Architecture | Next.js 16.5.3 App Router full-stack application              |
| Database     | MongoDB Atlas — development database `gymmy_dev`              |
| GitHub       | `https://github.com/Midis2025/Gymmy-backend` (branch `main`)  |
| Report date  | 2026-12-29                                                    |
| Stage status | **COMPLETE**                                                  |
| Git          | No commit, push, merge or deployment performed in this stage. |

Findings below are labelled **Verified** (I executed or read the implementation myself),
**Corrected** (the Stage 6.3 report was wrong and I checked why), or **Limitation** (known, with
the reason it was not fixed here).

---

## 1. Executive Summary

Stage 6.3.1 was scoped around one outstanding item from Stage 6.3 — `AdminInvitation` and
`RateLimit` missing from the central model registry. Independent inspection showed the Stage 6.3
report was **partly wrong about that item and had missed a much more serious one underneath it**.

| Claim                                                   | Reality                                                                                                                                                                                                                                                                                 |
| :------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stage 6.3: "their indexes are not created by that path" | **Corrected.** Both models _were_ already in `ensureCoreIndexes()` (lines 33–34). Only the `registeredModels` map omitted them.                                                                                                                                                         |
| Implied: indexes are created in production              | **False — the real defect.** `ensureCoreIndexes()` is called _only_ by the bootstrap CLI and the test harness. `autoIndex` is `false` when `NODE_ENV === 'production'`. Nothing on the request path creates indexes. **A production deployment would have run with no indexes at all.** |

That is a security issue, not just a performance one. Three controls depend on indexes existing:

- `unique_single_super_admin_role` — the **database-level backstop** against two Super Admins
  being created by concurrent setup requests. The application-level check alone has a
  time-of-check/time-of-use window.
- TTL indexes on `sessions`, `refresh_recoveries`, `rate_limits` — they bound how long **encrypted
  refresh-recovery material** persists. Without them it never expires.
- Unique indexes on `users.email`, `sessions.refreshTokenHash`, `admin_invitations.tokenHash`.

The defect was invisible in development because `autoIndex` is enabled there — which is exactly
why it survived to Stage 6.3. **Verified:** a read-only inspection of `gymmy_dev` found all
required indexes already present, created implicitly by dev-mode `autoIndex`. The gap was
production-only.

Fixes implemented: the registry now lists all six models; a non-destructive `createCoreIndexes()`
runs once per process on the serverless path; and `npm run db:ensure-indexes` gives operators a
fail-loud deploy step. 13 new tests cover the behaviour.

Independent audits of the database lifecycle, authentication, refresh-token security, RBAC/Super
Admin protections, the rate limiter and secret exposure found **no further vulnerabilities**. All
five validation commands exit `0`; 18 test files, 169 tests, 0 failed, 0 skipped; production smoke
test 16/16.

---

## 2. Initial Git and Workspace State

**Verified** at the start of this stage:

| Item          | Value                                                                                                                                  |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------- |
| Directory     | `C:\Users\pc\Desktop\gymmy-backend` — correct                                                                                          |
| Branch        | `main`                                                                                                                                 |
| Remote        | `origin` → `https://github.com/Midis2025/Gymmy-backend.git` (fetch and push)                                                           |
| HEAD          | `97622dc5bf474e18bc60434e80fe6358783a5bc7`                                                                                             |
| Commit        | `feat: migrate Gymmy to unified Next.js full-stack application`, authored `Swayam Gandhi`, 2026-12-29 16:43 +0530, 1 commit, 160 files |
| Remote `main` | Points at the same commit — the branch is pushed                                                                                       |
| Working tree  | Clean: 0 modified, 0 untracked                                                                                                         |

### 2.1 An unexpected state change, reported rather than assumed

At the end of Stage 6.3 the project was **not** a Git repository, and I had stopped before staging
to raise a security question. By the start of this stage a commit existed and had been pushed.
**That commit was not created by me.** The working tree was clean, so Stage A's "stop and report
unexpected modifications" condition did not trigger, but the change is recorded here because it
resolved an open question by action.

### 2.2 What reached the public repository

**Verified** by scanning every blob in `HEAD` for the real values (values never printed):

| Item                                                    | Status                     |
| :------------------------------------------------------ | :------------------------- |
| Atlas database username                                 | **Clean** — not present    |
| Atlas database password                                 | **Clean** — not present    |
| `JWT_ACCESS_SECRET`                                     | **Clean**                  |
| `REFRESH_TOKEN_SECRET`                                  | **Clean**                  |
| `REFRESH_RECOVERY_SECRET`                               | **Clean**                  |
| `.env`, `.next/`, `node_modules/`, `_migration_backup/` | **Absent** from the commit |
| **Atlas cluster hostname**                              | **EXPOSED in 5 files**     |

No credential leaked. The Atlas cluster hostname is published in
`src/services/super-admin-bootstrap.service.ts`, `tests/bootstrap-super-admin.security.test.ts`,
`docs/ENVIRONMENT_CONFIGURATION.md`, `scripts/README.md` and
`GYMMY_STAGE_5_3_1_DATABASE_READINESS_REPORT.md`.

A hostname is **not** a credential — it grants no access, since Atlas still requires SCRAM
authentication and IP allowlisting. But it uniquely identifies the cluster on a public repository.
In `super-admin-bootstrap.service.ts` it is a deliberate allowlist constant (a security control),
so removing it would weaken that control unless it is moved to configuration. Remediation requires
a commit and, for full effect, history rewriting — both out of scope here. Carried to §14.

---

## 3. Model Registry Findings

**Verified** by reading `src/lib/config/models.ts` and tracing every consumer.

| Finding                                     | Detail                                                                                                        |
| :------------------------------------------ | :------------------------------------------------------------------------------------------------------------ |
| Both models _were_ imported and re-exported | Lines 1–22 — they were never "missing" from the module.                                                       |
| Both models _were_ in `ensureCoreIndexes()` | Lines 33–34. **The Stage 6.3 report was wrong** to say their indexes are not created by that path.            |
| Only `registeredModels` omitted them        | The map listed 4 of 6 models.                                                                                 |
| The map had exactly one consumer            | `tests/models.unit.test.ts`. Nothing in `src/` read it, so the omission had **no runtime effect** on its own. |
| No duplicate or conflicting index names     | **Verified** across all six models — every index name is unique within its collection.                        |

So the reported item was real but cosmetic. The registry mattered only because this stage then
made it the single source of truth for index initialization.

---

## 4. Index Initialization Findings

**Verified** by tracing callers and reading connection configuration.

|   # | Finding                                                                                                                                                                       | Severity                  |
| --: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------ |
|   1 | `ensureCoreIndexes()` is called **only** by `super-admin-bootstrap.service.ts` (2 call sites) and tests. **No request path calls it.**                                        | —                         |
|   2 | `autoIndex: env.NODE_ENV !== 'production'` → **`false` in production**.                                                                                                       | —                         |
|   3 | 1 + 2 ⇒ **a production deployment creates no indexes at all.**                                                                                                                | **High**                  |
|   4 | `MongooseGlobalCache.indexesSyncedUri` was declared and reset on disconnect but **never set and never read** — the hook was designed and left unimplemented.                  | Evidence for 3            |
|   5 | `ensureCoreIndexes()` used `syncIndexes()`, which **drops** indexes the schema no longer declares — unsafe to run automatically from an arbitrary instance against live data. | Design constraint         |
|   6 | Failures were unlabelled: a rejection did not say which model failed.                                                                                                         | Low                       |
|   7 | `admin_invitations.expiresAt` is a plain index while the other three `expiresAt` indexes are TTL.                                                                             | **Intentional**, see §5.4 |

**Verified, read-only, against `gymmy_dev`:** all required indexes are already present
(`users` 5, `sessions` 5 incl. TTL, `refresh_recoveries` 6 incl. TTL, `rate_limits` 2 incl. TTL,
`admin_invitations` 5, `audit_logs` 5). Development `autoIndex` had created them, which is
precisely why the production-only gap went unnoticed.

---

## 5. Changes Implemented

### 5.1 Registry completed — `src/lib/config/models.ts`

`registeredModels` now lists all six models, and is documented as the single source of truth for
index initialization. `coreModels` is derived from it via a structural `IndexableModel` interface,
so the two initializers can never drift from the registry. No `any` was introduced.

### 5.2 Two initializers with clearly separated responsibilities

| Function              | Mechanism         | Drops indexes?         | Used by                             |
| :-------------------- | :---------------- | :--------------------- | :---------------------------------- |
| `ensureCoreIndexes()` | `syncIndexes()`   | **Yes** — reconciling  | Bootstrap CLI, tests, deploy script |
| `createCoreIndexes()` | `createIndexes()` | **No** — additive only | Serverless request path             |

This split is the core of the fix. `syncIndexes()` is destructive by design and correct only where
the schema is authoritative and the operation is deliberate. The request path needs something that
is safe to run concurrently from many instances against live data, which is `createIndexes()` —
additive, and a no-op server-side when the index already exists.

Both now reject with `IndexInitializationError` carrying `modelName` and `cause`, so a partial
failure cannot be read as success.

### 5.3 Runtime hook — `src/lib/db/database.ts`

`ensureServerlessDatabaseConnection()` calls a new `ensureRuntimeIndexes()` after
`assertVerifiedDatabaseConnection()`.

- **Once per process:** guarded by the previously-dead `indexesSyncedUri` cache field.
- **Concurrency-safe within an instance:** a new `indexInitPromise` field holds the in-flight
  promise, so parallel invocations do the work once.
- **Concurrency-safe across instances:** `createIndexes()` is idempotent and never drops.
- **Failures are visible and retried:** logged at `error` level with the model name and a
  sanitized message; the cache is left unset so the next request retries. Never cached as success.
- **Does not fail the request** — a deliberate trade-off, see §14.

### 5.4 TTL asymmetry confirmed intentional and pinned

`admin_invitations.expiresAt` is a plain index, not TTL, so an expired invitation stays visible and
auditable instead of silently disappearing. This is correct and is now pinned by a test so it is
not "fixed" by mistake.

### 5.5 Deploy-time guarantee — `scripts/ensure-indexes.ts`

`npm run db:ensure-indexes` connects with `autoIndex: false`, asserts the verified target, runs
`createCoreIndexes()`, prints per-model index counts, and **exits non-zero on failure** so a
pipeline stops. It reports the database by name only, never the connection string. Additive only.

---

## 6. Database Lifecycle Audit (Stage C)

**Verified** by reading `src/lib/db/database.ts` end to end.

| Property                              | Finding                                                                                                                                                                                                                   |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connection caching                    | `globalThis.__gymmyMongoCache` — correct for warm serverless reuse.                                                                                                                                                       |
| Warm reuse                            | Returns immediately when `readyState === connected`.                                                                                                                                                                      |
| In-flight deduplication               | A shared `connectionPromise`; a `connecting` state waits with a bounded timeout.                                                                                                                                          |
| Timeouts                              | `serverSelectionTimeoutMS`, `socketTimeoutMS`, `connectTimeoutMS` all from validated env.                                                                                                                                 |
| Database-name validation              | `extractExplicitDatabaseName()` requires an explicit name; the implicit `test` default is rejected outside `NODE_ENV=test`.                                                                                               |
| Target verification                   | `assertVerifiedDatabaseConnection()` runs before any query.                                                                                                                                                               |
| Failure handling                      | `503 DATABASE_CONNECTION_FAILED`; handler body never runs; connection string never echoed (`sanitizeDatabaseErrorMessage`).                                                                                               |
| Index initialization                  | **Was absent; added in §5.3.**                                                                                                                                                                                            |
| Process-local correctness assumptions | None found. `globalThis` caches only the connection and the index-init latch — both performance concerns. Every correctness decision (rotation claims, leases, recovery records, rate-limit counters) is database-backed. |

**Answer to the specific question asked** — _are model indexes guaranteed to exist before requests
that depend on them?_ Before this stage: **no**, in production they were never created. After this
stage: **yes on the first cold start of each process**, best-effort with retry; and
**authoritatively** if `npm run db:ensure-indexes` is run as a deploy step. The residual gap is
documented in §14.

---

## 7. Authentication Audit (Stage D)

**Verified** by reading the implementation, not the report.

| Control                             | Finding                                                                                                                                                                                                               |
| :---------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Argon2id hashing                    | `type: argon2.argon2id`, `memoryCost: 65536` (64 MiB), `timeCost: 3`, `parallelism: 1`. Correct.                                                                                                                      |
| Generic invalid-credential response | Unknown email and wrong password both return `401 INVALID_CREDENTIALS` with the same message.                                                                                                                         |
| Timing mitigation                   | `verifyDummyPassword()` performs a real Argon2id verify against a startup-generated dummy hash when the email is unknown.                                                                                             |
| Suspended accounts                  | Blocked at login (`403`) and at `authenticateRequest` (`403 ACCOUNT_SUSPENDED`), with an audit record.                                                                                                                |
| Pending verification                | Blocked at login with an audit record.                                                                                                                                                                                |
| JWT validation                      | `jwt.verify` with `algorithms: ['HS256']` (explicit allowlist — algorithm-confusion safe), exact `issuer` and `audience`.                                                                                             |
| Token version                       | `user.tokenVersion !== claims.tv` → `401 TOKEN_REVOKED`.                                                                                                                                                              |
| Session revocation                  | `findActiveById(sid, userId, now)` → `401 SESSION_REVOKED`.                                                                                                                                                           |
| Cookies                             | Access and refresh are `httpOnly: true`; refresh is path-scoped to `/api/v1/auth`; `secure` and `sameSite` from validated env. The CSRF cookie is correctly `httpOnly: false` (double-submit requires JS to read it). |
| CSRF                                | Double-submit compared with `crypto.timingSafeEqual`; modes `auto` / `required` / `exempt`.                                                                                                                           |
| Origin / Referer                    | Validated on state-changing methods; `X-Forwarded-Host` never trusted.                                                                                                                                                |

**No vulnerabilities found.**

---

## 8. Refresh-Token Security Audit (Stage D)

**Verified** against `auth.service.ts`, `session.repository.ts`, `token.utils.ts`. The
implementation was **not simplified** and database-backed coordination was **not** replaced.

| Control                    | Finding                                                                                                                                                                                                            |
| :------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opaque tokens              | 48-byte CSPRNG, `base64url`. Not a JWT.                                                                                                                                                                            |
| Hashed storage             | `HMAC-SHA256(REFRESH_TOKEN_SECRET, token)`; the raw token is never persisted.                                                                                                                                      |
| Atomic active→rotating     | `findOneAndUpdate` with `rotationStatus: 'active'` **in the filter** — a true compare-and-swap; only one caller can win.                                                                                           |
| Rotation lease             | `rotationLeaseExpiresAt` bounded by `REFRESH_ROTATION_LEASE_MS`.                                                                                                                                                   |
| Lease-expiry recovery      | Reclaim filter matches `rotationStatus: 'rotating'` **and** `rotationLeaseExpiresAt <= now`, so a crashed instance cannot strand a session.                                                                        |
| Rollback                   | `rollbackClaim` restores `active` and clears the lease when a downstream step fails.                                                                                                                               |
| Idempotency keys           | Validated for length and distinct-character floor; bound into the session via a hash.                                                                                                                              |
| Encrypted recovery         | AES-256-GCM, key via `hkdfSync('sha256', …)`, `setAAD` bound to `userId\|sourceSessionId\|targetSessionId\|familyId\|idempotencyKeyHash`, auth tag set and verified.                                               |
| Recovery expiry            | TTL-indexed `refresh_recoveries`, bounded by `REFRESH_RECOVERY_TTL_MS`. **Depends on the TTL index** — see §4.                                                                                                     |
| Orphan cleanup             | Stale-lease recovery revokes an orphaned pre-recovery `S2` and rolls `S1` back.                                                                                                                                    |
| Replay detection           | 9 call sites route to `triggerReplayRevocation` → `revokeFamily` + `AUTH_REFRESH_REUSE_DETECTED` audit + `401 REFRESH_TOKEN_REUSED`. No time-based grace window.                                                   |
| Family revocation          | `revokeFamily(familyId, now)`; recovery records deleted alongside.                                                                                                                                                 |
| Logout during rotation     | Handled by the non-active session path; returns `401 SESSION_REVOKED`.                                                                                                                                             |
| Password change            | Sets `passwordChangedAt` and `$inc tokenVersion`; rotation refuses sessions created before the change.                                                                                                             |
| Cross-instance concurrency | `inFlightRefreshes` is a **same-instance fast path only**. An instance that misses it falls through to `handleNonActiveSession`, which is entirely database-driven. Correctness does not depend on process memory. |

**No vulnerabilities found.**

---

## 9. RBAC and Super Admin Audit (Stage E)

**Verified** against `admin.service.ts`, the validation schemas and the handler factories.

| Requirement                                    | Finding                                                                                                                                                              |
| :--------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First-time setup is one-time                   | `409` permanently once a `super_admin` exists; backstopped by `unique_single_super_admin_role`.                                                                      |
| Role assigned server-side                      | Registration hardcodes `role: 'member'`; invitation acceptance hardcodes `role: 'admin'`.                                                                            |
| Client cannot escalate                         | `registerSchema` / `initialSetupSchema` are `.strict()` with **no** `role` field — an injected `role` is **rejected**, not merely stripped. Stronger than stripping. |
| `super_admin` not assignable via any API       | `ASSIGNABLE_ADMIN_ROLES = ['member', 'admin']`. The role is unreachable through `POST /admin/users` and `PATCH /admin/users/:id`.                                    |
| Only `super_admin` creates accounts            | Enforced in `createUser`.                                                                                                                                            |
| Admin cannot create a Super Admin              | Covered by the previous two rows.                                                                                                                                    |
| Admin cannot modify admin/super_admin accounts | `assertCanModifyTarget` → `403`.                                                                                                                                     |
| Admin cannot change roles at all               | `403` — role changes are `super_admin`-only.                                                                                                                         |
| Last Super Admin cannot be deleted             | `LAST_SUPER_ADMIN_PROTECTED` with a live count check.                                                                                                                |
| Last Super Admin cannot be suspended           | `LAST_SUPER_ADMIN_PROTECTED`.                                                                                                                                        |
| Super Admin role cannot be changed             | Blocked outright; self-role-change also blocked.                                                                                                                     |
| Self-deletion blocked                          | Explicit guard.                                                                                                                                                      |
| Audit records on mutations                     | Present on create, update, status change and delete.                                                                                                                 |
| Invitation tokens hashed                       | `HMAC-SHA256` with `invite:v1:` domain separation; `tokenHash` is `select: false` and unique.                                                                        |
| Acceptance atomic and single-use               | Atomic status transition; concurrent acceptance yields exactly one account (covered by an existing test).                                                            |

**No vulnerabilities found.** No Super Admin was created and no account in `gymmy_dev` was modified.

---

## 10. Rate-Limiter Audit (Stage F)

**Verified** against `src/lib/http/rateLimit.ts` and all five rate-limited endpoints.

| Requirement                                      | Finding                                                                                                                    |
| :----------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| MongoDB-backed atomic updates                    | Single `findOneAndUpdate` upsert with `$inc`; concurrent instances cannot race past the limit.                             |
| No process-local fallback                        | **Confirmed absent.** No `Map`, no in-memory bucket — the code path does not exist.                                        |
| Fail-closed when MongoDB is unavailable          | `RateLimitUnavailableError` → `503 RATE_LIMIT_UNAVAILABLE`, both when Mongoose is disconnected and when the update throws. |
| Cannot silently degrade to per-instance counters | Structurally impossible — there is no in-process counter to degrade to.                                                    |
| Correct `429`                                    | `RateLimitExceededError` → `429 RATE_LIMIT_EXCEEDED`.                                                                      |
| `RateLimit-Limit` / `-Remaining` / `-Reset`      | Set on both success and `429`.                                                                                             |
| `Retry-After`                                    | Set on `429`.                                                                                                              |
| Endpoint coverage                                | `auth-initial-setup`, `auth-register`, `auth-login`, `auth-refresh` (double quota), `admin-invite-accept`.                 |

No external dependency was added. The `rate_limits` TTL index that reclaims expired windows is now
guaranteed by §5 — previously it would not have existed in production, so buckets would have
accumulated indefinitely.

---

## 11. Environment and Secret-Exposure Audit (Stage G)

**Verified.**

| Check                                  | Finding                                                                                                                                                                                                            |
| :------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production requires secure cookies     | `COOKIE_SECURE must be true in production` — schema refuses `false`. Demonstrated live: `next start` with the dev `.env` returns `500` on every API route until `COOKIE_SECURE=true` is supplied.                  |
| Required secrets validated             | Minimum 32 characters, oversize bounds, identical-secret rejection.                                                                                                                                                |
| Weak/placeholder secrets rejected      | `replace-with`, `changeme`, and low-entropy strings (`new Set(value).size < 8`).                                                                                                                                   |
| Secrets in the client bundle           | **0 matches** across 21 `.next/static` files for every `.env` value ≥16 characters and for the names `MONGODB_URI`, `JWT_SECRET`, `REFRESH_TOKEN_SECRET`, `REFRESH_RECOVERY_SECRET`, `CSRF_SECRET`, `mongodb+srv`. |
| MongoDB URI server-side only           | Never referenced from a client component.                                                                                                                                                                          |
| `NEXT_PUBLIC_` on sensitive variables  | **None exist** anywhere in `src/`.                                                                                                                                                                                 |
| Node runtime on Mongoose/Argon2 routes | **32 of 32** route files declare `runtime = 'nodejs'` and `dynamic = 'force-dynamic'`.                                                                                                                             |
| Client/server import boundary          | No client component imports `@/services`, `@/models`, `@/repositories`, `@/lib/db` or `@/lib/config/models`.                                                                                                       |
| Build tracing                          | Route trace contains **0** entries from `public/`, `tests/`, `_migration_backup/` or `.env`.                                                                                                                       |
| `.gitignore`                           | Excludes `.env` and `.env.*` with a single `!.env.example` negation; verified by `git check-ignore`.                                                                                                               |
| `.env.example`                         | All placeholders; `MONGODB_URI` and `RESEND_API_KEY` empty.                                                                                                                                                        |

`.env` was not modified. No secret value appears in this report.

The one exposure is the Atlas cluster hostname already published to the public repository (§2.2,
§14) — not a credential, but infrastructure disclosure.

---

## 12. Tests Added or Modified

All MongoDB tests use isolated `mongodb-memory-server` databases. No test connects to `gymmy_dev`,
a production database, or any external Atlas database — the `assertConnectedToTestDatabase()`
interlock rejects any database whose name is on the deny-list or does not contain `test`. No
existing test was skipped, weakened or removed.

### Created — `tests/model-indexes.integration.test.ts` (11 tests)

Behavioural, against a real in-memory MongoDB. These assert that indexes **exist after the code
paths the application actually uses**, rather than that a source file mentions them.

| Test                                                             | What it proves                                                                                                                                                                                                                |
| :--------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Creates every security-critical index across all six collections | Partial unique super-admin index with the right `partialFilterExpression`; unique `email`, `refreshTokenHash`, `tokenHash`, `(sourceSessionId, idempotencyKeyHash)`; TTL `expireAfterSeconds: 0` on all three TTL collections |
| `admin_invitations` expiry stays non-TTL                         | Pins the intentional asymmetry (§5.4)                                                                                                                                                                                         |
| Idempotent across repeated initialization                        | Index name sets identical after 3 runs — no duplicates, no conflicts                                                                                                                                                          |
| Survives concurrent initialization                               | 3 parallel `createCoreIndexes()` produce no duplicates                                                                                                                                                                        |
| Rejects naming the offending model                               | `IndexInitializationError` with `modelName` and `cause`; never resolves on partial failure                                                                                                                                    |
| `ensureCoreIndexes()` rejects likewise                           | Same contract for the reconciling path                                                                                                                                                                                        |
| Partial unique index blocks a second `super_admin`               | Direct `UserModel.create`, bypassing application checks, fails with duplicate-key `11000` — proves the **database** backstop                                                                                                  |
| `rate_limits` TTL index exists                                   | Buckets cannot accumulate forever                                                                                                                                                                                             |
| Cold start creates missing indexes                               | Drops all non-`_id` indexes, clears the `globalThis` cache, calls `ensureServerlessDatabaseConnection` — indexes reappear. **This is the regression test for the production defect.**                                         |
| Warm instance does no repeat work                                | `createIndexes` not called again                                                                                                                                                                                              |
| Init failure does not fail the request, and retries              | Connection still resolves; the next call retries, proving failure is not cached as success                                                                                                                                    |

### Modified — `tests/models.unit.test.ts` (14 → 16 tests)

- Registry assertion updated to all six models.
- **New:** registry must cover every model in `mongoose.models` — so a future model added without
  registering it fails the suite instead of silently losing its indexes.
- **New:** every registered model declares a distinct collection; exact collection names pinned.

---

## 13. Validation Commands and Exit Codes

Run from PowerShell at `C:\Users\pc\Desktop\gymmy-backend` on the final code state.

|   # | Command                                           | Exit code | Result                                          |
| --: | :------------------------------------------------ | --------: | :---------------------------------------------- |
|   1 | `npm run typecheck`                               |     **0** | PASS                                            |
|   2 | `npm test`                                        |     **0** | PASS — 18 files, 169 tests, 0 failed, 0 skipped |
|   3 | `npm run lint`                                    |     **0** | PASS                                            |
|   4 | `npm run format:check`                            |     **0** | PASS                                            |
|   5 | `npm run build`                                   |     **0** | PASS — no warnings                              |
|   6 | Production-mode smoke test (`next start -p 3100`) |     **0** | PASS — 16/16                                    |

### Test counts

| Scope |   Total |  Passed | Failed | Skipped |
| :---- | ------: | ------: | -----: | ------: |
| Files |      18 |      18 |      0 |       — |
| Tests | **169** | **169** |  **0** |   **0** |

(Stage 6.3 finished at 17 files / 156 tests; this stage adds 1 file and 13 tests.)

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
| `tests/model-indexes.integration.test.ts`           |      11 |      11 |      0 |       0 |
| `tests/models.unit.test.ts`                         |      16 |      16 |      0 |       0 |
| `tests/refresh-orphan-consistency.security.test.ts` |       4 |       4 |      0 |       0 |
| `tests/refresh-recovery.security.test.ts`           |      10 |      10 |      0 |       0 |
| `tests/refresh-rotation.security.test.ts`           |       6 |       6 |      0 |       0 |
| `tests/super-admin-web-setup.security.test.ts`      |       8 |       8 |      0 |       0 |
| `tests/user-profile-and-password.security.test.ts`  |       2 |       2 |      0 |       0 |
| **TOTAL (18 files)**                                | **169** | **169** |  **0** |   **0** |

### Production smoke test (16/16)

Run on port **3100**, because port 3000 was held by a `next dev` server I did not start and
therefore did not terminate. The port is a CLI flag; nothing about routing or handler behaviour
differs. `COOKIE_SECURE=true` was supplied as a process variable for that run only (no file
changed), because the schema correctly refuses `COOKIE_SECURE=false` under `NODE_ENV=production`.

`/` → `307 /admin`; `/admin`, `/admin/login`, `/admin/setup`, `/admin/users`, `/admin/audit-logs`
→ `200`; `/api/v1/health` → `200 ok` (database connected); `/api/v1/auth/setup-status` → `200`;
`/api/v1/auth/me` and `/api/v1/admin/users` → `401 AUTHENTICATION_REQUIRED`; unknown route →
`404 ROUTE_NOT_FOUND`; `501` stub unauthenticated → `401` (not `501`); disallowed Origin on login →
`403 CORS_ORIGIN_DENIED`; `initial-setup` without CSRF → `403 CSRF_TOKEN_INVALID`; CSP,
`X-Frame-Options: DENY`, `nosniff` present and `X-Powered-By` absent; `X-Request-Id` present.

**0 index-initialization errors** in the server log, confirming the new cold-start path runs
cleanly against a real Atlas connection.

---

## 14. Remaining Risks

|   # | Item                                                          | Severity      | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --: | :------------------------------------------------------------ | :------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | **Atlas cluster hostname is public**                          | Medium        | Published in 5 files at commit `97622dc`. Not a credential — Atlas still requires SCRAM auth and IP allowlisting — but it identifies the cluster. In `super-admin-bootstrap.service.ts` it is a deliberate allowlist constant, so it should be moved to an environment variable rather than deleted, or the control weakens. Fixing it needs a commit, and purging it from history needs a rewrite; both are out of scope here. Rotating credentials is _not_ required, since none leaked. |
|   2 | Runtime index creation is best-effort                         | Medium        | A failure is logged and retried but does **not** fail the request. The alternative — `503` on every request until an index build succeeds — turns a slow or transient index build into a total outage, which is worse. `npm run db:ensure-indexes` is the fail-loud counterpart and should be a deploy step.                                                                                                                                                                               |
|   3 | First cold-start request may wait on index creation           | Low           | Only on a database where indexes are missing. On a provisioned database `createIndexes()` is a server-side no-op. **Verified** against `gymmy_dev`: all indexes already present, and the smoke test produced no change.                                                                                                                                                                                                                                                                    |
|   4 | Rate limiting keys on client IP only                          | Medium        | Shared NAT users share a bucket; a wide address pool is slowed, not stopped. Account-scoped limiting not implemented.                                                                                                                                                                                                                                                                                                                                                                      |
|   5 | Fixed-window burst                                            | Low           | Up to `2 × AUTH_RATE_LIMIT_MAX` across a window boundary.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
|   6 | `/api/v1/health` reports `degraded` on cold start             | Low           | By design (`requireDb: false`). A probe firing once per cold start sees a false negative.                                                                                                                                                                                                                                                                                                                                                                                                  |
|   7 | Authenticated flows not smoke-tested in local production mode | Low           | `COOKIE_SECURE=true` prevents cookies over plain HTTP. Covered by the 169-test suite.                                                                                                                                                                                                                                                                                                                                                                                                      |
|   8 | Vitest requires PowerShell on this machine                    | Tooling       | A Git-Bash-style `/c/...` working directory breaks vitest's module identity on Windows.                                                                                                                                                                                                                                                                                                                                                                                                    |
|   9 | Email delivery unverified                                     | Out of scope  | `RESEND_API_KEY` unset; invitation _logic_ is fully tested.                                                                                                                                                                                                                                                                                                                                                                                                                                |
|  10 | Commit author identity                                        | Informational | Commit `97622dc` is authored `Swayam Gandhi <…>`, which differs from the repo owner `Midis2025`. Permanently public.                                                                                                                                                                                                                                                                                                                                                                       |

### Limitation that could not be fixed in this stage

A hard guarantee that indexes exist **before the first request** cannot be achieved from inside a
serverless function — there is no deploy hook in the request path. The deploy-time script is the
correct mechanism and is now available; wiring it into the Vercel build/deploy pipeline requires a
configuration change that is out of this stage's scope.

---

## 15. Files Created, Modified or Removed

### Created

| Path                                                                               | Purpose                                    |
| :--------------------------------------------------------------------------------- | :----------------------------------------- |
| `scripts/ensure-indexes.ts`                                                        | Fail-loud deploy-time index initialization |
| `tests/model-indexes.integration.test.ts`                                          | 11 behavioural index tests                 |
| `GYMMY_PHASE_1_STAGE_6_3_1_FINAL_ARCHITECTURE_AND_SECURITY_VERIFICATION_REPORT.md` | This report                                |

### Modified — application source

| Path                       | Change                                                                                                                                                                                    |
| :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/config/models.ts` | Registry completed to six models; `IndexableModel`/`coreModels` derived from it; `IndexInitializationError` added; `ensureCoreIndexes()` now labels failures; `createCoreIndexes()` added |
| `src/lib/db/database.ts`   | `createCoreIndexes` import; `indexInitPromise` cache field; `ensureRuntimeIndexes()` added and called from `ensureServerlessDatabaseConnection()`                                         |

### Modified — tests, config and documentation

`tests/models.unit.test.ts` (registry coverage + collection-name tests); `package.json`
(`db:ensure-indexes` script); `README.md` (script table + Vercel prerequisite 7);
`docs/DATABASE_ARCHITECTURE.md` (new "Model Registration & Index Initialization" section);
`docs/BACKEND_ARCHITECTURE.md` (lifecycle step 6); `docs/SECURITY_BASELINE.md` (new §7
"Index-Dependent Controls"; previous §7 renumbered to §8).

### Removed

None. `_migration_backup/` is intact; `C:\Users\pc\Desktop\gymmy-admin` is intact.

---

## 16. Confirmation: No Production Data Was Modified

- **No production database was contacted.** No production `MONGODB_URI` exists in this workspace.
- **All automated tests ran against `mongodb-memory-server`.** The `assertConnectedToTestDatabase()`
  interlock rejects `gymmy_dev`, `gymmy`, `gymmy_prod`, `gymmy_production` and any name not
  containing `test`.
- **`gymmy_dev` was read, never written.** Two contacts, both documented:
  1. A **read-only** index listing (`listCollections` + `indexes()`), which creates and writes
     nothing.
  2. The production-mode smoke test, which issued `GET` requests only, plus two `POST`s that were
     rejected by the security pipeline **before** any database write (`403 CORS_ORIGIN_DENIED` at
     the Origin stage and `403 CSRF_TOKEN_INVALID` at the CSRF stage — both precede the rate
     limiter and the handler).
- **The new index path was a verified no-op on `gymmy_dev`.** Index inventories taken before and
  after the smoke test are identical (`users` 5, `sessions` 5, `refresh_recoveries` 6,
  `rate_limits` 2, `admin_invitations` 5, `audit_logs` 5). `createCoreIndexes()` is additive only —
  it cannot drop an index or touch a document.
- **No user record was created, modified or deleted.** No Super Admin was created.
- `.env` and production environment variables were not modified.
- No secret value appears in this report.

---

## 17. Confirmation: No Git Commit, Push or Deployment

- **No commit was created in this stage.** `HEAD` is unchanged at
  `97622dc5bf474e18bc60434e80fe6358783a5bc7` — the pre-existing commit, which I did not author
  (§2.1).
- **No push, merge, tag, branch, force-push or history rewrite** was performed.
- **No new Git repository was initialised.** The existing `origin` remote and `main` branch are
  preserved unchanged.
- All Stage 6.3.1 work is **uncommitted in the working tree**, awaiting review as instructed.
- **No deployment.** `vercel` was never invoked; no `vercel.json` was created.
- `_migration_backup/` and `C:\Users\pc\Desktop\gymmy-admin` were not deleted.

---

## Stage 6.3.1 Completion Assessment

| Criterion                                     | Status                                                                            |
| :-------------------------------------------- | :-------------------------------------------------------------------------------- |
| `AdminInvitation` correctly registered        | **PASS**                                                                          |
| `RateLimit` correctly registered              | **PASS**                                                                          |
| Required indexes reliably initialized         | **PASS** — cold-start path + fail-loud deploy script (residual limitation in §14) |
| Index registration covered by tests           | **PASS** — 13 new tests, behavioural not string-matching                          |
| Database lifecycle independently inspected    | **PASS** — §6, one High-severity defect found and fixed                           |
| Authentication and refresh security reviewed  | **PASS** — §7, §8, no vulnerabilities                                             |
| RBAC and Super Admin protections reviewed     | **PASS** — §9, no vulnerabilities                                                 |
| Distributed rate limiting remains fail-closed | **PASS** — §10                                                                    |
| All validation commands pass                  | **PASS** — 5/5 exit 0                                                             |
| Documentation reflects implementation         | **PASS** — §15                                                                    |
| Final report created                          | **PASS** — this document                                                          |

### **Stage 6.3.1: COMPLETE**

The headline outcome is that the item carried over from Stage 6.3 was described incorrectly, and
checking it directly uncovered a High-severity production defect sitting underneath: **no indexes
would have been created in a production deployment**, silently removing the database-level backstop
against duplicate Super Admins and the TTL bound on encrypted refresh-recovery material. It is
fixed, tested behaviourally, and documented.

Stopping here for review. Nothing has been committed, pushed or deployed.
