# GYMMY — PHASE 1 / STAGE 4.1.3

# Recovery-Record Orphan & Crash Consistency Verification Report

**Date:** 2026-12-29  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Verification Status:** **PASS** (Missing-`S2` orphaned recovery scenario and all 6 persistence crash boundaries explicitly reproduced against persisted MongoDB state; 3 concurrency/classification defects found and fixed; **81/81** tests passing across **11/11** files)

---

## 1. Exact Source Files Inspected

- `src/modules/auth/auth.service.ts` (`refresh`, `executeRefresh`, `performRotation`, `handleNonActiveSession`, `handleRotatingSession`, `tryImmediateInFlightRecovery`, `recoverRotationFromRecord`, `triggerReplayRevocation`, `logout`, `logoutAll`)
- `src/modules/auth/auth.controller.ts`
- `src/modules/auth/token.utils.ts`
- `src/modules/sessions/session.model.ts`
- `src/modules/sessions/session.repository.ts`
- `src/modules/sessions/refresh-recovery.model.ts`
- `src/modules/sessions/refresh-recovery.repository.ts`

---

## 2. Failure Windows Reproduced Against Persisted State

1. **Critical Missing-`S2` Scenario (`RefreshRecovery` exists, `S2` does not):**
   - Persisted directly in MongoDB: `S1` in `rotationStatus: 'rotating'` (`replacedBySessionId = S2_id`, `rotationIdempotencyKeyHash = H(K1)`), encrypted `RefreshRecovery(S1 -> S2_id, K1)` present, `S2` absent.
   - **Pre-lease (`rotationLeaseExpiresAt > now`):** Client retrying `(T1, K1)` receives `401 REFRESH_IN_PROGRESS` **without** clearing the `gymmy_refresh` cookie and **without** revoking `familyId` or prematurely deleting recovery state.
   - **Post-lease (`rotationLeaseExpiresAt <= now`):** Two independent backend instances (`instanceB`, `instanceC`) contend simultaneously on `(T1, K1)`; at most one wins `claimStaleRotationForRecovery()`, deletes the orphaned `RefreshRecovery(S1 -> S2_id)`, atomically rebinds `S1` to `S3_id`, persists new `RefreshRecovery(S1 -> S3_id, K1)` + `S3`, finalizes `S1 -> rotated`, and logs `AUTH_REFRESH_STALE_RECOVERED` (`0` false `AUTH_REFRESH_REUSE_DETECTED`). `S2_id` never exists; exactly 2 sessions (`S1 rotated`, `S3 active`) remain; `S3` rotates cleanly afterward.
   - **Mismatched key (`K2 != K1`) against orphaned `RefreshRecovery(K1)`:** Immediately fails closed (`401 REFRESH_TOKEN_REUSED`), revokes `familyId`, purges `RefreshRecovery`, and audits `AUTH_REFRESH_REUSE_DETECTED`.
2. **Boundary 1 — Crash before recovery-record insertion:** `S1` in `'rotating'`, no `RefreshRecovery`, no `S2` → post-lease retry cleanly recovers via stale lease to `1` active session.
3. **Boundary 2 — Crash / DB error during `S2` creation:** `catch` block immediately deletes `RefreshRecovery(S1)` and runs `rollbackClaim(S1 -> active)` so subsequent retries succeed without waiting for lease expiry.
4. **Boundary 3 — Crash after `S2` creation, before `S1` finalisation:** Immediate recovery via `RefreshRecovery` + active `S2` finalizes `S1 -> rotated` and returns `T2` with zero duplicate sessions.
5. **Boundary 4 — Crash / timeout after `S1` finalisation (`S1 = rotated`), before HTTP response:** `(T1, K1)` recovers `T2` cleanly; mismatched/unkeyed retry triggers family revocation.
6. **Boundary 5 — Crash during recovery-record cleanup (`deleteByTargetSessionId` throws after `T2 -> T3`):** Leftover `RefreshRecovery(S1 -> S2)` cannot be abused because `recoverRotationFromRecord()` enforces `targetSession.rotationStatus === 'active'`; replaying `(T1, K1)` sees `S2` is `'rotated'` and immediately revokes `S3` (`401 REFRESH_TOKEN_REUSED`).

---

## 3. Root Causes Found & Remediations Applied

1. **Active-Bounce Race Window in Stale Recovery (`MEDIUM` — Fixed):**
   - **Root Cause:** After `claimStaleRotationForRecovery()` acquired the exclusive recovery lease, `AuthService.handleRotatingSession()` deleted recovery state and called `rollbackClaim()` (`rotationStatus: 'rotating' -> 'active'`), then issued a second `claimActiveForRotation()` query. Between those two round-trips, `S1` briefly became `'active'`, allowing a concurrent caller to hijack `S1` and causing the recovery winner to fail with `REFRESH_IN_PROGRESS`.
   - **Remediation:** Added atomic `SessionRepository.rebindStaleRotationForRetry()` (`src/modules/sessions/session.repository.ts`), updating `replacedBySessionId`, `rotationLeaseExpiresAt`, and `rotationIdempotencyKeyHash` **in-place while holding `rotationStatus: 'rotating'`** continuously.
2. **Unnecessary 300ms Polling After Lease Expiry (`LOW` — Fixed):**
   - **Root Cause:** `handleRotatingSession()` executed the 12×25ms in-flight polling loop for matching-key retries even when `current.rotationLeaseExpiresAt <= now` already held an expired lease.
   - **Remediation:** Gated the polling loop strictly on `initialLeaseActive` (`rotationLeaseExpiresAt !== null && rotationLeaseExpiresAt > now`).
