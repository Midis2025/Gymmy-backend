# GYMMY — Phase 5.4 Architecture & API Design

**Project:** GYMMY Unified Next.js Full-Stack Application  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Branch / Base Commit:** `main` @ `7a8f1b5`  
**Phase:** Phase 5.4 — Public Catalogue & Member Dashboard Read APIs

---

## 1. Discovery Summary & Architectural Alignment

Inspected the existing codebase (`src/models/`, `src/services/`, `src/lib/http/`, `src/lib/config/models.ts`, `src/app/api/v1/`) against Phase 5.2–5.3 blueprints in `docs/reports/`:

- **Reused Infrastructure:**
  - Request security pipeline: [`createApiHandler`](../../src/lib/http/handler.ts) (CORS/Origin validation, double-submit CSRF, bounded JSON parsing, distributed fail-closed rate limiting, `authenticateRequest`, `assertHasRole`, standardized `ApiSuccessResponse` / `ApiErrorResponse` envelopes with `X-Request-Id`).
  - Identity & Session Eligibility: [`UserModel`](../../src/models/user.model.ts) + [`assertSessionAccountEligible`](../../src/lib/http/security.ts) (supports restricted `member` sessions while blocking `suspended`/`deleted` accounts and unverified admins).
  - Central Entitlement Authority: [`EntitlementService`](../../src/services/entitlement.service.ts) backed by pluggable `MembershipStateProvider` (defaulting safely to `none` without fabricating trials or subscriptions). Enforces `OD-02` (unverified members blocked on both free and paid programmes and protected nutrition) and prevents admin privilege bypass (`403 FORBIDDEN`).
  - Audit Logging & Registration Registry: [`AuditLogService`](../../src/services/audit-log.service.ts) and [`registeredModels`](../../src/lib/config/models.ts).
- **Source Scope Limitation:**
  - The local `gymmy-beta` member frontend repository is not present on disk. Product capabilities are grounded exclusively in [`FRONTEND_INTEGRATION_AUDIT.md`](./FRONTEND_INTEGRATION_AUDIT.md) and the Phase 5.2 design contracts. No synthetic workout exercises, meal recipes, trials, or Razorpay payments are fabricated.
- **Explicit Phase Exclusions:**
  - **Phase 5.5 (`workout_logs` CRUD & session completion/undo):** Explicitly deferred. `overview` returns an explicit unimplemented state for workouts (`available: false, scheduledPhase: 'Phase 5.5'`) unless real persisted records exist in a `workout_logs` collection.
  - **Phase 5.6 (Razorpay billing, plans, trials, payments):** Explicitly deferred. `Subscription`, `Payment`, and `TrialConsumption` collections are NOT created in Phase 5.4; `overview` derives membership strictly from `EntitlementService` + non-intrusive read-only checks.
  - **Admin CMS Stubs (`/api/v1/admin/programs`, `/api/v1/admin/nutrition`):** Preserved as `501 NOT_IMPLEMENTED` per existing regression tests (`tests/admin.security.test.ts`).

---

## 2. Database & Model Design (`src/models/` & `src/lib/config/models.ts`)

All new models enable `strict: 'throw'` and `timestamps: true`, register in `src/lib/config/models.ts`, and expose explicit DTO mappers instead of raw Mongoose documents:

### 2.1 `ProgramModel` (`programs`)

- **Fields:** `slug` (lowercase unique), `title`, `summary`, `category`, `tags[]`, `level` (`'Beginner' | 'Intermediate' | 'Advanced'`), `environment` (`'Gym' | 'Home' | 'Hybrid'`), `durationWeeks`, `sessionsPerWeek`, `sessionLengthMinutes`, `equipment[]`, `whoItIsFor[]`, `highlights[]`, `safetyNote`, `weeklyStructure[]`, `sessions[]` (each with `sessionKey`, `weekNumber`, `orderInWeek`, `title`, `category`, `estimatedMinutes`, `isFreePreview`, `exercises[]`), `accessTier` (`'free' | 'trial_or_paid' | 'paid_only'`), `status` (`'draft' | 'published' | 'archived'`), `sortOrder`, `createdByUserId`, `publishedAt`.
- **Indexes:**
  - `unique_program_slug`: `{ slug: 1 }` unique
  - `{ status: 1, sortOrder: 1, level: 1, category: 1 }`
  - `{ status: 1, environment: 1, sortOrder: 1 }`
  - `{ status: 1, accessTier: 1 }`

### 2.2 `NutritionGuideModel` (`nutrition_guides`)

