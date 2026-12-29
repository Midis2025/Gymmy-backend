# GYMMY — PHASE 1 / STAGE 4.1.1

# Refresh Token Rotation — Independent Security Review & Remediation

**Date:** 2026-12-29  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Audit & Remediation Status:** **PASS** (Critical/High concurrency self-revocation race and failure-stranding bug resolved and proven via persisted-state tests; **65/65** tests passing)

---

## 1. Root Cause Analysis

Independent inspection of Stage 4.1 `AuthService.refresh()` and `SessionRepository` uncovered **two linked defects**:

1. **Concurrent Refresh Self-Destruction Race (`HIGH`):**
   - `AuthService.refresh()` immediately called `SessionRepository.claimActiveForRotation()`, setting `S1.revokedAt = now` and `S1.replacedBySessionId = S2_id`.
   - When Request B arrived concurrently with the same token `T1`, Request B's `claimActiveForRotation()` returned `null`. Request B then queried `findByRefreshTokenHash()` and saw `S1.revokedAt !== null`.
   - **Defect:** `AuthService.refresh()` did **not** distinguish an in-flight concurrent rotation from a completed post-rotation replay, so Request B unconditionally executed `sessionRepo.revokeFamily(existing.familyId, now)`. Depending on exact microsecond interleaving with Request A's `sessionRepo.create(S2)`, Request B could revoke `S2` right after Request A created it — silently destroying the winning user's valid session.
   - Furthermore, the original `tests/auth.security.test.ts` concurrency test only checked `[200, 401]` HTTP statuses and never verified persisted MongoDB session states or whether the `200` replacement token remained usable.

2. **Non-Transactional Failure Stranding (`MEDIUM`):**
   - Because `claimActiveForRotation()` set `S1.revokedAt = now` before `UserModel.findById()` and `sessionRepo.create(S2)`, any transient database failure in `findById()` or `create(S2)` left `S1` permanently revoked with no replacement session `S2`, stranding the user and causing their retry to trigger `AUTH_REFRESH_REUSE_DETECTED`.

---

## 2. Exact Affected Source Files

- `src/modules/sessions/session.model.ts` — added `rotationStatus` (`'active' | 'rotating' | 'rotated' | 'revoked'`)
- `src/modules/sessions/session.repository.ts` — updated `claimActiveForRotation`, `findActiveById`, `revokeByRefreshTokenHash`, `revokeFamily`, `revokeAllForUser`, and added `completeRotation()` and `rollbackClaim()`
- `src/modules/auth/auth.service.ts` — added `inFlightRefreshes` single-flight guard, `rotationStatus` discrimination (`rotating` vs `rotated` vs `revoked`), and compensating `rollbackClaim()` on transient failures
- `tests/refresh-rotation.security.test.ts` — new persisted-state concurrency, cross-process in-flight, rollback, sequential replay, and session-state test suite
- `tests/auth.security.test.ts` — updated downstream family-revoked session assertion to `SESSION_REVOKED`
- `docs/AUTHENTICATION_ARCHITECTURE.md`, `docs/DATABASE_ARCHITECTURE.md` — documented the state machine, compensating rollback, and standalone MongoDB trade-off

---

## 3. Original Behaviour vs Corrected Behaviour

| Scenario                                                      | Original Stage 4.1 Behaviour                                                          | Corrected Stage 4.1.1 Behaviour                                                                                                                                                                                                                         |
| :------------------------------------------------------------ | :------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Concurrent in-flight requests (`Promise.all` / multi-tab)** | Loser saw `S1.revokedAt !== null` and called `revokeFamily()`, racing to destroy `S2` | Winner claims `S1` (`active -> rotating`), creates `S2` (`active`), finalizes `S1` (`rotated`). Loser sees `inFlightRefreshes` or `rotationStatus === 'rotating'`, returns `401 REFRESH_IN_PROGRESS`, and **never revokes `S2`**.                       |
| **Transient DB error during `findById` / `create(S2)`**       | `S1` remained permanently revoked with no `S2`; user stranded and flagged on retry    | `rollbackClaim()` restores `S1` to `rotationStatus: 'active'`, `revokedAt: null`, `replacedBySessionId: null` so retry succeeds. _(Security rejections like `suspended` still revoke family.)_                                                          |
| **Genuine replay after completed rotation**                   | Revoked family (`REFRESH_TOKEN_REUSED`)                                               | Sees `S1.rotationStatus === 'rotated'` (or `revoked` with `replacedBySessionId !== null`), revokes entire `familyId`, logs `AUTH_REFRESH_REUSE_DETECTED`, returns `401 REFRESH_TOKEN_REUSED`. Downstream `S2` becomes unusable (`401 SESSION_REVOKED`). |
| **Logged-out / manually revoked token**                       | Treated identically to rotation reuse (`AUTH_REFRESH_REUSE_DETECTED`)                 | Sees `rotationStatus === 'revoked'` with `replacedBySessionId === null`, returns `401 SESSION_REVOKED` without creating any replacement session.                                                                                                        |
| **Expired token**                                             | `401 REFRESH_TOKEN_EXPIRED`                                                           | `401 REFRESH_TOKEN_EXPIRED` (unchanged).                                                                                                                                                                                                                |
| **Invalid / unknown token**                                   | `401 INVALID_REFRESH_TOKEN`                                                           | `401 INVALID_REFRESH_TOKEN` (unchanged).                                                                                                                                                                                                                |

