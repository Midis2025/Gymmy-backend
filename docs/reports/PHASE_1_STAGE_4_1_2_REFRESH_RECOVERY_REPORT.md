# GYMMY — PHASE 1 / STAGE 4.1.2

# Refresh Rotation Crash Recovery & Idempotency Audit Report

**Date:** 2026-12-29  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Audit & Remediation Status:** **PASS** (All four failure windows closed, standalone + Atlas compatible recovery state machine & short-lived AES-256-GCM idempotency cache implemented and proven via persisted-state tests; **77/77** tests passing across **10/10** files)

---

## 1. Root Causes & Failure Windows Investigated

Inspection of Stage 4.1.1 `AuthService.refresh()` and `AuthController.refresh()` traced the complete refresh lifecycle (`T1` validation → `claimActiveForRotation` → `UserModel.findById` → `SessionRepository.create(S2)` → `completeRotation(S1 -> rotated)` → HTTP `Set-Cookie` delivery) and identified **five concrete failure/race windows**:

| Scenario                                                                                  | Root Cause in Stage 4.1.1                                                                                                                                               | Impact Without Stage 4.1.2 Fix                                                                        |
| :---------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------- |
| **A. Crash during rotation** (`S1 = rotating`, `S2` created, crash before `S1 = rotated`) | `Session` had no rotation lease expiry (`rotationLeaseExpiresAt`), and `T2` existed only in process RAM before `completeRotation()`.                                    | `S1` stayed permanently stuck in `'rotating'`, returning `401 REFRESH_IN_PROGRESS` forever until TTL. |
| **B. Crash after finalisation** (`S2` active, `S1 = rotated`, crash before HTTP response) | Server deleted plaintext `T2` after response construction; retries of `T1` saw `S1 = rotated` unconditionally.                                                          | Legitimate retry triggered `revokeFamily()`, destroying valid `S2` as `REFRESH_TOKEN_REUSED`.         |
| **C. Network timeout** (Rotation succeeded on backend, browser timed out / disconnected)  | Browser held `T1`; backend rejected retry with `401 REFRESH_TOKEN_REUSED` and `AuthController.refresh` cleared cookies on every error.                                  | Valid user session destroyed; cookies wiped even on transient/in-progress conditions.                 |
| **D. Multi-instance concurrency** (Two legitimate requests reach Pods A and B)            | Pods share no `inFlightRefreshes` memory. If Pod A completed `rotating -> rotated` before Pod B read DB (or both lacked coordination), Pod B treated it as `T1` replay. | Cross-instance delayed legitimate retry triggered `AUTH_REFRESH_REUSE_DETECTED` and revoked family.   |
| **Cookie-clearing & Logout/Rotation Races** _(Discovered during review)_                  | `AuthController.refresh()` called `clearAuthCookies()` on _all_ errors (`REFRESH_IN_PROGRESS`, `400`, `5xx`), and `logout(T1)` skipped `S1` once `revokedAt !== null`.  | Browser lost `T1` on recoverable errors; logging out with `T1` after lost response left `S2` active.  |

---

## 2. Recovery Architecture Comparison

| Approach                                      | Security Implications                                                                                | Reliability Implications                                                                   | Deployment & Testing Implications                                                                                     |
| :-------------------------------------------- | :--------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| **1. MongoDB Replica-Set Transactions**       | Atomic DB commit for `S1`, `S2`, and recovery cache. Still needs idempotency for Scenario B/C!       | Prevents partial DB writes in Scenario A, **cannot** recover lost HTTP responses (B/C).    | Fails on standalone `mongod`; requires Atlas replica set / `MongoMemoryReplSet` everywhere.                           |
| **2. Client `Idempotency-Key` Binding**       | Must enforce min length/entropy (`>=16` chars, `>=6` unique) & HMAC-bind to `(user, S1, family)`.    | Turns network/crash retries from destructive replays into safe idempotent reads.           | Requires adding `Idempotency-Key` & `X-Idempotency-Key` to CORS `allowedHeaders` + header validation.                 |
| **3. Short-Lived Encrypted Recovery Storage** | Zero plaintext `T2` at rest; requires AES-256-GCM + AAD binding + strict `<=300s` TTL + eager purge. | Enables exact replay-free delivery of `T2` across crashes, timeouts, and pods.             | Slight DB write (+1 insert) on keyed refresh; zero secret leak when protected via `select: false` & logger redaction. |
| **4. Bounded-Lease Recovery State Machine**   | Rejects arbitrary replay (`zero grace window` for unkeyed/mismatched keys).                          | Unblocks unkeyed pre-finalisation crashes (`lease <= now`) by revoking orphaned `S2`.      | Works atomically via single-doc `findOneAndUpdate` on **both** standalone MongoDB and Atlas replica sets.             |
| **5. Client-Side Single-Flight Coordination** | Reduces uncoordinated multi-tab `T1` races at the source; complementary, never sufficient alone.     | Must pair `navigator.locks`/`BroadcastChannel` in Next.js frontend with `Idempotency-Key`. | Frontend contract documented cleanly; backend enforces security even when untrusted clients omit coordination.        |

