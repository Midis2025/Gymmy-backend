# GYMMY — PHASE 5.2: OPEN DECISIONS & VERIFICATION REGISTER

**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`

---

## 1. Already-Approved Product Decisions (Baseline Locked)

1. **Registration & Verification:** Restricted authenticated member session on signup; trial/checkout/paid content blocked until verified; `admin`/`super_admin` never bypass verification.
2. **Program & Nutrition Access:** Public metadata/previews; full routines/protected guides require active trial or paid entitlement enforced server-side.
3. **Concurrent Enrolments:** Maximum `3` `'active'` enrolments per member, concurrency-safe; no duplicates per program; progress preserved.
4. **Post-Cancellation Progress:** Retained read-only; new protected mutations blocked until resubscribed.
5. **Workout Statistics:** Manual workouts and program-session completions kept strictly separate in DB and stats.
6. **Email Change:** Requires authentication + identity confirmation + verification of new email before replacing.
7. **Account Deletion:** Identity confirmation + provider recurring cancellation + session revocation + PII anonymization/deletion + legal financial ledger retention + audit log.
8. **Payment Provider:** Razorpay (website-first, integer paise INR, server-verified webhooks).
9. **Mobile Billing:** Deferred outside Phase 5.2–5.7; domain decoupled from Razorpay.
10. **Super Admin Members Management:** Exclusive `super_admin` directory, 12-tab detail view, analytics, service/purchase tracking, and audited operations.

---

## 2. Remaining Sub-Decisions Requiring Owner Confirmation

| ID        | Decision Question                                                                                                                                                               | Alternatives & Implications                                                                                                                                                                                                                                                                                                                                                                 | Blocks               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| **OD-01** | **Can regular `admin` accounts still read/suspend `member` accounts via existing `/api/v1/admin/users/*`?**                                                                     | **RESOLVED (Phase 5.2 Remediation):** Backend & Admin UI updated so `/api/v1/admin/users/*` rejects `member` record reads/edits/status changes from regular `admin` with `403 FORBIDDEN`; member management is reserved strictly to `super_admin`.                                                                                                                                          | Resolved (Phase 5.3) |
| **OD-02** | **Should free-tier programmes (`accessTier: 'free'`, if any) be enrollable by unverified restricted members or only verified members?**                                         | **RESOLVED (Phase 5.2 Remediation):** Enforced centrally in `EntitlementService`. Unverified restricted members may access basic dashboard/profile, personal manual workout logs, session management, and public previews, but **cannot enrol in free or paid programmes**, start trials, checkout, view protected nutrition, or initiate email change (`403 EMAIL_VERIFICATION_REQUIRED`). | Resolved (Phase 5.3) |
| **OD-03** | **Should 7-day free trial require Razorpay mandate/card authorization upfront, or start cardless internally?**                                                                  | Cardless `trial_internal` reduces friction & launches faster, even before Razorpay recurring e-mandates are approved; upfront Razorpay mandate auto-converts at ₹399/₹999/₹3,999 after 7 days. **Depends directly on Razorpay account verification (`PV-01`).**                                                                                                                             | Phase 5.6            |
| **OD-04** | **Subscription cancellation timing: end-of-period (`cancelAtPeriodEnd: true`) vs immediate?**                                                                                   | Standard SaaS sets `cancelAtPeriodEnd: true` during paid periods (keeping remaining paid days active) and immediate/end-of-trial during trials. Needs explicit confirmation before Razorpay cancel integration.                                                                                                                                                                             | Phase 5.6            |
| **OD-05** | **CSV / Member data export:** Does `super_admin` need CSV exports in Phase 5.7, or keep UI view-only initially?                                                                 | Prompt specifies _"Do not implement exports in Phase 5.2"_. Confirm if deferred to Phase 5.8+ or skipped.                                                                                                                                                                                                                                                                                   | Phase 5.7            |
| **OD-06** | **Website hosting topology (`gymmy-beta.vercel.app` vs `gymmy-backend.vercel.app`):** Merge member frontend into `gymmy-backend` vs purchase custom root domain (`*.gymmy.in`)? | Required before Phase 5.7 website integration due to browser third-party cookie blocking across `*.vercel.app` origins.                                                                                                                                                                                                                                                                     | Website Integration  |

---

## 3. Technical Assumptions

1. **MongoDB Atlas Replica-Set Availability:** Phase 5.4 (3-enrolment limit) and Phase 5.6 (trial/payment atomicity) assume MongoDB Atlas M0+ replica-set transactions are active in dev (`gymmy_dev`) and production, matching `MongoMemoryReplSet` in Vitest.
2. **Last-Activity Denormalization:** Adding `lastActiveAt` and `activeEnrollmentCount` onto `UserModel` stays within MongoDB's 16MB document limit cleanly (fixed-size scalar fields, zero unbounded arrays).
3. **Hardcoded `gymmy_dev` badge:** `AdminShell.tsx` line 183 displays `Database: gymmy_dev`; should read safe environment metadata or `NODE_ENV` indicator cleanly before production UI release.

---

## 4. Official Provider, Legal & Mobile Platform Verification Register (Unverified — Do Not Implement Against Assumptions)

### 4.1 Razorpay Verification Items

| ID        | What Must Be Verified                                                                                                                                                                              | Official Source to Consult                                                         | Architecture Decision Affected                                                          | Blocks Implementation?     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------- |
| **PV-01** | Whether the merchant Razorpay account has **Razorpay Subscriptions / UPI AutoPay / e-Mandates** enabled, and exact minimum/maximum amount & interval rules for `₹399/mo`, `₹999/3mo`, `₹3,999/yr`. | Razorpay Subscriptions & UPI AutoPay Official Docs + Merchant Dashboard KYC status | `SubscriptionModel` recurring billing vs Order-based renewal (`checkout` endpoint mode) | **Yes (Blocks Phase 5.6)** |
| **PV-02** | Exact Razorpay 7-day trial behavior (`start_at` / `total_count` / ₹5 auth hold vs instant debit) and plan-upgrade/proration API support (`PATCH /subscriptions/:id`).                              | Razorpay Subscriptions API Reference                                               | `/member/trial`, `/subscription/checkout`, `/subscription/change-plan`                  | **Yes (Blocks Phase 5.6)** |
| **PV-03** | Exact webhook payload schema, `X-Razorpay-Signature` HMAC-SHA256 verification header, `X-Razorpay-Event-Id` deduplication guarantee, and retry schedule.                                           | Razorpay Webhooks Official Docs                                                    | `POST /api/v1/webhooks/payments/razorpay` & `PaymentWebhookEventModel`                  | **Yes (Blocks Phase 5.6)** |
| **PV-04** | Exact Refunds API (`instant` vs `normal`), partial refund limits, webhook events (`refund.processed` / `refund.failed`), and Orders/Payments reconciliation query APIs.                            | Razorpay Refunds & Orders API Reference                                            | `/admin/members/:memberId/payments/:paymentId/refund` & reconciliation job              | **Yes (Blocks Phase 5.6)** |

### 4.2 Legal & Accounting Verification Items

| ID        | What Must Be Verified                                                                                                                                                                                   | Source                                                                    | Architecture Decision Affected                                         | Blocks Implementation?                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **LV-01** | Statutory Indian GST / tax invoice & accounting retention period for captured/refunded `payments` and `subscription` ledger records, and validity of anonymizing `userId` while keeping invoice totals. | Qualified legal counsel & Chartered Accountant (India tax/GST + DPDP Act) | `DELETE /api/v1/users/account` anonymization scope & retention horizon | **Yes (Blocks financial-retention completion in Phase 5.6/5.7)** |
| **LV-02** | Privacy policy & Terms of Service text for `/register`, `/checkout`, trial auto-renewal disclosure (RBI recurring e-mandate notice requirements), and `/contact`.                                       | Legal counsel + RBI recurring payment guidelines                          | Frontend copy & consent timestamps stored on signup/checkout           | **Yes (Before live public payments)**                            |

### 4.3 Mobile Platform Policy Verification Items (Deferred)

| ID        | What Must Be Verified                                                                                                                                                                                | Official Source                                                                   | Architecture Decision Affected                                                    | Blocks Implementation?                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **MV-01** | Whether digital fitness programmes & nutrition subscriptions sold/consumed inside iOS/Android Expo apps must use Apple In-App Purchase / Google Play Billing vs reader/external-purchase exceptions. | Apple App Store Review Guidelines (§3.1.1 / §3.1.3) & Google Play Payments Policy | Mobile purchase UX (`apple_iap`/`google_play` adapters vs web-only billing check) | **Yes (Blocks future Mobile Billing phase; NOT Phase 5.2–5.7)** |
| **MV-02** | Expo SDK version, navigation architecture, and `expo-secure-store` usage inside the actual Expo codebase.                                                                                            | Expo mobile source repository (currently unavailable)                             | Mobile `login`/`refresh`/`logout` client integration contract                     | **Yes (Blocks Phase 5.8 mobile integration)**                   |

---

## 5. Status after Phases 5.5 – 5.8 (local implementation complete, 30 December 2026)

This section records only what changed. Nothing above was deleted or rewritten.

### 5.1 Open decisions

| ID        | Status after Phase 5.8                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **OD-01** | Resolved (Phase 5.2 remediation). Re-enforced in Phase 5.7: every `/api/v1/admin/members/*` endpoint is `super_admin` only, in the handler factory and again in the service.                                                                                                                                                                                                                                             |
| **OD-02** | Resolved (Phase 5.2 remediation). Unchanged.                                                                                                                                                                                                                                                                                                                                                                             |
| **OD-03** | **Implemented as a provisional default, not resolved.** Phase 5.6 ships the cardless internal trial (`kind: 'trial_internal'`), which needs no Razorpay Subscriptions approval and is therefore not blocked by PV-01. If the business chooses the upfront-mandate trial instead, `BillingService.startTrial` and the trial record are the only code paths that change. **Still requires an explicit business decision.** |
| **OD-04** | **Implemented as a provisional default, not resolved.** A trial cancels immediately; a paid period sets `cancelAtPeriodEnd: true` and keeps the remaining paid days. **Still requires explicit confirmation** before the Razorpay cancel integration is exercised live.                                                                                                                                                  |
| **OD-05** | **Not implemented.** Phase 5.7 ships the Members Management UI as view-and-triage only. No CSV or member-data export exists on any endpoint. The decision is still open.                                                                                                                                                                                                                                                 |
| **OD-06** | **Unchanged and still open.** The public site remains a separate deployment (`gymmy-beta.vercel.app`) whose source is not in this workspace, so Phase 5.8 verified the admin UI and the typed client functions but **did not** verify public-website integration.                                                                                                                                                        |

### 5.2 Razorpay verification register

PV-01, PV-02, PV-03 and PV-04 all remain **UNVERIFIED**. No live or test Razorpay
credentials were available in this workspace, and **no live transaction was initiated**.

What Phase 5.6 did instead, and what it therefore does and does not establish:

- The documented behaviour was read from Razorpay's own published documentation before any
  code was written — raw-body HMAC-SHA256 webhook signatures, `x-razorpay-event-id`
  uniqueness, integer paise amounts with a 100-paise INR minimum, and the
  `order_id|payment_id` checkout-callback signature. The sources are cited in
  `GYMMY_PHASE_5_6_IMPLEMENTATION_REPORT.md`.
- The implementation is exercised end to end against **mocked** provider HTTP responses
  (36 passing assertions).
- This establishes that GYMMY handles the documented contract correctly. It does **not**
  establish that the merchant account offers Subscriptions or UPI AutoPay (PV-01), how a
  trial actually behaves on that account (PV-02), that the live webhook payload matches the
  documented shape (PV-03), or how refunds behave live (PV-04).

**Phase 5.6 must not be described as production-ready** until a configured Razorpay test
account has exercised a real order, a real captured payment, a real webhook delivery and a
real refund.

### 5.3 Legal items

LV-01 and LV-02 remain **UNVERIFIED**. No retention horizon, anonymisation scope, GST
invoice rule or consent text was invented. Financial records are deliberately kept rather
than deleted — payment, subscription, trial-consumption and webhook-event records are never
removed by any code path, and `payment_webhook_events` deliberately carries **no** TTL — so
whatever retention period counsel sets can still be satisfied.

### 5.4 Mobile items

MV-01 and MV-02 remain **UNVERIFIED and deferred**. Mobile billing is not implemented and
is not referenced by any shipped endpoint.

### 5.5 Technical assumptions

- The replica-set transaction assumption still holds: the in-memory test database runs
  `MongoMemoryReplSet`, and the concurrency-critical paths additionally carry partial unique
  indexes as database-level backstops, so they do not depend on transactions alone.
- The hardcoded `Database: gymmy_dev` badge noted in §3.3 was already replaced by the
  runtime-context badge and is no longer an issue.

### 5.6 Newly recorded gaps (Phases 5.5 – 5.8)

| Gap                                                        | Status                                                                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Outbound email for enquiries                               | Not implemented. The admin screen states that replies are sent from the team mailbox; no auto-reply or notification exists. |
| Last-login tracking                                        | Not implemented. Reported as `lastLoginTracked: false` rather than guessed.                                                 |
| Registration source                                        | Not tracked. Reported as `registrationSourceTracked: false`.                                                                |
| Nutrition guide read events                                | Not tracked. Entitlement is reported; consumption is never claimed.                                                         |
| Programme page views / service selection without enrolment | Not tracked. Listed in `untrackedConcepts` on the member services surface.                                                  |
