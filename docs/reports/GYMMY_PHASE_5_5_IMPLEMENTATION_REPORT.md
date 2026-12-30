# GYMMY — Phase 5.5 Implementation Report

## Workout Tracking & Member Progress

**Scope:** manual workout logging, programme-session completion, and member progress
statistics.
**Mode:** local development and verification only. No commit, push, merge, branch, pull
request, deployment or production change was performed.
**Baseline:** `main @ 7a8f1b5`, working tree preserved exactly as found (see
`GYMMY_PHASE_5_5_TO_5_8_BASELINE_REPORT.md`).

---

## 1. What already existed and was reused

| Existing asset                       | How it was reused                                  |
| ------------------------------------ | -------------------------------------------------- |
| `createApiHandler` 11-stage pipeline | All new routes; no pipeline change was needed      |
| `EntitlementService`                 | Ownership gate via `assertCanAccessManualWorkouts` |
| `AuditLogService`                    | Audit records for sensitive workout changes        |
| `ProgramEnrollmentModel`             | Source of truth for programme progress             |
| `MemberDashboardService`             | Its Phase 5.5 seam was filled rather than replaced |
| `registeredModels` registry          | New model registered for index initialisation      |

No model, service or route was duplicated.

## 2. New files

| File                                                  | Purpose                                             |
| ----------------------------------------------------- | --------------------------------------------------- |
| `src/models/workout-log.model.ts`                     | `workout_logs` collection, `strict: 'throw'`        |
| `src/lib/validation/workout.validation.ts`            | Strict Zod schemas for every workout input          |
| `src/services/workout.service.ts`                     | Ownership-scoped CRUD, session completion, progress |
| `src/lib/api-handlers/workout.handlers.ts`            | `createWorkoutHandlers` factory                     |
| `src/app/api/v1/member/workouts/route.ts`             | `GET`, `POST`                                       |
| `src/app/api/v1/member/workouts/[workoutId]/route.ts` | `GET`, `PATCH`, `DELETE`                            |
| `src/app/api/v1/member/program-sessions/route.ts`     | `POST`                                              |
| `src/app/api/v1/member/progress/route.ts`             | `GET`                                               |

## 3. Data model

`workout_logs` is a dedicated collection — workout history is never embedded in the
`User` document.

`userId`, `source`, `enrollmentId`, `programId` and `sessionKey` are declared `immutable`.
With `strict: 'throw'`, Mongoose re-asserts immutable paths on a document `save()`, so
updates are applied with `findOneAndUpdate` and an explicit `$set`; the exported
`deriveWorkoutTotals` recomputes set, rep and volume totals because an update pipeline does
not run the `pre('validate')` hook.

Indexes:

| Index                               | Shape                                                                          | Purpose                                              |
| ----------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `unique_program_session_completion` | `{ enrollmentId, sessionKey }`, unique, partial on `source: 'program_session'` | One completion per session, enforced by the database |
| —                                   | `{ userId, performedAt: -1 }`                                                  | Member history, newest first                         |
| —                                   | `{ userId, source, performedAt: -1 }`                                          | Manual / programme split without a scan              |
| —                                   | `{ userId, category, performedAt: -1 }`                                        | Category filter                                      |

## 4. Manual entries versus programme progress

This separation is structural, not presentational:

- `createWorkout` always writes `source: 'manual'`. The create schema has no `source`,
  `enrollmentId`, `programId` or `sessionKey` field at all, and is `.strict()`, so a
  smuggled field is a 400 rather than a silently ignored one.
- Programme progress is claimed on `program_enrollments` with a conditional
  `updateOne` (`status: 'active'`, `completedSessionKeys: { $ne: key }`). A
  `modifiedCount` other than 1 is a `409 SESSION_ALREADY_COMPLETED`. If the subsequent
  `WorkoutLogModel.create` fails, the claim is rolled back (`$pull` plus `$inc -1`) before
  the error is rethrown.
- `getProgress` returns `manual` and `programSessions` under separate keys, and
  `programCompletion` is read from `program_enrollments`, never from workout logs.

## 5. Progress statistics

`getProgress` runs six aggregations in parallel and derives:

- totals by source, and 7-day / 30-day counts via `$facet`
- a weekly trend with one bucket per requested week; weeks with no activity are emitted as
  zeros rather than omitted, so a gap stays visible
- consistency: weekly goal, active weeks in the window, current and longest streak, and
  goal adherence
- per-exercise progress: top ten by volume, with best set and latest session
- programme completion from enrolment records

Every figure is computed from stored documents. No chart value is synthesised.

## 6. Security controls

| Control          | Implementation                                                            |
| ---------------- | ------------------------------------------------------------------------- |
| Ownership        | `userId` taken from `auth.userId` only; never read from the body          |
| IDOR             | Every read and write filters on `{ _id, userId }`; a miss is 404, not 403 |
| Account state    | `EntitlementService` blocks suspended and deleted accounts                |
| Input validation | `.strict()` Zod schemas; future dates and >365-day backdating rejected    |
| Bounded queries  | `limit` capped at 50; progress window capped at 52 weeks                  |
| Rate limiting    | 120 writes per window, keyed by IP                                        |
| Caching          | `Cache-Control: private, no-store`, `Vary: Cookie, Authorization`         |
| CSRF             | `csrfMode: 'auto'` on every write                                         |
| Audit            | Sensitive changes recorded through `AuditLogService`                      |

## 7. Dashboard integration

`MemberDashboardService.readRealWorkoutsSummaryIfAvailable()` previously probed for the
collection and returned `{ available: false, scheduledPhase: 'Phase 5.5' }`. It now reads
`WorkoutLogModel` directly and returns `available: true, scheduledPhase: null`. The
Phase 5.4 test expectation was updated to match the shipped behaviour; no assertion was
weakened.

## 8. Verification

| Check                                             | Result              |
| ------------------------------------------------- | ------------------- |
| `npx tsc --noEmit`                                | exit 0              |
| `npx eslint` on the new files                     | no findings         |
| `tests/phase55-workout-tracking.security.test.ts` | 21 tests, 21 passed |

Verdict: **Phase 5.5 — PASS.**