---

## 3. Selected Architecture & Rationale

We implemented a **layered defense-in-depth architecture** combining **Approaches 2, 3, 4, and documented 5** — working natively on both standalone MongoDB (default local `MongoMemoryServer`) and MongoDB Atlas replica sets without silently assuming replica-set transactions:

1. **Bounded-Lease Recovery State Machine (`SessionModel`):**
   - `rotationStatus: 'active' | 'rotating' | 'rotated' | 'revoked'`
   - `rotationStartedAt`, `rotationLeaseExpiresAt` (`REFRESH_ROTATION_LEASE_MS`, default `5000` ms), `rotationIdempotencyKeyHash` (`select: false`).
   - `claimStaleRotationForRecovery()` atomically extends the lease for at most one recovery worker when `rotationLeaseExpiresAt <= now`.
2. **Short-Lived Authenticated Encrypted Recovery Cache (`RefreshRecoveryModel`):**
   - Persists AES-256-GCM ciphertext _strictly before_ `SessionRepository.create(S2)` when an `Idempotency-Key` is provided.
   - Encrypted payload `{ refreshToken, rememberMe }` is authenticated with 5-field AAD (`userId|sourceSessionId|targetSessionId|familyId|idempotencyKeyHash`) using a 256-bit HKDF-SHA256 key (`REFRESH_RECOVERY_SECRET ?? REFRESH_TOKEN_SECRET`).
   - Bounded TTL (`REFRESH_RECOVERY_TTL_MS`, default `120000` ms, max `300000` ms), enforced both at query time (`expiresAt > now`) and via MongoDB TTL index, plus immediate deletion on `T2 -> T3`, `logout`, `logoutAll`, suspension, or family revocation.
3. **Strict Terminal-Only Cookie Clearing & Logout/Suspension Consistency:**
   - `AuthController.refresh()` clears cookies only on terminal invalidation errors (`REFRESH_TOKEN_MISSING`, `INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_REUSED`, `SESSION_REVOKED`, `REFRESH_TOKEN_EXPIRED`, `ACCOUNT_SUSPENDED`, `ACCOUNT_INACTIVE`), preserving `T1` on `REFRESH_IN_PROGRESS` (`401`) and `INVALID_IDEMPOTENCY_KEY` (`400`).
   - `completeRotation()` returns `boolean` (`modifiedCount === 1`); if a concurrent `logout`/`logoutAll` revoked `S1` mid-flight, `performRotation()` immediately revokes `S2` (`revokeOrphanedSessionById`) and throws `401 SESSION_REVOKED`.

---

## 4. State-Machine Transitions

```text
  [active] ──claimActiveForRotation──► [rotating] (leaseExpiresAt = now + 5s)
     ▲                                      │
     │ rollbackClaim (transient error        ├─► S2 & Recovery persisted ─► completeRotation ─► [rotated]
     │ or stale lease without Recovery)      │                                                       │
     └───────────────────────────────────────┤                                                       │
                                             ├─► crash after Recovery+S2 + matching K1 ──────────────┴─► [rotated] (returns T2)
                                             │
                                             └─► logout / logoutAll / suspension / replay ──────────────► [revoked]
```

- **Same `Idempotency-Key` (`K1`) while `S1 = rotating`:** Same-process requests coalesce onto `inFlightRefreshes`; cross-process requests poll up to ~`300ms` or immediately recover `S2` once both `RefreshRecovery` and `S2` exist (`0` duplicate sessions).
- **Same `Idempotency-Key` (`K1`) while `S1 = rotated`:** Valid `RefreshRecovery` + active `S2` + active `User` + matching AAD + valid `passwordChangedAt` → returns `T2` with fresh `accessToken` + `csrfToken`.
- **No `Idempotency-Key`, mismatched `K2 !== K1`, expired `RefreshRecovery`, or already-rotated `S2`:** Immediately triggers `triggerReplayRevocation()` (`revokeFamily`, delete recovery records, audit `AUTH_REFRESH_REUSE_DETECTED`, `401 REFRESH_TOKEN_REUSED`).