- **Fields:** `slug` (lowercase unique), `title`, `category` (`'Balanced Meal Guides' | 'Vegetarian Ideas' | 'Non-Vegetarian Ideas' | 'Nutrition Education' | 'Healthy Habits' | 'Hydration Guidance'`), `readTimeMinutes`, `summary`, `keyTakeaways[]`, `exampleMeals[]`, `guidancePoints[]`, `disclaimer`, `accessTier` (`'free' | 'trial_or_paid' | 'paid_only'`), `status` (`'draft' | 'published' | 'archived'`), `sortOrder`, `createdByUserId`, `publishedAt`.
- **Indexes:**
  - `unique_nutrition_guide_slug`: `{ slug: 1 }` unique
  - `{ status: 1, sortOrder: 1, category: 1 }`
  - `{ status: 1, accessTier: 1, publishedAt: -1 }`

### 2.3 `ProgramEnrollmentModel` (`program_enrollments`) & `UserModel.activeEnrollmentCount`

- **User Field:** Add `activeEnrollmentCount: { type: Number, default: 0, min: 0, max: 3 }` on `UserModel` (stripped by `stripSensitiveUserFields()` so internal counters are never leaked).
- **Enrollment Fields:** `userId` (immutable ref `User`), `programId` (immutable ref `Program`), snapshots (`programSlugSnapshot`, `programTitleSnapshot`, `programLevelSnapshot`, `programCategorySnapshot`, `programEnvironmentSnapshot`, `accessTierSnapshot`, `totalSessionsSnapshot`), `status` (`'active' | 'paused' | 'completed' | 'cancelled' | 'archived'`), `currentWeek`, `completedSessionKeys[]`, `completedCount`, `lastSessionCompletedAt`, `startedAt`, `pausedAt`, `completedAt`, `cancelledAt`.
- **Indexes:**
  - `unique_active_program_enrollment`: `{ userId: 1, programId: 1 }` unique with `partialFilterExpression: { status: 'active' }`
  - `{ userId: 1, status: 1, updatedAt: -1 }`
  - `{ programId: 1, status: 1 }`
- **3-Active-Enrolment Concurrency Invariant:**
  - `POST /api/v1/member/enrollments` and `PATCH` (`paused -> active`) execute an atomic conditional update on `UserModel` (`{ _id: userId, activeEnrollmentCount: { $lt: 3 } }`, `$inc: { activeEnrollmentCount: 1 }`) inside a MongoDB replica-set transaction (or compensating decrement if enrolment write fails in non-replica-set contexts). Enrolments are also cleaned up cleanly during `UserAccountService.deleteAccount()`.

---

## 3. Public & Member API Endpoints (`/api/v1`)

### 3.1 Public Catalogue APIs (`optionalAuth: true`)

