# GYMMY — Phase 6.2 Member Administration Report

**Date:** 30 December 2026
**Status:** Implemented and locally tested, including the dashboard UI.

---

## 1. Route and navigation

`/admin/members` exists as a real page inside `AdminShell`, and the **Members** navigation
entry is rendered only for a Super Admin (`superAdminOnly: true` in the shell's nav table).
The page was exercised, not merely counted: it lists members, filters and paginates against
the live API, and now renders a `TestDataPill` beside any synthetic member so that
synthetic and genuine accounts are visually distinct in the genuine directory.

## 2. The twelve member-detail sections

Each section is backed by persisted data from a named collection. Where the platform does
not track something, the section says so rather than inventing a value.

| #   | Section                     | Source                                                 | Gaps labelled                          |
| --- | --------------------------- | ------------------------------------------------------ | -------------------------------------- |
| 1   | Overview                    | `users` + derived counts                               | —                                      |
| 2   | Personal profile            | `users`                                                | —                                      |
| 3   | Registration & verification | `users.createdAt`, `emailVerified`, verification state | **Registration source is not tracked** |
| 4   | Services & purchases        | `payments`, `subscriptions`                            | —                                      |
| 5   | Programme enrolments        | `program_enrollments`                                  | —                                      |
| 6   | Nutrition access            | `EntitlementService` state                             | —                                      |
| 7   | Subscription & membership   | `subscriptions`, `trial_consumptions`                  | —                                      |
| 8   | Payment history             | `payments`                                             | —                                      |
| 9   | Workout & progress          | `workout_logs`                                         | —                                      |
| 10  | Activity history            | `audit_logs` for the member                            | **No page-level analytics exist**      |
| 11  | Account & security          | `sessions`, `tokenVersion`, `accountStatus`            | **Last-login time is not tracked**     |
| 12  | Administrative notes        | `admin_notes`                                          | —                                      |

`src/services/platform-analytics.service.ts` carries the same honesty into analytics: its
`UNAVAILABLE_METRICS` list names `member.lastLoginAt` and `member.registrationSource` with
reasons. Nothing anywhere reports a zero in place of an untracked value.

## 3. Operations implemented

Directory, search, filters, sorting, pagination, analytics overview, profile updates,
**account suspension and reactivation**, **verification oversight** (re-issuing a
verification email through `VerificationIssuer`), enrolment review, workout review,
administrative notes, activity history and security history.

## 4. Authorization and identity protection

- Every member-administration API and the service beneath it require `super_admin`. A
  regular administrator receives 403 (`Only a super_admin can access member records`).
- An administrative note is scoped by both `_id` **and** `memberId`, so the same note id
  under a different member resolves to 404 — proven in Phase 6.6.
- Role, `passwordHash`, `emailVerified` and financial state are not writable through any
  member-administration endpoint. The profile schema is strict, so sending `role` or
  `emailVerified` is a 400, not a silent drop.
- `super_admin` is not an assignable role on any administrative endpoint
  (`ASSIGNABLE_ADMIN_ROLES = ['member', 'admin']`), and `unique_single_super_admin_role`
  makes a second one impossible at the database level.

## 5. Verification

| Check                                                  | Result           |
| ------------------------------------------------------ | ---------------- |
| `tests/phase62-member-administration.security.test.ts` | **21 / 21 pass** |

**Phase 6.2 — PASS.**