---

## 5. Files Changed

- `src/config/env.ts`, `.env.example` — added `REFRESH_RECOVERY_SECRET`, `REFRESH_RECOVERY_TTL_MS` (`1000..300000`), and `REFRESH_ROTATION_LEASE_MS` (`1000..60000`).
- `src/config/cors.ts` — allowed `Idempotency-Key` and `X-Idempotency-Key` headers for browser preflight compatibility.
- `src/config/logger.ts` — added log redaction paths for idempotency headers/hashes and AES-GCM fields.
- `src/config/models.ts` — registered `RefreshRecoveryModel` and index sync.
- `src/modules/sessions/session.model.ts` — added `rotationStartedAt`, `rotationLeaseExpiresAt`, `rotationIdempotencyKeyHash` (`select: false`, stripped in transforms).
- `src/modules/sessions/refresh-recovery.model.ts` — new short-lived encrypted recovery schema with unique `(sourceSessionId, idempotencyKeyHash)` and TTL `expiresAt` indexes.
- `src/modules/sessions/refresh-recovery.repository.ts` — repository with eager cleanup on target rotation, logout, family revocation, and user invalidation.
- `src/modules/sessions/session.repository.ts` — updated claim, stale recovery lease acquisition, boolean `completeRotation`, rollback, and orphan revocation.
- `src/modules/audit-logs/audit-log.model.ts` — added `idempotencykey`, `ciphertext`, `authtag` to `FORBIDDEN_AUDIT_METADATA_KEYS`.
- `src/modules/auth/token.utils.ts` — added `validateIdempotencyKey`, `hashIdempotencyKey`, HKDF-SHA256 key derivation, and AES-256-GCM AAD encrypt/decrypt helpers.
- `src/modules/auth/auth.service.ts`, `src/modules/auth/auth.controller.ts` — integrated single-flight coalescing, recovery-first write ordering, stale-lease cleanup, logout/suspension race guards, and non-terminal cookie preservation.
- `tests/refresh-recovery.security.test.ts`, `tests/env.test.ts`, `tests/models.unit.test.ts` — comprehensive persisted-state crash, timeout, multi-instance, replay, TTL, AEAD tamper, and race tests.
- `docs/AUTHENTICATION_ARCHITECTURE.md`, `docs/DATABASE_ARCHITECTURE.md`, `docs/ENVIRONMENT_CONFIGURATION.md`, `docs/API_DOCUMENTATION.md`, `docs/openapi.yaml` — updated architecture and API contract documentation.

---

## 6. Tests & Persisted-State Evidence (`tests/refresh-recovery.security.test.ts`)