| Method & Path                 | Behaviour & Security Separation                                                                                                                                                                                                                                                                                                                                                                                                                             | Caching Policy                                                                                                                                          |
| :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/programs`        | Lists `status: 'published'` programmes only; validates `q`, `level`, `category`, `environment`, `accessTier`, `sortBy` (`sortOrder \| publishedAt \| title \| durationWeeks`), `sortOrder`, `page`, `limit` (`max 50`). Never returns draft/archived items or locked full session exercises.                                                                                                                                                                | `Cache-Control: public, max-age=60, stale-while-revalidate=30` when anonymous; `private, no-store` when `auth !== null`; `Vary: Cookie, Authorization`. |
| `GET /api/v1/programs/:slug`  | Returns published program only (`404 PROGRAM_NOT_FOUND` for draft/archived/missing). Separates public metadata & `isFreePreview: true` preview sessions from full exercise routines (`contentLocked: true` unless `accessTier === 'free'` OR `EntitlementService.checkProgramEnrollment` passes, OR for unentitled callers full exercise steps are withheld and `exercisesLocked` indicator returned). Also includes `myActiveEnrollment` if authenticated. | Same strict anonymous-only public caching; `private, no-store` if authenticated.                                                                        |
| `GET /api/v1/nutrition`       | Lists `status: 'published'` nutrition guides (`title`, `slug`, `category`, `readTimeMinutes`, `summary`, `accessTier`, `disclaimer`) with `category`, `accessTier`, `q`, `sortBy`, `sortOrder`, `page`, `limit` (`max 50`). Excludes protected `keyTakeaways`, `exampleMeals`, `guidancePoints`.                                                                                                                                                            | Same anonymous-only public caching; `private, no-store` if authenticated.                                                                               |
| `GET /api/v1/nutrition/:slug` | Returns published guide only (`404 GUIDE_NOT_FOUND` for draft/archived/missing). Returns full protected content ONLY when `accessTier === 'free'` OR `EntitlementService.checkNutritionAccess` allows the verified entitled member. Otherwise returns preview (`summary` + `disclaimer`) with `contentLocked: true` and `lockReason`.                                                                                                                       | Same anonymous-only public caching; `private, no-store` if authenticated.                                                                               |

### 3.2 Authenticated Member Dashboard & Enrolment APIs (`requireAuth: true`, `allowedRoles: ['member']`)

All endpoints below reject unauthenticated requests (`401`), extract identity exclusively from `auth.userId` (no client `userId` accepted), block `suspended`/`deleted` users, reject non-member roles on member-only operations (`403 FORBIDDEN`), and return `Cache-Control: private, no-store`.

| Method & Path                                    | Behaviour & Entitlement Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| :----------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/member/overview`                    | Restricted + verified members allowed. Returns real `profile`, `verification` (`emailVerified`, `accountStatus`), server `entitlement`, `membership` summary (honest state via `EntitlementService`; no fabricated trials/plans), `programsSummary` (`activeCount`, `maxActiveAllowed: 3`, `completedCount`, `pausedCount`, `cancelledCount`, `activeEnrollments[]`), `nutritionSummary` (`publishedCount`, `freeCount`, `protectedCount`, `canAccessProtectedContent`), `workoutsSummary` (`{ available: false, scheduledPhase: 'Phase 5.5', totalWorkouts: 0 }` unless persisted `workout_logs` exist), and `recentActivity` from persisted member records/audit logs. |
| `GET /api/v1/member/activity`                    | Restricted + verified members allowed. Paginated (`page`, `limit <= 50`) user-owned activity derived strictly from `program_enrollments` and owner-scoped `audit_logs` (`actorUserId: auth.userId` / safe mapped actions, stripping internal fields/IPs).                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/v1/member/enrollments`                 | Lists member's own `program_enrollments` (`status`: `active \| paused \| completed \| cancelled \| archived \| all`, paginated `page`, `limit <= 50`), plus `activeCount` and `maxActiveAllowed: 3`. Historical cancelled/completed enrolments remain accessible.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /api/v1/member/enrollments`                | Requires **verified member** + entitlement check (`OD-02`: unverified blocked `403 EMAIL_VERIFICATION_REQUIRED` for BOTH `'free'` and paid programs; verified without paid entitlement blocked `403 ENTITLEMENT_REQUIRED` on paid tiers). Rejects unpublished/archived programs (`404`). Atomically enforces duplicate prevention + max `3` active enrolments (`409 ENROLLMENT_LIMIT_REACHED` / `409 ALREADY_ENROLLED`). Records `MEMBER_PROGRAM_ENROLLED` audit log.                                                                                                                                                                                                    |
| `GET /api/v1/member/enrollments/:enrollmentId`   | Owner-scoped (`{ _id: enrollmentId, userId: auth.userId }`; `404` on cross-member IDOR). Returns enrolment details, real progress metadata (no workout session completion mutations), and safe programme preview (`full` programme metadata only when presently entitled; `isProgramDeleted` flag if program doc was archived).                                                                                                                                                                                                                                                                                                                                          |
| `PATCH /api/v1/member/enrollments/:enrollmentId` | Owner-scoped status transitions (`active`, `paused`, `cancelled`). Resuming `paused -> active` re-checks verification, programme entitlement, and the max `3` active cap inside a transaction. Pausing/cancelling decrements `activeEnrollmentCount` atomically and preserves historical record.                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/v1/member/nutrition`                   | Authenticated member view of published nutrition guides (`category`, `q`, `page`, `limit <= 50`), annotated with server-computed `hasFullAccess` and `lockReason` per guide based on `EntitlementService` (never trusting query/client parameters).                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET /api/v1/member/nutrition/:slug`             | Strict member nutrition content endpoint (`404` if draft/archived/missing). For `'free'` guides, allows verified & restricted authenticated members (or enforce verified? Let's check: Stage 4.3 says "Unverified members must remain blocked from protected nutrition content"; `'free'` guides are public previews, whereas `'trial_or_paid'` / `'paid_only'` guides enforce `EntitlementService.checkNutritionAccess`, returning `403 EMAIL_VERIFICATION_REQUIRED` for unverified members and `403 ENTITLEMENT_REQUIRED` / `403 SUBSCRIPTION_INACTIVE` for unentitled members!).                                                                                      |

---

## 4. Rate Limiting & Abuse Controls

- Public catalogue endpoints apply bounded pagination (`limit <= 50`), sanitized regex escaping (`escapeRegex`), explicit allowlisted sort fields, and `PUBLIC_CATALOG_RATE_LIMIT` (`120 / 15m` per IP via `enforceRateLimit`).
- Member mutations (`POST/PATCH /api/v1/member/enrollments*`) enforce CSRF protection, strict Zod schemas (`.strict()`), IP rate limiting (`60 / 15m`), and immutable audit logging.
