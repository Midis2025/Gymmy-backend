# GYMMY — PHASE 5.2: IMPLEMENTATION ROADMAP (PHASES 5.3–5.8 & INTEGRATION)

**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Constraint:** Each phase delivers an independently testable, linted, typechecked, built, and locally verified slice before advancing.

---

## Baseline Sequence & Dependencies

The baseline sequence requested in Section 14D works cleanly once **`EntitlementService` is introduced early (in Phase 5.4)** backed by a clean repository interface so Phase 5.4–5.5 can be tested independently with deterministic mock/seed states before live Razorpay billing lands in Phase 5.6:

### Phase 5.3 — Member Authentication Alignment, Restricted Sessions & Profile Lifecycle

- **Scope:**
  - Update `AuthService.register()` & `login()` to issue **restricted sessions** for `pending_verification` `member` accounts while preserving strict verification blocks for `admin` & `super_admin`.
  - Implement `EntitlementService` core gate (`restricted` vs `active` un-entitled vs entitled) returning structured `403 EMAIL_VERIFICATION_REQUIRED` for blocked actions.
  - Implement `GET /api/v1/auth/sessions` and `DELETE /api/v1/auth/sessions/:sessionId` (replacing `501` stub).
  - Add email-change workflow (`POST /api/v1/users/email-change` + `/email-change/verify`) with `pendingEmail*` fields on `UserModel` + Resend template.
  - Add `mobile` opt-in token transport (JSON tokens + body refresh/logout) alongside existing browser cookies (keeping browser responses token-free).
  - Implement foundational `DELETE /api/v1/users/account` (password check, session revocation, PII erasure, and hook/guard for active subscriptions added in 5.6).
- **Acceptance Criteria:**
  - Unverified members sign up -> reach `/users/profile` & restricted `/member/overview`, but receive `403 EMAIL_VERIFICATION_REQUIRED` on email change / protected endpoints.
  - Existing `super_admin` & `admin` login/verification/recovery tests (`207+`) continue passing 100%.

### Phase 5.4 — Programs, Nutrition Guides & Content Management (Public, Member & Admin)

- **Scope:**
  - Create `ProgramModel`, `ProgramEnrollmentModel`, `NutritionGuideModel` and register them in `models.ts`.
  - Seed/import deterministic initial catalogue matching `gymmy-beta` (8 programs, 6 nutrition guides) via idempotent CLI script.
  - Implement public & entitlement-gated endpoints: `GET /api/v1/programs`, `GET /api/v1/programs/:slug`, `GET /api/v1/nutrition`, `GET /api/v1/nutrition/:slug`.
  - Implement `ProgramEnrollment` APIs (`/api/v1/member/enrollments*`, `complete`, `undo`) enforcing the **transaction-safe 3-active-enrolment limit** and duplicate prevention.
  - Replace `/api/v1/admin/programs` & `/api/v1/admin/nutrition` `501` stubs with full admin CMS CRUD endpoints.
- **Acceptance Criteria:**
  - Concurrent `Promise.all` enrolment attempts cannot create >3 active enrolments or duplicate active program enrolments.
  - Public callers see metadata/previews only; protected content & mutations require verified + active entitlement.

### Phase 5.5 — Workout Tracking, Progress Statistics & Member Dashboard Overview

- **Scope:**
  - Create `WorkoutLogModel` (`source: 'manual' | 'program_session'`) and `ContactEnquiryModel`.
  - Integrate atomic `program_session` `WorkoutLog` sync inside `EnrollmentService.completeSession` / `undoSession`.
  - Implement `GET/POST/PATCH/DELETE /api/v1/member/workouts*` and `GET /api/v1/member/workouts/stats` (separating manual vs program metrics).
  - Implement `GET /api/v1/member/overview`, `/api/v1/member/activity`, `/api/v1/member/progress`, and `POST /api/v1/contact` + admin contact triage.
- **Acceptance Criteria:**
  - Manual logs appear in weekly charts/totals without altering program completion percentages.
  - Cross-member IDOR tests verify Member A cannot read, edit, or delete Member B's workouts or enrolments.

### Phase 5.6 — Membership Plans, 7-Day Trials, Razorpay Billing & Webhooks