1. **1a — Crash after `S2` creation before `S1` finalisation (keyed):** Simulated crash throws inside `completeRotation()`; verified `S1 = rotating`, `S2 = active`; retry with same `Idempotency-Key` finalized `S1 -> rotated`, returned `T2`, left `1` active session (`S2`), `0` reuse alerts, and verified subsequent rotation.
2. **1b — Unkeyed crash after `S2` creation before `S1` finalisation:** After `rotationLeaseExpiresAt` expired, retry acquired exclusive recovery lease, revoked orphaned `S2` (`revoked`), restored `S1` to `active`, rotated cleanly to `S3` (`active`), asserting `SessionModel.countDocuments({ rotationStatus: 'active' }) === 1`.
3. **2 — Crash after `S1` finalisation before HTTP response delivery:** `S1` already `rotated`, `S2` `active`; browser retry with `(T1, Idempotency-Key)` returned `200` with `T2`, `0` reuse alerts, `1` active session.
4. **3 — Retry after simulated HTTP network timeout:** Client aborted live HTTP `fetch` via `AbortController`; retry with `(T1, Idempotency-Key)` recovered `200` with `T2`, verified `/me` returned `200`.
5. **4, 8 & 9 — Repeated retries with same `Idempotency-Key`:** 3 requests sequentially returned identical `T2` with `2` total sessions, `1` active session, `recoveryCount === 2`, and `0` false `AUTH_REFRESH_REUSE_DETECTED`.
6. **5 — Concurrent requests across independent service instances (`serviceA` & `serviceB`):** Parallel `Promise.all` returned identical `T2` and `2` sessions total; delayed 3rd request also recovered `T2`.
7. **6 — Genuine replay with different `Idempotency-Key`:** `T1` + `K2 !== K1` after rotation returned `401 REFRESH_TOKEN_REUSED`, revoked `S2`, purged `RefreshRecovery`, logged `AUTH_REFRESH_REUSE_DETECTED`, and rejected `S2` (`401 SESSION_REVOKED`).
8. **7 — Recovery record expiration & downstream cleanup:** Verified TTL index (`expireAfterSeconds: 0`), eager purge once `T2 -> T3` rotated, and rejection (`401 REFRESH_TOKEN_REUSED` + `S3` revoked) once `RefreshRecovery.expiresAt` elapsed.
9. **10 & Independent Security Audit Tests:**
   - Raw `sessions`, `refresh_recoveries`, and `audit_logs` BSON documents and Pino log buffers verified to contain zero occurrences of raw `T1`, `T2`, or `Idempotency-Key`.
   - Predictable/short keys rejected (`400 INVALID_IDEMPOTENCY_KEY`) without clearing cookies.
   - Tampering `encryptedAuthTag` failed GCM verification (`401 INVALID_REFRESH_TOKEN`).
   - Calling `/logout` with `T1` (lost-response scenario) revoked `S2` and purged `RefreshRecovery`.
   - Account suspension blocked recovery (`403 ACCOUNT_SUSPENDED`) and revoked `S2`.
   - Simulated concurrent `logoutAll()` during `sessionRepo.create(S2)` caught by `completeRotation()` returning `false`, immediately revoking `S2` (`0` active sessions).

---

## 7. Independent Security Review Summary

- **Idempotency key predictability & binding:** Enforces `16..128` chars, `>= 6` unique characters, strict charset, HMAC-bound to `(userId, sourceSessionId, familyId)`.
- **Ownership & access control:** Target session checked for `userId` match, `rotationStatus === 'active'`, `expiresAt > now`, active non-suspended `User`, and `passwordChangedAt` before decrypting AAD-bound ciphertext.
- **Race conditions:** Closed logout-vs-recovery, `logoutAll`-vs-`create(S2)`, multi-instance stale-lease thundering herd, and suspension-after-rotation races.
- **Remaining Medium/Low Limitations:**
  - Secret rotation of `REFRESH_RECOVERY_SECRET` (or `REFRESH_TOKEN_SECRET` if derived) invalidates in-flight `RefreshRecovery` records (max `<= 300s` window), failing closed with `401`.
  - Uncoordinated client tabs sending completely separate keys after a remote instance has already completed `rotating -> rotated` will fail closed as suspected replay (`REFRESH_TOKEN_REUSED`), reinforcing the need for client-side single-flight coordination (`navigator.locks` + shared `Idempotency-Key`) during Stage 8 frontend integration.
  - Production Atlas deployments still benefit from optional future migration to multi-document replica-set transactions if strict single-commit database atomicity is desired.

---

## 8. Exact Post-Final-Edit Verification Results

Executed sequentially after final edits (`npm audit`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build`):

- `npm audit`: **`found 0 vulnerabilities`**
- `npm run typecheck`: **Passed** (`tsc --noEmit`, `0` errors)
- `npm run lint`: **Passed** (`eslint .`, `0` errors, `0` warnings)
- `npm run format:check`: **Passed** (`All matched files use Prettier code style!`)
- `npm test`: **Passed** (**10** test files passed, **77** tests passed, **0** failed, **0** skipped across `env.test.ts` [12], `models.unit.test.ts` [14], `lifecycle.test.ts` [4], `cors-and-app.test.ts` [4], `routing-and-errors.test.ts` [4], `health.test.ts` [4], `database.integration.test.ts` [6], `refresh-rotation.security.test.ts` [5], `refresh-recovery.security.test.ts` [10], `auth.security.test.ts` [14])
- `npm run build`: **Passed** (`tsc -p tsconfig.build.json`, `0` errors)

---

## 9. Confirmations

- **No production database was accessed or modified** (all database tests executed against isolated in-memory `gymmy_test`).
- **No Git commit, push, merge, pull request, or deployment occurred.**
- **Stage 4.2 was not implemented.**
