# GYMMY — PHASES 5.5–5.8 BASELINE REPORT

**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`
**Branch / HEAD at inspection:** `main` @ `7a8f1b5` (`feat(auth): complete email verification and password recovery`)
**Inspection date:** 2026-12-30
**Scope:** Verified by direct inspection of the working tree, not by reading prior reports.

---

## 1. Git baseline

| Item         | Value                                            |
| ------------ | ------------------------------------------------ |
| Branch       | `main`                                           |
| HEAD         | `7a8f1b5`                                        |
| Remote       | `https://github.com/Midis2025/Gymmy-backend`     |
| Working tree | **Dirty — substantial uncommitted work present** |

### 1.1 Uncommitted state (preserved, not reset)

- **31 report files** show as deleted at the repository root and reappear untracked under `docs/reports/`. This is a **relocation**, not data loss — `docs/reports/` holds 54 files including every root report plus `GYMMY_DOCUMENTATION_ORGANISATION_REPORT.md`.
- **36 tracked files modified** across `src/app`, `src/lib`, `src/models`, `src/repositories`, `src/services`, `src/types`, `tests`.
- **22 untracked paths**, comprising the entire Phase 5.3 / 5.4 delivery: `src/app/api/v1/member/`, `src/app/api/v1/programs/`, `src/app/api/v1/nutrition/`, `src/app/api/v1/users/email-change/`, `src/services/{catalogue,entitlement,member-dashboard,user-account}.service.ts`, `src/models/{program,program-enrollment,nutrition-guide}.model.ts`, and three Phase 5.3/5.4 test suites.

**Consequence:** Phases 5.3 and 5.4 exist **only in the working tree**. No commit, reset, checkout or clean was performed at any point in this stage.

---

## 2. Existing completed functionality (verified in code)

### 2.1 Models — 9 collections

| Model               | Collection            | Notes                                                                                                                      |
| ------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `User`              | `users`               | roles `member`/`admin`/`super_admin`; `activeEnrollmentCount` counter; partial unique index pinning a single `super_admin` |
| `Session`           | `sessions`            | refresh-token families, TTL                                                                                                |
| `RefreshRecovery`   | `refresh_recoveries`  | AES-256-GCM recovery payloads, TTL                                                                                         |
| `AuditLog`          | `audit_logs`          | metadata sanitiser with 36 forbidden keys + 7 sensitive-value regexes; deliberately **non-TTL**                            |
| `AdminInvitation`   | `admin_invitations`   | non-TTL `expiresAt` so expired invitations stay auditable                                                                  |
| `RateLimit`         | `rate_limits`         | MongoDB-backed fixed window, TTL                                                                                           |
| `Program`           | `programs`            | `status` draft/published/archived, `accessTier` free/trial_or_paid/paid_only, embedded sessions + exercises                |
| `NutritionGuide`    | `nutrition_guides`    | same status/tier model                                                                                                     |
| `ProgramEnrollment` | `program_enrollments` | purchase-time snapshots, partial unique `unique_active_program_enrollment`                                                 |

All nine are registered in `src/lib/config/models.ts` — the single source of truth consumed by `createCoreIndexes()` (additive, request-path) and `ensureCoreIndexes()` (reconciling, CLI/test only).

### 2.2 API surface — 46 route files

- **Auth (20):** register, login, logout, logout-all, refresh, me, csrf, setup-status, initial-setup, change-password, forgot-password, reset-password, verify-email, resend-verification, sessions (list + revoke-by-id).
- **Users (4):** profile, account, email-change, email-change/verify.
- **Admin (12):** overview, users (list/create/detail/update/status/delete), audit-logs, invitations (list/create/resend/accept), plus **four 501 stubs** — `pricing`, `payments`, `subscriptions`, `trials`.
- **Public catalogue (4):** `programs`, `programs/:slug`, `nutrition`, `nutrition/:slug`.
- **Member (6):** overview, activity, enrollments (list/create), enrollments/:id (get/patch), nutrition, nutrition/:slug.
- **Infra (2):** health, `[...notFound]` catch-all.

### 2.3 Security controls

`createApiHandler` runs an 11-stage pipeline per request: requestId → CORS → Origin/Referer → CSRF (double-submit, `timingSafeEqual`) → bounded JSON body → DB connect → rate limit (**fail-closed**, no process-local fallback) → auth → RBAC → handler → headers. Runtime-config failure is reported as `503 SERVICE_CONFIGURATION_ERROR` rather than an empty 500.