3. **False Replay Audit on `logout`/`logoutAll` During `'rotating'` State (`MEDIUM` — Fixed):**
   - **Root Cause:** In `AuthService.handleNonActiveSession()`, the legacy fallback `(revokedAt !== null && replacedBySessionId !== null)` ran _before_ checking `rotationStatus === 'revoked'`. Because a `'rotating'` session already had `revokedAt !== null` and `replacedBySessionId !== null`, revoking it via `logout` or `logoutAll` caused a subsequent `T1` retry to trigger `AUTH_REFRESH_REUSE_DETECTED` (`REFRESH_TOKEN_REUSED`) instead of `401 SESSION_REVOKED`.
   - **Remediation:** Checked `session.rotationStatus === 'revoked'` explicitly before checking rotated/replaced state.

---

## 4. Before-and-After Persisted-State Summary

| Scenario                                               | Before Fix / Crash Persisted State                                     | After Recovery Persisted State                                                             |
| :----------------------------------------------------- | :--------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| Orphan `RefreshRecovery(K1)` without `S2` (post-lease) | `S1: rotating`, `replacedBySessionId: S2_id`, `RefreshRecovery(S2_id)` | `S1: rotated -> S3_id`, `S3: active`, `S2_id: null`, `RefreshRecovery(S3_id)` (`1` active) |
| Orphan `RefreshRecovery(K1)` without `S2` + key `K2`   | `S1: rotating`, `RefreshRecovery(S2_id)`                               | `S1: revoked`, `RefreshRecovery count: 0`, `AUTH_REFRESH_REUSE_DETECTED: 1`                |
| `logout(T1)` while `S1: rotating`                      | `S1: revoked`, `replacedBySessionId: S2_id`, `RefreshRecovery` deleted | Retrying `T1` returns `401 SESSION_REVOKED`, `AUTH_REFRESH_REUSE_DETECTED: 0`              |
| Secret change / wrong-user AAD tampering               | `S1: rotated`, `S2: active`, tampered/old-key `RefreshRecovery`        | Decryption fails closed (`401 INVALID_REFRESH_TOKEN`), zero token disclosure               |

---

## 5. New Tests & Results (`tests/refresh-orphan-consistency.security.test.ts`)

1. **Section 1 CRITICAL:** Direct persisted DB `S1 = rotating` + `RefreshRecovery` + missing `S2` → verifies pre-lease `401 REFRESH_IN_PROGRESS` (preserves cookie) and post-lease multi-instance (`instanceB` + `instanceC`) contention produces `1` clean `S3`, `0` false reuse events, and usable `S3`.
2. **Section 1 & 3 security:** Mismatched `Idempotency-Key` against orphaned `RefreshRecovery` without `S2` rejects `401 REFRESH_TOKEN_REUSED` and revokes family.
3. **Section 2 boundaries:** Persisted crash before recovery record, synchronous error during `S2` creation cleanup, and simulated crash during `deleteByTargetSessionId()` cleanup followed by downstream replay protection.
4. **Section 3 & 4 consistency & crypto checks:** `logout` while `S1` is `'rotating'` returns `SESSION_REVOKED` (`0` false reuse events); `passwordChangedAt` blocks recovery (`SESSION_REVOKED` and revokes `S2`); `REFRESH_RECOVERY_SECRET` rotation fails closed (`INVALID_REFRESH_TOKEN`); cross-user AES-GCM AAD tampering fails verification without leaking tokens in responses or logs.

---

## 6. Full Verification Results (Post-Final Edit)

- `npm audit`: **`found 0 vulnerabilities`**
- `npm run typecheck`: **Passed** (`tsc --noEmit`, `0` errors)
- `npm run lint`: **Passed** (`eslint .`, `0` errors, `0` warnings)
- `npm run format:check`: **Passed** (`All matched files use Prettier code style!`)
- `npm test`: **Passed** (**11** test files passed, **81** tests passed, **0** failed, **0** skipped across `env.test.ts` [12], `models.unit.test.ts` [14], `lifecycle.test.ts` [4], `cors-and-app.test.ts` [4], `routing-and-errors.test.ts` [4], `health.test.ts` [4], `database.integration.test.ts` [6], `refresh-rotation.security.test.ts` [5], `refresh-recovery.security.test.ts` [10], `refresh-orphan-consistency.security.test.ts` [4], `auth.security.test.ts` [14])
- `npm run build`: **Passed** (`tsc -p tsconfig.build.json`, `0` errors)

---

## 7. Remaining Limitations

- **Ungraceful Crash Lease Delay:** Recovery from a mid-rotation `SIGKILL` occurring _before_ `S2` creation still intentionally waits up to `REFRESH_ROTATION_LEASE_MS` (`5000` ms default) before reclaiming `S1`, ensuring live in-flight rotations on healthy instances are not interrupted prematurely. During that window, cookies remain preserved so retries succeed once the lease elapses.
- **Rotation Key In-Flight Window:** Rotating `REFRESH_RECOVERY_SECRET` immediately invalidates unexpired recovery records (`<= REFRESH_RECOVERY_TTL_MS`, default `120` s) and fails closed cleanly (`401 INVALID_REFRESH_TOKEN`).

---

## 8. Confirmations

- **No production MongoDB or production environment variables were accessed or modified.**
- **No Git commit, push, merge, pull request, or deployment occurred.**
- **Stage 4.2 was not implemented.**
