# GYMMY — Phase 5.5 Security Test Report

## Workout Tracking & Member Progress

**Test file:** `tests/phase55-workout-tracking.security.test.ts`
**Database:** isolated in-memory MongoDB (`mongodb-memory-server`). No development or
production database was contacted.
**Result:** 21 tests, **21 passed**, 0 failed, 0 skipped.

---

## 1. Coverage by area

| Group                            | Tests | What is asserted                                                                                                                                                                              |
| -------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ownership and IDOR               | 3     | Owner derived from the session; a client-supplied `userId` is rejected by `.strict()`; another member's workout returns 404 on read, update and delete                                        |
| Authentication and account state | 4     | 401 unauthenticated; 403 for an admin role; suspended and deleted accounts blocked                                                                                                            |
| CSRF and input validation        | 4     | Write without a CSRF token rejected; future `performedAt` rejected; backdating beyond 365 days rejected; oversized and malformed exercise payloads rejected                                   |
| Manual vs programme separation   | 3     | A manual entry never increments `completedCount`; `countsTowardProgramProgress` is false for manual entries; progress keeps the two counts in separate fields                                 |
| Programme session integrity      | 4     | A second completion of the same session is 409; the unique partial index backs the conditional claim; another member's enrolment cannot be completed; a failed log write rolls the claim back |
| CRUD lifecycle and caching       | 3     | Create/read/update/delete round trip; a programme-session log is not editable; every response carries `private, no-store`                                                                     |

## 2. Specific findings

- **No fabricated programme progress.** A manual `POST /api/v1/member/workouts` leaves
  `program_enrollments.completedCount` unchanged, asserted directly against the stored
  document rather than the response body.
- **No cross-member reads.** Attempts return `404 WORKOUT_NOT_FOUND`, which does not
  disclose whether the identifier exists.
- **Immutability holds.** `source`, `userId` and the programme reference cannot be changed
  by `PATCH`; the update schema does not accept them and the schema marks them immutable.
- **Double completion is impossible.** The conditional claim plus
  `unique_program_session_completion` means a race produces one log and one `409`.

## 3. Assertions changed elsewhere

One Phase 5.4 expectation was updated, not weakened:
`tests/phase54-catalogue-member-dashboard.security.test.ts` previously asserted
`workoutsSummary` was the `{ available: false, scheduledPhase: 'Phase 5.5' }` placeholder.
Phase 5.5 shipped the model, so the summary is now a real read and the test asserts
`{ available: true, scheduledPhase: null, totalWorkouts: 0, recentWorkouts: [] }`.

`tests/models.unit.test.ts` was updated to include `WorkoutLog` and the `workout_logs`
collection in the registry expectations. That test exists to catch a model that nobody
registered; extending the list is the correct response to adding a model.

Verdict: **Phase 5.5 security tests — PASS.**