---

## 4. Atomicity, Concurrency & Standalone MongoDB Design

- **Why not multi-document MongoDB transactions?** Multi-document transactions (`session.withTransaction`) require a MongoDB **replica set** and fail on standalone `mongod` instances (including the default `MongoMemoryServer` test environment). Rather than silently requiring an unavailable replica-set topology, we combined:
  1. **Atomic single-document state transition (`findOneAndUpdate`)** using MongoDB's document-level write lock (`rotationStatus: 'active' -> 'rotating'`).
  2. **In-process single-flight Set (`inFlightRefreshes`)** keyed by `tokenHash` so overlapping concurrent requests on the same Node event loop never race against `completeRotation()`.
  3. **Compensating rollback (`rollbackClaim`)** scoped by `{ _id, rotationStatus: 'rotating', replacedBySessionId }` if a transient error occurs prior to persisting `S2`.
- **Zero Replay Grace Period:** The losing concurrent request **always receives `401`** and never receives an access or refresh token. No time-based grace window permits arbitrary replay.
- **Security Trade-off Documented:** In a multi-instance deployment without sticky sessions, if Request A completes the full database rotation (`rotating -> rotated`) and returns HTTP `200` before a network-delayed concurrent Request B reaches _any_ backend instance, Request B observes `rotated` and revokes the family as a suspected replay (failing closed in favor of security over convenience).

---

## 5. Tests Proving Persisted Session State (`tests/refresh-rotation.security.test.ts`)

1. **Concurrent HTTP refresh on shared server:** `Promise.all` against a single `http.Server` produces `[200, 401 REFRESH_IN_PROGRESS]`, persists **exactly 2 sessions** (`S1` `rotated` -> `S2` `active`), emits `0` false `AUTH_REFRESH_REUSE_DETECTED` events, and proves `S2` works on both `GET /api/v1/auth/me` (`200`) and a subsequent `POST /api/v1/auth/refresh` (`200`).
2. **Cross-process mid-rotation race:** Pauses `serviceA` mid-rotation (`S1` in `'rotating'`) while an independent `serviceB` instance (no shared in-memory Set) calls `refresh(T1)`: proves `serviceB` gets `401 REFRESH_IN_PROGRESS`, `S2` remains `'active'`, and `serviceB` can subsequently rotate `T2`.
3. **Transient failure rollback:** Simulates `SessionRepository.create` throwing an error; proves `S1` is restored to `rotationStatus: 'active'`, `revokedAt: null`, `replacedBySessionId: null` and subsequent retry succeeds (`200`).
4. **Genuine sequential replay across repeated rotations (`T1 -> T2 -> T3`, then replay `T1`):** Proves `401 REFRESH_TOKEN_REUSED`, `S3` transitions to `'revoked'`, and both `S3`'s access token (`/me` -> `401`) and refresh token (`/refresh` -> `401 SESSION_REVOKED`) are rejected.
5. **Logged-out, manually revoked, expired, and unknown tokens:** All return `401` (`SESSION_REVOKED`, `REFRESH_TOKEN_EXPIRED`, `INVALID_REFRESH_TOKEN`) without issuing replacement sessions.

---

## 6. Exact Verification Results (Post-Final Edit)

| Check                  | Result                                                          |
| :--------------------- | :-------------------------------------------------------------- |
| `npm audit`            | **Passed: `found 0 vulnerabilities`**                           |
| `npm run typecheck`    | **Passed** (`0` errors)                                         |
| `npm run lint`         | **Passed** (`0` errors, `0` warnings)                           |
| `npm run format:check` | **Passed**                                                      |
| `npm test`             | **Passed: 9 test files, 65 tests passed (0 failed, 0 skipped)** |
| `npm run build`        | **Passed**                                                      |

---

## 7. Remaining Limitations

- **Multi-Instance Network Skew:** As noted in Section 4, if two concurrent browser requests hit separate backend processes and Process A finishes the full `rotating -> rotated` lifecycle before Process B reads MongoDB, Process B treats the late arrival as a post-rotation replay and revokes the family (safe fail-closed behavior; no grace period).
- **Crash During `completeRotation()`:** If the Node process crashes _after_ persisting `S2` and _before_ executing `completeRotation()` on `S1`, `S1` remains in `'rotating'` (non-usable, never granting tokens) while `S2` remains `'active'`.
- **Standalone vs Atlas Production:** Production MongoDB Atlas runs a replica set, so multi-document transactions remain an optional future enhancement if stricter atomic cross-collection guarantees are desired later.

---

## 8. Confirmations

- **No production database was accessed or modified** (all tests ran against isolated in-memory `gymmy_test`).
- **No Git commit, push, merge, pull request, or deployment occurred.**
- **Stage 4.2 was not implemented.**
