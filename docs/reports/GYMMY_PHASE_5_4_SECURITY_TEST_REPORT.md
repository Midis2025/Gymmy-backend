# GYMMY — Phase 5.4 Security & Regression Test Report

**Project:** GYMMY Unified Next.js Full-Stack Application  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Branch / Base Commit:** `main` @ `7a8f1b5`

---

## 1. Execution Summary

- **Full Vitest Command:** `npm test` (`vitest run`) executed on isolated in-memory test databases (`tests/helpers/dbTestEnv.ts`) after the final code/test edit (`task-2220`).
- **Result:** **26 passed (26) test files, 221 passed (221) tests, 0 failed, 0 skipped** (`127.98s`).

---

## 2. Phase 5.4 Test Coverage Breakdown

### 2.1 New Suite: `tests/phase54-catalogue-member-dashboard.security.test.ts` (`7` test blocks)

1. **Public Programmes Filtering, Pagination & Draft/Archive Isolation:**
   - Verified `GET /api/v1/programs` exposes only `status: 'published'` records, enforces pagination bounds (`limit <= 50`), filters (`level`, `environment`, `sortBy`), strips `sessions` / internal fields (`createdByUserId`), sets `Cache-Control: public` + `Vary` headers, returns `404` for `draft` and `archived` slugs, and rejects invalid/unknown query parameters (`400`).
2. **Program Detail Content Separation & Authenticated Cache Switching:**
   - Verified `GET /api/v1/programs/:slug` withholds protected exercise steps/cues (`SECRET_PAID_CUE_DO_NOT_LEAK`) for anonymous visitors (`public` cache) and unverified members (`private, no-store` cache), while unlocking for verified `trialing` members (`private, no-store`).
3. **Nutrition Public Previews & Protected Field Withholding:**
   - Verified `GET /api/v1/nutrition` and `/api/v1/nutrition/:slug` return `404` for drafts, reject invalid categories (`400`), return `'free'` content cleanly, and withhold `keyTakeaways`, `exampleMeals`, and `guidancePoints` (`null` with `contentLocked: true`) for protected guides publicly.
4. **Member Overview, Auth/Role Isolation & Account Status Blocking:**
   - Verified `401` when unauthenticated on `/api/v1/member/overview` and `/api/v1/member/activity`, `403` when accessed by `admin`, honest non-fabricated restricted state (`verificationRequired: true`, `billingAvailable: false`, `workoutsSummary.available: false, scheduledPhase: 'Phase 5.5'`) for pending members, `Cache-Control: private, no-store`, and immediate `403` rejection upon account suspension.
5. **Enrolments (`OD-02`, Entitlement Tiers, IDOR, Concurrency & Historical Access):**
   - Verified unverified members receive `403 EMAIL_VERIFICATION_REQUIRED` for BOTH `'free'` and paid programmes.
   - Verified `.strict()` schema rejection when injecting client `userId`.
   - Verified tier gating (`free` vs `trialing` vs `paid_only`), cross-member IDOR `404` blocking on `GET` and `PATCH /api/v1/member/enrollments/:enrollmentId`, concurrent `Promise.all` max-3 active enrolment enforcement (`3` created, `2` rejected with `409 ENROLLMENT_LIMIT_REACHED`, `activeEnrollmentCount === 3`), slot release on cancellation, and read access to cancelled historical enrolments.
6. **Member Nutrition Entitlement & Parameter Tampering Prevention:**
   - Verified `401` unauthenticated, `400` on tampered query params (`?hasAccess=true`), `403 EMAIL_VERIFICATION_REQUIRED` for unverified members, `403 ENTITLEMENT_REQUIRED` for free/trial-mismatch tiers, `403 FORBIDDEN` for `super_admin` attempting member endpoint bypass, and `200` full access for verified `trialing` / `active_paid` members.
7. **Admin RBAC Separation & Account Deletion Enrolment Cleanup:**
   - Confirmed regular `admin` remains blocked (`403`) from inspecting member accounts on `/api/v1/admin/users/:memberId`, `super_admin` retains `200` access, and `DELETE /api/v1/users/account` removes member `ProgramEnrollmentModel` records and resets `activeEnrollmentCount` to `0`.

### 2.2 Updated Core Model & Index Suites

- `tests/model-indexes.integration.test.ts` (`11` passed): Verified `unique_program_slug`, `unique_nutrition_guide_slug`, and `unique_active_program_enrollment` (partial unique `{ status: 'active' }`) index creation in `createCoreIndexes()`.
- `tests/models.unit.test.ts` (`16` passed): Updated `registeredModels` central registration snapshot to cover `Program`, `NutritionGuide`, and `ProgramEnrollment` alongside all existing Phase 1–5.3 models.
- All Phase 1–5.3 regression suites (`auth.security.test.ts`, `admin.security.test.ts`, `phase42-verification-and-recovery.security.test.ts`, `phase53-member-auth-entitlements.security.test.ts`, `production-cors-auth.security.test.ts`, etc.) passed with 0 failures and 0 relaxed assertions.
