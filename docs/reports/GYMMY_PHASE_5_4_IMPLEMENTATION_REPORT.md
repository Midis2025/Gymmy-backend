# GYMMY — Phase 5.4 Implementation Report

**Project:** GYMMY Unified Next.js Full-Stack Application  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Branch / Base Commit:** `main` @ `7a8f1b5`  
**Reports Directory:** `docs/reports/`

---

## 1. Documentation Reorganisation (Stages 0–1)

- Recorded pre-change Git baseline and workspace state in [`GYMMY_PHASE_5_4_BASELINE_REPORT.md`](./GYMMY_PHASE_5_4_BASELINE_REPORT.md).
- Created `docs/reports/` and relocated all `45` historical and Phase 1–5.3 report/audit/design Markdown files from the repository root without modifying source code or operational files (`AGENTS.md`, `README.md`, configs).
- Updated moved internal Markdown links (`src/...` relative links and `file:///.../GYMMY_*.md` links) and verified **0 broken local links** across the repository in [`GYMMY_DOCUMENTATION_ORGANISATION_REPORT.md`](./GYMMY_DOCUMENTATION_ORGANISATION_REPORT.md).

---

## 2. Database Models, Transaction Helper & Indexes (Stage 5)

- **`src/models/program.model.ts` (`ProgramModel`):** Implemented `programs` schema (`strict: 'throw'`) with `slug` (unique normalized slug `unique_program_slug`), `level`, `environment`, `category`, `accessTier` (`'free' | 'trial_or_paid' | 'paid_only'`), `status` (`'draft' | 'published' | 'archived'`), `weeklyStructure`, and `sessions` with `isFreePreview` + `exercises`, plus compound query indexes.
- **`src/models/nutrition-guide.model.ts` (`NutritionGuideModel`):** Implemented `nutrition_guides` schema (`strict: 'throw'`) with `slug` (`unique_nutrition_guide_slug`), validated `NUTRITION_CATEGORIES`, `accessTier`, `status`, `summary`, `keyTakeaways`, `exampleMeals`, `guidancePoints`, `disclaimer`, and compound query indexes.
- **`src/models/program-enrollment.model.ts` (`ProgramEnrollmentModel`):** Implemented `program_enrollments` schema (`strict: 'throw'`) with immutable `userId` / `programId`, snapshot metadata, `status` (`'active' | 'paused' | 'completed' | 'cancelled' | 'archived'`), partial unique `{ userId: 1, programId: 1 }` where `{ status: 'active' }` (`unique_active_program_enrollment`), and query indexes.
- **`src/models/user.model.ts` & `src/lib/config/models.ts`:** Added `activeEnrollmentCount` (`min: 0`, `max: 3`, stripped from `toJSON` / `toObject` public output) and registered `ProgramModel`, `NutritionGuideModel`, and `ProgramEnrollmentModel` in `registeredModels`.
- **`src/lib/db/transaction.ts` & `src/services/user-account.service.ts`:** Extracted shared `supportsTransactions()` and `runInMongoTransaction()` helper cleanly and updated `UserAccountService.deleteAccount()` to clean up member `ProgramEnrollmentModel` documents and reset `activeEnrollmentCount: 0` inside the deletion flow.

---

## 3. Public Catalogue & Member Dashboard Read APIs (Stages 3–4, 6–7)

- **Shared Helpers & DTOs:**
  - `src/types/api.ts`: Added `ProgramSummaryDto`, `ProgramDetailDto`, `NutritionGuideSummaryDto`, `NutritionGuideDetailDto`, `MemberNutritionSummaryDto`, `ProgramEnrollmentDto`, `ProgramEnrollmentDetailDto`, `MemberActivityItemDto`, and `MemberOverviewDto`.
  - `src/lib/utils/regex.ts`: Extracted shared `escapeRegex()` utility used by `CatalogueService` and `AdminService`.
  - `src/lib/http/cors.ts`: Updated `applyCorsHeaders()` so `Vary` headers (e.g., `Cookie, Authorization`) merge cleanly with `Origin` instead of being overwritten.
- **Public Catalogue APIs (`src/services/catalogue.service.ts`, `src/lib/api-handlers/catalogue.handlers.ts`, `src/lib/validation/catalogue.validation.ts`):**
  - `GET /api/v1/programs` (`optionalAuth: true`) & `GET /api/v1/programs/:slug` (`optionalAuth: true`)
  - `GET /api/v1/nutrition` (`optionalAuth: true`) & `GET /api/v1/nutrition/:slug` (`optionalAuth: true`)
  - Only `'published'` documents are exposed; `'draft'` and `'archived'` items return `404`.
  - Public previews withhold full session exercises (`isFreePreview: false`) and protected nutrition `keyTakeaways` / `exampleMeals` / `guidancePoints` unless server-side `EntitlementService` grants access.
  - Response caching enforces `Cache-Control: public, max-age=60, stale-while-revalidate=30` exclusively for anonymous responses and `Cache-Control: private, no-store` whenever authenticated (`Vary: Cookie, Authorization, Origin`).
- **Member Dashboard, Enrolment & Nutrition APIs (`src/services/member-dashboard.service.ts`, `src/lib/api-handlers/member.handlers.ts`, `src/lib/validation/member.validation.ts`):**
  - `GET /api/v1/member/overview`: Returns verified profile, verification/account status, `EntitlementService` snapshot, real non-fabricated membership summary, real enrolment summaries, published nutrition counts, honest `workoutsSummary` (`available: false, scheduledPhase: 'Phase 5.5'` unless persisted `workout_logs` exist), and owner-scoped `recentActivity`.
  - `GET /api/v1/member/activity`: Paginated user-scoped timeline from persisted enrolment/account activity.
  - `GET /api/v1/member/enrollments`, `POST /api/v1/member/enrollments`, `GET /api/v1/member/enrollments/:enrollmentId`, `PATCH /api/v1/member/enrollments/:enrollmentId`: Owner-scoped enrolment lifecycle management enforcing `OD-02` (unverified members blocked on free & paid), `EntitlementService` tier checks, atomic concurrency-safe max-3 active enrolments cap, historical read-only access for cancelled/completed records, and `AuditLogService` audit trails without Phase 5.5 workout tracking.
  - `GET /api/v1/member/nutrition` & `GET /api/v1/member/nutrition/:slug`: Authenticated member nutrition library and entitlement-gated guide endpoint rejecting unverified (`403 EMAIL_VERIFICATION_REQUIRED`), unentitled (`403 ENTITLEMENT_REQUIRED`), and non-member (`403 FORBIDDEN`) callers.
