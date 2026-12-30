# GYMMY — PHASE 5.2: DATABASE SCHEMA DESIGN

**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Database Engine:** MongoDB Atlas (Mongoose `9.13.7`, `strict: 'throw'` on schemas, `autoIndex: false` in production)  
**Target Dev Database:** `gymmy_dev`

---

## 1. Existing Core Collections Reused (No Duplication)

All 6 collections registered in [`src/lib/config/models.ts`](file:///C:/Users/pc/Desktop/gymmy-backend/src/lib/config/models.ts) are reused directly:

| Collection           | Model                  | Role in Member Platform & Minimal Safe Extensions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`              | `UserModel`            | Root member/admin identity. **Keep existing embedded profile fields** (`fitnessLevel`, `preferredEnvironment`, `weeklyGoalSessions`) rather than duplicating a `member_profiles` collection. **Phase 5.3 extensions implemented:** `pendingEmail?: string \| null`, `pendingEmailTokenHash?: string \| null` (`select: false`, partial unique `{ $type: 'string' }`), `pendingEmailExpiresAt?: Date \| null`, `pendingEmailSentAt?: Date \| null`, `deletedAt?: Date \| null`, `anonymizedAt?: Date \| null`, and `accountStatus` `'deleted'` tombstone state (`activeEnrollmentCount` and `lastActiveAt` remain deferred to Phases 5.4–5.5). |
| `sessions`           | `SessionModel`         | Reused unchanged for cookie and mobile refresh sessions (`revokedAt`, `familyId`, TTL expiry).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `refresh_recoveries` | `RefreshRecoveryModel` | Reused unchanged for AEAD idempotent refresh crash recovery.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `audit_logs`         | `AuditLogModel`        | Reused unchanged as the single **immutable** security, admin, billing, and Super Admin action audit log (extend `FORBIDDEN_AUDIT_METADATA_KEYS` for payment signatures/provider tokens).                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `admin_invitations`  | `AdminInvitationModel` | Reused unchanged for Super Admin invitation onboarding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `rate_limits`        | `RateLimitModel`       | Reused unchanged for distributed MongoDB rate limiting across auth, trials, checkouts, workouts, contact, and Super Admin routes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

> **Why no separate `member_profiles` or `activity_logs` collections?**  
> Profile fields already live on `UserModel` (`src/models/user.model.ts`) and are returned in `toUserPublicDto`; splitting them into `member_profiles` creates redundant 1:1 joins on `/auth/me` and `/users/profile`. Similarly, `audit_logs` already provides tamper-resistant audit history, while user-facing workout/program activity feeds are assembled directly from indexed `workout_logs`, `program_enrollments`, and `subscriptions` queries.

---

## 2. New Domain Collections Specification

All financial monetary fields use **integer INR paise (`amountPaise` / `pricePaise`)** with explicit `currency: 'INR'`. All member-owned documents carry `userId: Types.ObjectId` referencing `users._id` and enforce `{ _id, userId: auth.userId }` ownership predicates.

---

### 2.1 `programs` (`ProgramModel`)

- **Purpose:** Authoritative catalogue of workout programs managed by administrators and exposed via public preview or entitled full-content APIs.
- **Fields:**
  - `_id: Types.ObjectId`
  - `slug: string` (required, lowercase URL slug, trimmed, 3–100)
  - `title: string` (required, 3–140)
  - `summary: string` (required, public overview description, max 1000)
  - `category: string` (required, e.g., `Strength`, `Mobility`, `Conditioning`, `Hypertrophy`)
  - `tags: string[]` (max 15 tags)
  - `level: 'Beginner' | 'Intermediate' | 'Advanced'` (required)
  - `environment: 'Gym' | 'Home' | 'Hybrid'` (required)
  - `durationWeeks: number` (int 1–52)
  - `sessionsPerWeek: number` (int 1–7)
  - `sessionLengthMinutes: number` (int 5–180)
  - `equipment: string[]` (max 30)
  - `whoItIsFor: string[]`, `highlights: string[]`, `safetyNote: string`
  - `weeklyStructure: Array<{ weekNumber: number; theme: string; summary: string }>`
  - `sessions: Array<{ sessionKey: string; weekNumber: number; orderInWeek: number; title: string; category: string; estimatedMinutes: number; isFreePreview: boolean; exercises: Array<{ name: string; sets: string; reps: string; restSeconds: number; coachingCue?: string }> }>`
  - `accessTier: 'free' | 'trial_or_paid' | 'paid_only'` (required, default `'trial_or_paid'`)
  - `status: 'draft' | 'published' | 'archived'` (required, default `'draft'`)
  - `sortOrder: number` (default `0`)
  - `createdByUserId: Types.ObjectId` (ref `User`)
  - `publishedAt: Date | null`, `createdAt: Date`, `updatedAt: Date`
- **Relationships:** Authored by `User` (`admin`/`super_admin`); referenced by `program_enrollments.programId` and `workout_logs.programId`.
- **Indexes:**
  - Unique: `{ slug: 1 }` (`unique_program_slug`)
  - Query: `{ status: 1, sortOrder: 1, level: 1, category: 1 }`, `{ status: 1, accessTier: 1 }`
- **Deletion / Retention:** **Never hard-deleted** once any `program_enrollments` reference exists; admins archive via `status: 'archived'` so historical member progress remains intact.
- **Visibility & Analytics:** Visitors/unverified members see `summary`, metadata, `weeklyStructure` overview, and `sessions` where `isFreePreview: true` (when `accessTier !== 'free'`). Contributes to total/published program analytics.

---

### 2.2 `program_enrollments` (`ProgramEnrollmentModel`)

- **Purpose:** Tracks a member's active, paused, completed, or cancelled programme enrolments and per-session progress without embedding unbounded history in `users`.
- **Fields:**
  - `_id: Types.ObjectId`
  - `userId: Types.ObjectId` (required, ref `User`, immutable)
  - `programId: Types.ObjectId` (required, ref `Program`, immutable)
  - `programSlugSnapshot: string`, `programTitleSnapshot: string`, `totalSessionsSnapshot: number` (int >= 1)
  - `status: 'active' | 'paused' | 'completed' | 'cancelled' | 'archived'` (required, default `'active'`)
  - `currentWeek: number` (int >= 1)
  - `completedSessionKeys: string[]` _(or subdocs `Array<{ sessionKey: string; completedAt: Date; workoutLogId: Types.ObjectId }>` capped reasonably by `totalSessionsSnapshot`, e.g., <= 366)_
  - `completedCount: number` (int >= 0, kept synced with `completedSessionKeys.length`)
  - `lastSessionCompletedAt: Date | null`
  - `startedAt: Date`, `pausedAt: Date | null`, `completedAt: Date | null`, `cancelledAt: Date | null`
  - `createdAt: Date`, `updatedAt: Date`
- **Indexes:**
  - Unique Partial (prevents duplicate active enrolment in same program): `{ userId: 1, programId: 1 }` with `partialFilterExpression: { status: 'active' }` (`unique_active_program_enrollment`)
  - Query: `{ userId: 1, status: 1, updatedAt: -1 }`, `{ programId: 1, status: 1 }`
- **3-Active-Enrolment Concurrency Strategy:**
  1. Execute `POST /member/enrollments` inside a **MongoDB multi-document transaction** (`session.withTransaction`): lock/increment an atomic `activeEnrollmentCount` field (or use a dedicated `enrollmentSlots` / transaction-isolated `countDocuments({ userId, status: 'active' }, { session })` + optimistic/conditional `$lt: 3` check on `User` document: `UserModel.findOneAndUpdate({ _id: userId, activeEnrollmentCount: { $lt: 3 } }, { $inc: { activeEnrollmentCount: 1 } }, { session })`).
  2. Combining an atomic `activeEnrollmentCount` guard (`{ $lt: 3 }`) on `users` inside a MongoDB replica-set transaction guarantees that two concurrent `Promise.all` enrolment requests serialize on the `User` document write lock in WiredTiger—strictly impossible to exceed `3`, even across separate serverless containers!
  3. On `status` transitions out of `'active'` (`paused`, `completed`, `cancelled`, `archived`), atomically decrement `activeEnrollmentCount` (`$gt: 0`) inside the same transaction.
  4. Duplicate active enrolment for the same `(userId, programId)` is simultaneously blocked by `unique_active_program_enrollment`.
- **Ownership & Retention:** Owned strictly by `userId` (`{ _id, userId }`). Preserved read-only when subscription cancels/expires (Decision 3.4); deleted/anonymized upon member account deletion. Contributes to Super Admin active/completed enrolment metrics.

---

### 2.3 `nutrition_guides` (`NutritionGuideModel`)

- **Purpose:** Structured nutritional educational guides displayed on `/nutrition` and `/dashboard/nutrition`.
- **Fields:**
  - `_id: Types.ObjectId`
  - `slug: string` (required, lowercase slug)
  - `title: string` (required, 3–140)
  - `category: 'Balanced Meal Guides' | 'Vegetarian Ideas' | 'Non-Vegetarian Ideas' | 'Nutrition Education' | 'Healthy Habits' | 'Hydration Guidance'`
  - `readTimeMinutes: number` (int 1–60)
  - `summary: string` (public teaser, max 1000)
  - `keyTakeaways: string[]` (protected unless `accessTier: 'free'`)
  - `exampleMeals: Array<{ mealTime: string; title: string; description: string }>` (protected)
  - `guidancePoints: string[]` (protected)
  - `disclaimer: string`
  - `accessTier: 'free' | 'trial_or_paid' | 'paid_only'` (default `'trial_or_paid'`)
  - `status: 'draft' | 'published' | 'archived'` (default `'draft'`)
  - `createdByUserId: Types.ObjectId`, `publishedAt: Date | null`, `createdAt: Date`, `updatedAt: Date`
- **Indexes:** Unique `{ slug: 1 }`; query `{ status: 1, category: 1, publishedAt: -1 }`.
- **Access & Privacy:** Public callers see `summary`, `title`, `category`, `readTimeMinutes`, `disclaimer`; full `keyTakeaways`, `exampleMeals`, `guidancePoints` return only when `EntitlementService.canAccessProtectedNutrition === true`. Super Admin detail tracks `nutritionAccessCount` / recent guide views if view-event logging is enabled cleanly via `member_activity_events` or `AuditLog` (note: do not store bloated view arrays on guide docs).

---

### 2.4 `workout_logs` (`WorkoutLogModel`)

- **Purpose:** Stores every individual workout entry while strictly separating **manual logs** from **program-session completions** (Decision 3.5).
- **Fields:**
  - `_id: Types.ObjectId`
  - `userId: Types.ObjectId` (required, ref `User`, immutable)
  - `source: 'manual' | 'program_session'` (required, server-assigned)
  - `programId: Types.ObjectId | null` (set only when `source === 'program_session'`)
  - `enrollmentId: Types.ObjectId | null` (set only when `source === 'program_session'`)
  - `programSessionKey: string | null` (set only when `source === 'program_session'`)
  - `title: string` (2–120)
  - `category: 'Strength' | 'Mobility' | 'Conditioning' | 'Cardio' | 'Other'`
  - `durationMinutes: number` (int 1–600)
  - `performedAt: Date` (required, validated within reasonable past/present window)
  - `notes: string | null` (max 500)
  - `createdAt: Date`, `updatedAt: Date`
- **Indexes:**
  - Unique Partial (prevents duplicate program-session workout log on retry/race): `{ userId: 1, enrollmentId: 1, programSessionKey: 1 }` where `partialFilterExpression: { source: 'program_session', enrollmentId: { $type: 'objectId' }, programSessionKey: { $type: 'string' } }`
  - Query: `{ userId: 1, performedAt: -1 }`, `{ userId: 1, source: 1, performedAt: -1 }`, `{ performedAt: -1 }` (for period engagement counts)
- **Statistics Rule:** `GET /member/workouts/stats` aggregates by `source`, returning separate `manualWorkoutsCount`, `programSessionsCount`, `weeklySeries[]` (with `manualMinutes`/`manualSessions` vs `programMinutes`/`programSessions`), and `trainingMix[]`. Deleting a `manual` log never modifies `program_enrollments`; undoing a program session atomically removes its linked `program_session` log in a transaction.

---

### 2.5 `plans` (`PlanModel`)

- **Purpose:** Server-authoritative membership plan pricing and Razorpay plan mapping (enables `/admin/pricing` management by `super_admin` and prevents client price tampering).
- **Fields:**
  - `_id: Types.ObjectId`
  - `code: 'monthly' | 'quarterly' | 'annual'` (unique)
  - `name: string` (`Monthly`, `Quarterly`, `Annual`)
  - `durationMonths: 1 | 3 | 12`
  - `trialDays: number` (default `7`, min `0`)
  - `pricePaise: number` (int >= 100: `39900`, `99900`, `399900`)
  - `currency: 'INR'`
  - `featured: boolean`
  - `features: string[]`
  - `razorpayPlanId: string | null` (configured for live Razorpay recurring mode, nullable pending verification)
  - `isActive: boolean` (default `true`)
  - `updatedByUserId: Types.ObjectId | null`, `createdAt: Date`, `updatedAt: Date`
- **Indexes:** Unique `{ code: 1 }`; `{ isActive: 1, durationMonths: 1 }`.

---

### 2.6 `trial_consumptions` (`TrialConsumptionModel`)

- **Purpose:** Immutable database backstop enforcing **strictly one 7-day free trial per member lifetime** even if subscriptions are cancelled, expired, or retried concurrently.
- **Fields:**
  - `_id: Types.ObjectId`
  - `userId: Types.ObjectId` (required, unique, ref `User`)
  - `subscriptionId: Types.ObjectId` (required, ref `Subscription`)
  - `planCodeAtTrial: 'monthly' | 'quarterly' | 'annual'`
  - `consumedAt: Date`, `trialEndsAt: Date`
- **Indexes:** Unique `{ userId: 1 }` (`unique_trial_per_member`).
- **Retention:** Retained across subscription cancellations; on account deletion, either retained as hashed `userEmailHash` anti-abuse marker _(if privacy policy allows — verify Decision #12)_ or removed cleanly per policy.

---

### 2.7 `subscriptions` (`SubscriptionModel`)

- **Purpose:** Member subscription lifecycle & entitlement authority decoupled from provider-specific webhooks via normalized internal states.
- **Fields:**
  - `_id: Types.ObjectId`
  - `userId: Types.ObjectId` (required, ref `User`, immutable)
  - `planCode: 'monthly' | 'quarterly' | 'annual'` (required)
  - `planSnapshot: { name: string; pricePaise: number; currency: 'INR'; durationMonths: number; trialDays: number }` _(preserves price at purchase time!)_
  - `provider: 'trial_internal' | 'razorpay' | 'stripe' | 'apple_iap' | 'google_play'` (website initial targets: `'trial_internal'` or `'razorpay'`)
  - `providerCustomerId: string | null`, `providerSubscriptionId: string | null`
  - `status: 'created' | 'trialing' | 'active' | 'past_due' | 'paused' | 'cancelled' | 'expired'`
  - `trialStartsAt: Date | null`, `trialEndsAt: Date | null`
  - `currentPeriodStart: Date | null`, `currentPeriodEnd: Date | null`
  - `cancelAtPeriodEnd: boolean` (default `false`)
  - `cancelledAt: Date | null`, `cancelReason: string | null`, `endedAt: Date | null`
  - `createdAt: Date`, `updatedAt: Date`
- **Indexes:**
  - Unique Partial (prevents two concurrent active/trialing subscriptions for one user): `{ userId: 1 }` with `partialFilterExpression: { status: { $in: ['trialing', 'active', 'past_due'] } }` (`unique_active_subscription_per_user`)
  - Unique Sparse: `{ provider: 1, providerSubscriptionId: 1 }` (where `providerSubscriptionId` is string)
  - Query: `{ userId: 1, createdAt: -1 }`, `{ status: 1, trialEndsAt: 1 }`, `{ status: 1, currentPeriodEnd: 1 }`

---

### 2.8 `subscription_events` (`SubscriptionEventModel`)

- **Purpose:** Append-only timeline of subscription transitions (`trial_started`, `activated`, `renewed`, `payment_failed`, `cancel_requested`, `cancelled`, `resumed`, `plan_changed`, `expired`) for Super Admin detail timelines and debugging without bloating `subscriptions`.
- **Fields:** `subscriptionId`, `userId`, `eventType`, `previousStatus`, `nextStatus`, `source` (`'member' | 'webhook' | 'reconciliation' | 'super_admin' | 'system'`), `providerEventId?`, `metadata` (safe/redacted), `createdAt`.
- **Indexes:** `{ subscriptionId: 1, createdAt: -1 }`, `{ userId: 1, createdAt: -1 }`.

---

### 2.9 `payments` (`PaymentModel`)

- **Purpose:** Immutable financial transaction ledger storing exact integer paise amounts, provider references, and receipt/refund metadata.
- **Fields:**
  - `_id: Types.ObjectId`
  - `userId: Types.ObjectId | null` _(nullable ONLY after post-deletion PII anonymization! Otherwise required `ObjectId`)_
  - `anonymizedAccountRef: string | null` _(hashed legal reference populated only if user account deleted)_
  - `subscriptionId: Types.ObjectId | null` (ref `Subscription`)
  - `servicePurchaseId: Types.ObjectId | null` (ref `MemberServicePurchase`, if standalone service added later)
  - `planCode: 'monthly' | 'quarterly' | 'annual' | null`
  - `purpose: 'subscription_initial' | 'subscription_renewal' | 'plan_upgrade' | 'service_purchase'`
  - `referenceCode: string` (unique, e.g., `GYM-PAY-20261230-...`)
  - `provider: 'razorpay'`
  - `providerOrderId: string | null`, `providerPaymentId: string | null`, `providerRefundId: string | null`, `providerInvoiceId: string | null`
  - `amountPaise: number` (int >= 0)
  - `refundedAmountPaise: number` (int >= 0, `<= amountPaise`, default `0`)
  - `currency: 'INR'`
  - `status: 'created' | 'pending' | 'succeeded' | 'failed' | 'refund_pending' | 'partially_refunded' | 'refunded'`
  - `methodSummary: string | null` (sanitized non-sensitive display string e.g. `'UPI'`, `'Card ••••4242'`)
  - `failureCode: string | null`, `failureDescriptionSafe: string | null`
  - `capturedAt: Date | null`, `refundedAt: Date | null`, `createdAt: Date`, `updatedAt: Date`
- **Indexes:**
  - Unique: `{ referenceCode: 1 }`
  - Unique Partial: `{ provider: 1, providerPaymentId: 1 }` (`{ providerPaymentId: { $type: 'string' } }`), `{ provider: 1, providerOrderId: 1 }` (`{ providerOrderId: { $type: 'string' } }`)
  - Query: `{ userId: 1, createdAt: -1 }`, `{ status: 1, capturedAt: -1 }`, `{ createdAt: -1 }`
- **Immutability & Retention:** Prevent `deleteOne`/`deleteMany` via Mongoose pre-hooks (same strict pattern as `AuditLogModel`). On member account deletion, strip/null `userId` (moving link to non-identifying `anonymizedAccountRef`) so financial tax totals stay intact without retaining name/email PII.

---

### 2.10 `payment_webhook_events` (`PaymentWebhookEventModel`)

- **Purpose:** Atomic idempotency and signature-verification audit table for Razorpay webhooks.
- **Fields:**
  - `_id: Types.ObjectId`
  - `provider: 'razorpay'`
  - `eventId: string` (`x-razorpay-event-id` header or deterministic `sha256` fallback verified per Razorpay spec)
  - `eventType: string` (`subscription.charged`, `payment.captured`, `payment.failed`, `refund.processed`, etc.)
  - `signatureVerified: boolean` (required)
  - `payloadHash: string` (SHA-256 hex of raw wire bytes)
  - `processingStatus: 'processing' | 'processed' | 'ignored_duplicate' | 'failed'`
  - `relatedSubscriptionId: Types.ObjectId | null`, `relatedPaymentId: Types.ObjectId | null`
  - `errorCode: string | null`, `processedAt: Date | null`, `expiresAt: Date` (retention TTL e.g. 180d)
  - `createdAt: Date`, `updatedAt: Date`
- **Indexes:**
  - Unique: `{ provider: 1, eventId: 1 }` (`unique_provider_webhook_event`)
  - TTL: `{ expiresAt: 1 }` (`expireAfterSeconds: 0`)
  - Query: `{ processingStatus: 1, createdAt: -1 }`

---

### 2.11 `service_catalog` & `member_service_purchases` (Extensible Purchase Readiness)

- **Requirement Note:** Currently `gymmy-beta` only sells the 3 recurring plans (`Monthly ₹399`, `Quarterly ₹999`, `Annual ₹3,999`) + 7-day trial; no standalone PT/one-time services exist yet. To fulfill the architecture requirement _"Do not assume that all services are subscription-based"_ without inventing live products, `service_catalog` & `member_service_purchases` define the exact reserved schema boundaries if standalone services are added:
  - `service_catalog`: `{ slug, title, serviceType: 'one_time' | 'recurring_addon', pricePaise, currency: 'INR', durationDays: number | null, grantsEntitlementCode: string, status: 'draft' | 'published' | 'archived' }`
  - `member_service_purchases`: `{ userId, serviceId, paymentId, serviceTitleSnapshot, purchaseTypeSnapshot, pricePaiseSnapshot, currency: 'INR', status: 'pending' | 'active' | 'expired' | 'cancelled' | 'refunded', purchasedAt, expiresAt: Date | null, entitlementCode }`
  - **Indexes:** `{ userId: 1, status: 1, purchasedAt: -1 }`, `{ userId: 1, entitlementCode: 1 }`. Always stores `pricePaiseSnapshot` at purchase time rather than referencing live catalog price.

---

### 2.12 `admin_notes` (`AdminNoteModel`)

- **Purpose:** Super Admin internal administrative notes per member (Section 3.10 Tab 12).
- **Fields:** `{ _id, memberUserId (ref User), authorUserId (ref User), authorRole: 'super_admin', note (1–2000 chars), isDeleted: boolean, createdAt, updatedAt }`
- **Indexes:** `{ memberUserId: 1, createdAt: -1 }`. Never exposed to members or regular `admin` accounts.

---

### 2.13 `contact_enquiries` (`ContactEnquiryModel`)

- **Purpose:** Persistent storage for `/contact` form submissions (`FRONTEND_INTEGRATION_AUDIT.md`: `name`, `email`, `topic`, `message`).
- **Fields:** `{ _id, userId?: Types.ObjectId | null, name, email, topic ('General question' | 'Workout programs' | 'Nutrition guides' | 'Subscription and trial' | 'Something else'), message (10–2000 chars), status ('new' | 'in_review' | 'resolved' | 'spam'), ipHash, assignedAdminId?: Types.ObjectId | null, resolvedAt?: Date | null, createdAt, updatedAt }`
- **Indexes:** `{ status: 1, createdAt: -1 }`, `{ email: 1, createdAt: -1 }`.
