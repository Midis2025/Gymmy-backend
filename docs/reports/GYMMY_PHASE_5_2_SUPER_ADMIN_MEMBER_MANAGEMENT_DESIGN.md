# GYMMY — PHASE 5.2: SUPER ADMIN MEMBER MANAGEMENT & RAZORPAY BOUNDARY DESIGN

**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Exclusive Role Enforcement:** `super_admin` ONLY (server-side RBAC + UI navigation gating)

---

## 1. Super Admin Exclusive Visibility & Admin Boundary Reconciliation

Inspected [`AdminShell.tsx`](file:///C:/Users/pc/Desktop/gymmy-backend/src/components/admin/AdminShell.tsx), [`AdminGuard.tsx`](file:///C:/Users/pc/Desktop/gymmy-backend/src/components/admin/AdminGuard.tsx), [`admin.handlers.ts`](file:///C:/Users/pc/Desktop/gymmy-backend/src/lib/api-handlers/admin.handlers.ts), and [`admin.service.ts`](file:///C:/Users/pc/Desktop/gymmy-backend/src/services/admin.service.ts).

1. **Sidebar & UI Integration (`AdminShell.tsx`):**  
   Add a **`Members`** (`/admin/members`) navigation link rendered **only when `user?.role === 'super_admin'`**. Visiting `/admin/members` or `/admin/members/[memberId]` as a regular `admin` displays an explicit Access Restricted view matching `AdminGuard`, and **zero member API requests are dispatched**.
2. **Backend Enforcement (`allowedRoles: ['super_admin']`):**  
   Every route under `/api/v1/admin/members*` AND sensitive financial/billing admin routes (`/api/v1/admin/{subscriptions,trials,payments,pricing}`) must enforce `allowedRoles: ['super_admin']` at the `createApiHandler` layer—returning **HTTP `403 FORBIDDEN`** to regular `admin` accounts.
3. **Reconciling Existing `/api/v1/admin/users` Boundary (`admin.service.ts`):**  
   Currently, `GET/PATCH /api/v1/admin/users` allows regular `admin` users to query users including `role: 'member'`. To prevent regular `admin` accounts from using `/admin/users` as a backdoor to inspect/modify complete member datasets once Members Management launches:
   - Restrict `/admin/members/*` strictly to `super_admin` for all consolidated member profiles, subscriptions, payments, workouts, enrolments, services, analytics, notes, and audit views.
   - In Phase 5.7, review narrowing `GET /api/v1/admin/users` for regular `admin` (either excluding `role: 'member'` or restricting `admin` exclusively to content/contact workflows per Section 11 Open Decision).

---

## 2. Members Management Information Architecture (`/admin/members` & `/admin/members/[memberId]`)

### 2.1 Overview Analytics Strip (`/admin/members` Top Metrics)

Powered by `GET /api/v1/admin/members/analytics/overview` (`period=7d | 30d | 90d | all`):

- **Identity & Verification Metrics:** Total members (`role: 'member'`), Verified members (`emailVerified: true`), Pending verification / restricted (`accountStatus: 'pending_verification'`), Active (`accountStatus: 'active'`), Suspended (`accountStatus: 'suspended'`), New registrations in selected window.
- **Membership & Trial Metrics:** Active trial members (`status: 'trialing'`), Active paid subscribers (`status: 'active'`), Cancelled subscriptions, Expired subscriptions, Past-due / payment-issue subscriptions.
- **Financial Metrics (Authoritative Ledger — Separated Properly):**
  - Gross captured payment volume (`amountPaise` where `status` in `['succeeded', 'partially_refunded', 'refunded']`).
  - Successful captured count & total (`status: 'succeeded'`).
  - Failed payment count (`status: 'failed'`).
  - Refunded total (`refundedAmountPaise`).
  - Net collected (`capturedPaise - refundedAmountPaise`). _(Explicit invariant: **never** equate active subscription plan price with collected revenue unless backed by captured `payments` rows!)_
- **Engagement Metrics:** Active programme enrolments count, Completed programme sessions & manual workouts in window, Active members (logged workout or session in last 7/30 days) vs inactive members.

### 2.2 Member Directory Table & Filter Architecture (`GET /api/v1/admin/members`)

- **Search (`q`):** Escaped case-insensitive search on `name`, `email`, or exact `ObjectId` string match when valid 24-hex.
- **Filters:**
  - `emailVerified` (`true | false`)
  - `accountStatus` (`active | pending_verification | suspended`)
  - `registeredFrom`, `registeredTo` (ISO date range)
  - `subscriptionStatus` (`none | trialing | active | past_due | cancelled | expired`)
  - `trialStatus` (`never_used | active_trial | trial_ended`)
  - `planCode` (`monthly | quarterly | annual`)
  - `programId` (member holds enrolment in specific program)
  - `paymentStatus` (`has_succeeded | has_failed | no_payments`)
  - `activityWindow` (`active_7d | active_30d | inactive_30d`)
- **Pagination & Sorting:** `page` (1..10000), `limit` (1..100, default 20), `sortBy` (`createdAt | name | lastActiveAt`), `sortOrder` (`asc | desc`).

### 2.3 Consolidated 12-Tab Member Detail View (`/admin/members/[memberId]`)

Assembled cleanly via bounded parallel queries (`Promise.all`) from `GET /api/v1/admin/members/:memberId` plus lazy per-tab pagination endpoints (`enrollments`, `subscriptions`, `payments`, `workouts`, `activity`, `services`, `audit-logs`) so initial page load never runs N+1 queries or loads unbounded arrays:

| Tab                                | Primary Data Source(s)                                                                            | Exact Data Shown (Masked DTO)                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Overview**                    | `users`, active `subscriptions`, `program_enrollments`, latest `workout_logs`, `payments` summary | Identity summary, verification state, current plan/trial badge, active enrolments count, workouts this week, payment health flag, last activity timestamp               |
| **2. Personal Profile**            | `users`                                                                                           | Name, normalized email, `fitnessLevel`, `preferredEnvironment`, `weeklyGoalSessions`, `onboardingCompletedAt`, created/updated dates                                    |
| **3. Registration & Verification** | `users`, `audit_logs`                                                                             | `emailVerified`, `emailVerifiedAt`, `accountStatus`, `pendingEmail` (masked indicator), `emailVerificationSentAt`, registration metadata                                |
| **4. Services & Purchases**        | `member_service_purchases`, `service_catalog`                                                     | Selected/purchased standalone services, `pricePaiseSnapshot`, purchase date, expiry, entitlement status (`[]` cleanly when no standalone add-ons purchased)             |
| **5. Programme Enrolments**        | `program_enrollments`, `programs`                                                                 | Enrolled programs, `status` (`active/paused/completed/cancelled`), `currentWeek`, `completedCount / totalSessionsSnapshot`, last completion timestamp                   |
| **6. Nutrition Access**            | `EntitlementService` + optional `audit_logs`/telemetry                                            | Effective nutrition access tier (`restricted / free_only / trial_or_paid`), accessed guides log if view tracking enabled                                                |
| **7. Subscription & Membership**   | `subscriptions`, `subscription_events`, `trial_consumptions`                                      | Current & historical subscriptions, trial usage record, `planSnapshot`, period dates, `cancelAtPeriodEnd`, timeline of subscription events (masks raw provider secrets) |
| **8. Payment History**             | `payments`                                                                                        | Reference code, provider IDs (`providerPaymentId`, `providerOrderId`), `amountPaise`, `currency: 'INR'`, `status`, `methodSummary`, failure reason, refund totals       |
| **9. Workout & Progress**          | `workout_logs`                                                                                    | Filterable manual vs `program_session` logs, weekly consistency, total/average duration                                                                                 |
| **10. Activity History**           | Combined timeline (`workout_logs`, `program_enrollments`, `subscription_events`)                  | Chronological non-security member journey feed                                                                                                                          |
| **11. Account & Security**         | `users`, `sessions`, `audit_logs`                                                                 | `passwordChangedAt`, `tokenVersion` (count only), active session metadata (masked IP prefix + UA + expiry, zero hashes), security events                                |
| **12. Administrative Notes**       | `admin_notes`                                                                                     | Private `super_admin`-authored timestamped operational notes (never exposed to member or `admin`)                                                                       |

---

## 3. Query Performance & Aggregation Strategy

1. **Directory Filter Execution:**
   - Filters on `users` fields (`q`, `emailVerified`, `accountStatus`, `createdAt`) narrow candidate `_id`s first via indexed `UserModel` queries.
   - Cross-collection filters (`subscriptionStatus`, `programId`, `paymentStatus`, `activityWindow`) query the respective indexed collection (`subscriptions` on `{ status, userId }`, `program_enrollments` on `{ programId, userId }`, etc.) with bounded distinct `userId` projection before applying `$in` + `skip/limit` on `users`. Avoid `$lookup` across full unbounded collections on every keystroke.
2. **Last-Activity Optimization (`lastActiveAt`):**  
   Maintain an indexed optional **`lastActiveAt: Date | null`** (`{ role: 1, lastActiveAt: -1 }`) and **`activeEnrollmentCount: number`** field on `UserModel` updated atomically when a member logs in, completes a session, or logs a workout—enabling O(log N) sorting/filtering on `active_7d / inactive_30d` without scanning `workout_logs` across all users!
3. **Analytics Caching:**  
   `GET /api/v1/admin/members/analytics/overview` runs indexed `countDocuments` and date-bounded `aggregate` (`$match: { status: 'succeeded', capturedAt: { $gte: windowStart } }`) pipelines in parallel, optionally cached in a short-lived (e.g. 30–60s) server cache or rollup document as member scale grows.

---

## 4. Administrative Action Classification & Safeguards

| Action                                                              | Classification                        | Pre-Condition / Safeguard                                                                                                                                                                     | Audit Action Recorded                                                          |
| ------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| View directory, tabs, payments, analytics                           | **Read-Only**                         | `super_admin` + `GET`; explicit masked DTOs                                                                                                                                                   | Optional read audit (`SUPER_ADMIN_MEMBER_VIEWED` on full detail/sensitive tab) |
| Edit member profile (`name`, `fitnessLevel`, `environment`, `goal`) | **Reversible**                        | Validated fields only; cannot alter `role` or `emailVerified` arbitrarily                                                                                                                     | `SUPER_ADMIN_MEMBER_UPDATED`                                                   |
| Add/archive internal admin note                                     | **Reversible**                        | `super_admin` author recorded                                                                                                                                                                 | `SUPER_ADMIN_NOTE_ADDED`                                                       |
| Suspend / Reactivate member account                                 | **Reversible (High Security)**        | Reason required (`min 2` chars); suspension increments `tokenVersion` + revokes all sessions                                                                                                  | `ADMIN_USER_STATUS_UPDATED`                                                    |
| Force revoke all member sessions                                    | **Reversible (Security)**             | Confirmation dialog; increments `tokenVersion` + revokes sessions                                                                                                                             | `SUPER_ADMIN_SESSIONS_REVOKED`                                                 |
| Initiate subscription cancel at provider                            | **Provider-Dependent**                | Calls Razorpay cancel API first -> updates local only after provider ack/webhook; confirmation + reason                                                                                       | `SUPER_ADMIN_SUBSCRIPTION_CANCEL_REQUESTED`                                    |
| Initiate refund on succeeded payment                                | **Irreversible & Provider-Dependent** | Requires confirmation modal + `reason` + validates `refundAmount <= remainingCapturablePaise`; **calls Razorpay Refunds API; marks `refund_pending` until Razorpay confirms/webhook arrives** | `SUPER_ADMIN_REFUND_INITIATED`                                                 |
| Delete member account / Bulk export                                 | **Irreversible / Deferred**           | CSV bulk export **not** implemented in Phase 5.2 (deferred with async audit + rate limit); `super_admin` accounts cannot be deleted via HTTP                                                  | `USER_ACCOUNT_DELETED`                                                         |

---

## 5. Razorpay Provider Boundary Architecture (Website-First, Pending Official Docs Verification)

1. **Provider Abstraction (`PaymentProviderAdapter`):**  
   Core domain logic (`SubscriptionService`, `BillingService`, `EntitlementService`) calls a clean interface (`createCheckout`, `cancelSubscription`, `pauseOrResumeSubscription`, `issueRefund`, `fetchPaymentStatus`, `verifyWebhookSignature`) implemented by `RazorpayAdapter`. This guarantees future Stripe, Apple IAP, or Google Play adapters plug in without rewriting `EntitlementService` or `SubscriptionModel`.
2. **Checkout & Authoritative Verification Flow:**
   - **Never trust frontend Razorpay Checkout success handler (`razorpay_payment_id`) as final settlement proof.**
   - Flow: Server computes `pricePaise` from `PlanModel` -> creates `Payment(status: 'created', referenceCode)` + calls Razorpay Orders/Subscriptions API -> returns `{ orderId / subscriptionId, amountPaise, currency: 'INR', keyIdPublic }` -> client completes Checkout -> client optionally triggers `POST /verify` which verifies Razorpay HMAC signature + queries Razorpay server API, while **signed Razorpay webhooks** (`POST /api/v1/webhooks/payments/razorpay`) serve as authoritative asynchronous state settlement with `{ provider, eventId }` deduplication and reconciliation jobs for missed webhooks.
3. **Secret Hygiene:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` stay strictly server-side (redacted in `LOG_REDACT_PATHS` & `AuditLogModel`; only `keyIdPublic` returned to authenticated checkout session if needed).