`EntitlementService` is already the central authority: it resolves `blocked` / `not_member` / `restricted` / `free` / `trialing` / `active_paid` / `past_due` / `cancelled` / `expired`, and administrators never satisfy member entitlements by privilege.

### 2.4 Test suite

27 test files present, including three Phase 5.3/5.4 suites and an adversarial audit suite. Harness enforces isolation via `tests/helpers/dbTestEnv.ts`, which **rejects** any database named `gymmy_dev`, `gymmy`, `gymmy_prod`, `gymmy_production` or lacking `test` in its name.

---

## 3. Existing incomplete features (the Phase 5.5–5.8 work)

| Gap                              | Evidence                                                                                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **No workout tracking**          | No `WorkoutLog` model. `MemberDashboardService.readRealWorkoutsSummaryIfAvailable()` probes for a `workout_logs` collection and returns `{ available: false, scheduledPhase: 'Phase 5.5' }` when absent. This is the designed integration seam. |
| **No billing persistence**       | `defaultNullMembershipProvider` hard-returns `subscriptionStatus: 'none', trialUsed: false`. No plan/subscription/payment/webhook/trial collections exist. Razorpay is entirely absent from `package.json` and `src/`.                          |
| **No member management console** | `/admin/members` does not exist. `AdminShell` navigation lists exactly five entries and renders `Programs CMS`, `Nutrition Guides`, `Subscriptions`, `Payments`, `Pricing` as a static "Phase 2 Modules — Planned" panel.                       |
| **No admin CMS**                 | `/api/v1/admin/programs` and `/api/v1/admin/nutrition` route files exist but are **501 stubs**; no create/update/publish/archive service exists.                                                                                                |
| **No enquiry system**            | No contact/enquiry model, route, or admin view.                                                                                                                                                                                                 |
| **No administrative notes**      | Not modelled.                                                                                                                                                                                                                                   |

---

## 4. Outstanding decisions carried in from Phase 5.2

Verified against `docs/reports/GYMMY_PHASE_5_2_OPEN_DECISIONS_AND_VERIFICATION.md`:

| ID          | Status entering 5.5–5.8                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OD-01       | **Resolved** — member records are `super_admin`-only; regular `admin` gets 403. Already enforced in `AdminService.listUsers`.                                |
| OD-02       | **Resolved** — unverified members cannot enrol in free _or_ paid programmes. Enforced in `EntitlementService`.                                               |
| OD-03       | **Open** — cardless internal trial vs upfront Razorpay mandate. Depends on PV-01.                                                                            |
| OD-04       | **Open** — cancellation timing (`cancelAtPeriodEnd` vs immediate).                                                                                           |
| OD-05       | **Open** — CSV export in 5.7.                                                                                                                                |
| OD-06       | **Open** — hosting topology; cross-origin cookie blocking between `gymmy-beta.vercel.app` and `gymmy-backend.vercel.app`.                                    |
| PV-01…PV-04 | **Unverified** — Razorpay account capabilities, trial mechanics, webhook payload schema, refunds API. Register marks PV-01/02/03/04 as _blocking_ Phase 5.6. |

---

## 5. Implementation dependencies

1. **5.5 before 5.7 Tab 9** — the workout tab needs `workout_logs` to exist.
2. **5.6 before 5.7 Tabs 4, 7, 8** — services/purchases, subscription and payment tabs need persisted billing records; until then they must report _untracked_, never a fabricated status.
3. **5.6 must replace `defaultNullMembershipProvider`** with a database-backed provider, or every entitlement decision stays permanently `free`.
4. **5.6 webhook needs the raw request body.** `createApiHandler` already supports `parseJsonBody: false`, so the webhook route can read `req.text()` itself without weakening the shared pipeline.
5. **5.7 must not embed history in `User`.** Separate collections plus an assembling DTO layer; the existing `activeEnrollmentCount` counter shows the established pattern for denormalised aggregates.
6. **New models must be added to `registeredModels`** or they receive no index guarantee in production.

---

## 6. Database safety position

- Development database: `gymmy_dev` (Atlas). **Never** used by automated tests.
- Tests use `mongodb-memory-server` behind `assertConnectedToTestDatabase()`.
- Existing Super Admin in `gymmy_dev` will not be created, reset, demoted or modified.
- No destructive migration will be run; new indexes are added additively via `createIndexes()`.

---

**Baseline inspection — PASS.** Working tree preserved exactly as found.