- **Prerequisite:** Official Razorpay documentation & merchant account verification ([`GYMMY_PHASE_5_2_OPEN_DECISIONS_AND_VERIFICATION.md`](file:///C:/Users/pc/Desktop/gymmy-backend/docs/reports/GYMMY_PHASE_5_2_OPEN_DECISIONS_AND_VERIFICATION.md)).
- **Scope:**
  - Create `PlanModel`, `TrialConsumptionModel`, `SubscriptionModel`, `SubscriptionEventModel`, `PaymentModel`, `PaymentWebhookEventModel` (and optional `ServiceCatalog`/`MemberServicePurchase` schemas if needed).
  - Implement `PaymentProviderAdapter` + `RazorpayAdapter` using integer paise (`39900`, `99900`, `399900`, `'INR'`).
  - Implement `GET /api/v1/plans`, `POST /api/v1/member/trial` (one-trial-per-member DB lock), `/member/subscription/*`, `/member/payments/*`, and raw-body HMAC `POST /api/v1/webhooks/payments/razorpay`.
  - Connect `EntitlementService` live to `SubscriptionModel` + verify post-cancellation read-only historical access retention and `DELETE /users/account` provider subscription cancellation + financial ledger anonymization.
- **Acceptance Criteria:**
  - Concurrent trial starts allow at most 1 per user (`409 TRIAL_ALREADY_USED` on second).
  - Webhook tests prove unsigned payloads fail `401/403`, duplicate `eventId` is ignored idempotently, and Razorpay amount mismatches fail reconciliation.

### Phase 5.7 — Exclusive Super Admin Members Management & Admin Business Console

- **Scope:**
  - Implement all `/api/v1/admin/members*` routes strictly enforcing `allowedRoles: ['super_admin']` (directory search/multi-filter/sort, 12-section consolidated detail API, paginated sub-resource tabs, analytics overview pipeline, internal notes, safe provider-backed cancel/refund initiation).
  - Replace remaining `/api/v1/admin/{subscriptions,trials,payments,pricing}` `501` stubs restricted to `super_admin`.
  - Build Next.js UI pages inside `src/app/admin/`: `/admin/members`, `/admin/members/[memberId]` (12 tabs), plus Admin CMS/billing pages, gating sidebar visibility cleanly via `user.role === 'super_admin'`.
- **Acceptance Criteria:**
  - Regular `admin` receives `403 FORBIDDEN` across every `/api/v1/admin/members*` and billing endpoint.
  - All analytics figures match authoritative ledger/enrolment DB state and all Super Admin mutations log to `AuditLogModel`.

### Phase 5.8 — End-to-End Security Hardening, Audit & Pre-Integration Gate

- **Scope:**
  - Execute full IDOR, concurrency, RBAC, webhook forgery, log redaction, and regression test suite (`npm test`, `npm run typecheck`, `npm run lint`, `npm run build`).
  - Verify `gymmy_dev` index creation (`npm run db:ensure-indexes`) and complete final local QA report.

### Later — Website (`gymmy-beta`) & Expo Mobile Integration

- Merge or co-locate `gymmy-beta` member frontend routes under unified Next.js origin (or configure custom same-site domain `*.gymmy.in`) to eliminate cross-site cookie blocking.
- Inspect Expo repository, wire `expo-secure-store` + Bearer/refresh flow, and verify Apple/Google billing policy before adding mobile IAP.

---

## Delivery status after Phases 5.5 – 5.8 (30 December 2026)

Local implementation and verification only. Nothing was committed, pushed or deployed.

| Phase   | Planned scope                                      | Delivered                                                                                                                                                 | Divergence from the plan above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **5.5** | Workout tracking & member progress                 | **Complete** — `workout_logs`, manual CRUD, programme-session completion with a unique-index backstop, progress statistics computed from stored documents | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **5.6** | Razorpay membership, trials & payments             | **Implementation complete; external verification blocked**                                                                                                | Models shipped as `MembershipPlan`, `Subscription`, `Payment`, `PaymentWebhookEvent`, `TrialConsumption`. No separate `SubscriptionEventModel`: webhook events are the event ledger, so a second collection would duplicate it. No `ServiceCatalog` / `MemberServicePurchase`: the existing enrolment, subscription and payment records already answer every Phase 5.7 question, so inventing them would have created duplicate collections. The provider client is a minimal `fetch` + `node:crypto` REST client rather than the `razorpay` SDK. Routes are `/api/v1/membership/plans`, `/api/v1/member/membership/*` and `/api/v1/webhooks/razorpay`. |
| **5.7** | Super Admin members management & admin console     | **Complete for members management and the content CMS**                                                                                                   | `/api/v1/admin/programs` and `/api/v1/admin/nutrition` stubs were replaced by a real CMS. The `/api/v1/admin/{subscriptions,trials,payments,pricing}` stubs were **left in place**: no admin-initiated cancel or refund endpoint was built, because initiating a refund is a live financial action against a provider account whose capabilities are unverified (PV-01, PV-04). Admin-side subscription and payment consoles therefore remain planned. Per-member subscription and payment history is fully readable through `/api/v1/admin/members/:memberId/{subscriptions,payments}`.                                                                |
| **5.8** | End-to-end hardening, audit & pre-integration gate | **Complete for the contact system, integration verification and the security audit**                                                                      | The contact/enquiry system was built here, as specified in the Phase 5.5–5.8 master brief. `npm run db:ensure-indexes` was **not** executed: it targets the configured database and the brief restricts this session to local verification, so index coverage was verified instead by `tests/model-indexes.integration.test.ts` against an isolated in-memory database.                                                                                                                                                                                                                                                                                 |

### Still outstanding

1. **Razorpay account verification (PV-01 … PV-04).** Until a configured test account has
   exercised a real order, capture, webhook and refund, the billing integration is verified
   against mocked responses only.
2. **Admin subscription / payment / pricing consoles**, including administrator-initiated
   cancellation and refunds. Blocked on the same account verification.
3. **OD-03 and OD-04** are implemented as provisional defaults and still need an explicit
   business decision.
4. **OD-05 (CSV export)** is not implemented.
5. **OD-06 (hosting topology)** is unchanged; public-website integration is therefore
   unverified.
6. **Outbound email for enquiries** is not implemented and not claimed.
7. **Mobile billing** remains deferred (MV-01, MV-02).
