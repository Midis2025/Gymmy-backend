# GYMMY — Phase 6.1 Billing and Subscription Administration Report

**Date:** 30 December 2026
**Status:** Implemented and locally tested. Provider integration is **mocked**, not verified.

---

## 1. What was built

Four endpoints that previously returned HTTP 501 were replaced with working
implementations, and eleven routes now exist under `/api/v1/admin`.

| Method | Route                                  | Purpose                                         |
| ------ | -------------------------------------- | ----------------------------------------------- |
| GET    | `/admin/pricing`                       | Plan directory                                  |
| POST   | `/admin/pricing`                       | Create a plan                                   |
| GET    | `/admin/pricing/:planId`               | Plan detail                                     |
| PATCH  | `/admin/pricing/:planId`               | Edit a plan                                     |
| PATCH  | `/admin/pricing/:planId/status`        | Activate / deactivate                           |
| GET    | `/admin/subscriptions`                 | Subscription directory, search, filters, paging |
| GET    | `/admin/subscriptions/:subscriptionId` | Subscription detail with member history         |
| GET    | `/admin/payments`                      | Payment directory                               |
| GET    | `/admin/payments/:paymentId`           | Payment detail with refund history              |
| GET    | `/admin/refunds`                       | Refund directory                                |
| POST   | `/admin/refunds`                       | Request a refund                                |
| PATCH  | `/admin/refunds/:refundId`             | Advance a refund through the provider           |
| GET    | `/admin/trials`                        | Trial consumption                               |
| GET    | `/admin/billing/analytics`             | Billing analytics                               |

New modules: `src/lib/validation/billing-admin.validation.ts`,
`src/services/refund.provider.ts`, `src/services/billing-admin.service.ts`,
`src/lib/api-handlers/billing-admin.handlers.ts`, `src/models/refund-request.model.ts`.
UI: `src/components/admin/BillingShared.tsx`, `/admin/billing`, `/admin/subscriptions`,
`/admin/payments`.

## 2. Financial integrity

The governing rule, enforced structurally rather than by convention:

> **An administrator may describe and request, never assert.**

- There is no route, anywhere in the application, that sets a payment to `captured`.
  Phase 6.6 proves this by attempting `PATCH`, `POST` and `DELETE` against
  `/admin/payments/:id` and receiving 404 from the catch-all each time, with the stored
  payment unchanged.
- Every amount is an integer in paise. No endpoint accepts or emits a rupee float.
- A client-submitted `status`, `providerRefundId` or `providerConfirmedAt` on a refund
  request is rejected by the strict schema with `VALIDATION_ERROR`, not ignored.
- A refund is refused unless the payment is `captured` or `partially_refunded` **and** has
  a verified provider signature (`PAYMENT_NOT_VERIFIED`), and unless the amount fits the
  remaining refundable balance (`REFUND_AMOUNT_EXCEEDS_PAYMENT`).
- Historical pricing is preserved: a payment carries `planCodeSnapshot` and
  `planNameSnapshot`, so editing a plan never rewrites what a member was charged.

## 3. Idempotency and replay

- `unique_payment_idempotency_key` and `unique_refund_idempotency_key` make a replayed
  request a database-level no-op.
- `unique_open_refund_per_payment` permits exactly one open refund per payment. Under three
  concurrent requests with different keys, one returns 201 and two return 409
  `REFUND_ALREADY_IN_PROGRESS` (Phase 6.6 test).
- A replay of the **same** key returns the original refund row, not a verdict on the state
  that the first attempt produced. The service resolves idempotency before refundability
  precisely so that a legitimate retry is not answered with `PAYMENT_NOT_REFUNDABLE`.

## 4. Authorization

Every route above is Super Admin only. A regular administrator receives 403 at the RBAC
stage, before the handler runs — verified exhaustively in Phase 6.6 across all 30 Phase 6
endpoints.

## 5. Provider status — read this before claiming readiness

| Claim                                   | Status                       |
| --------------------------------------- | ---------------------------- |
| Refund provider abstraction implemented | **Implemented**              |
| Refund workflow logic                   | **Locally tested**           |
| Razorpay refund dispatch                | **Mocked**                   |
| Razorpay credentials exercised          | **Blocked** — none available |
| Production payment readiness            | **Not claimed**              |

`RazorpayRefundProvider` reports `isConfigured: false` without credentials and refuses every
dispatch with `PROVIDER_NOT_CONFIGURED`. It never simulates success: a local environment
must not be able to produce a record that says money was returned.

## 6. Verification

| Check                                                   | Result           |
| ------------------------------------------------------- | ---------------- |
| `tests/phase61-billing-administration.security.test.ts` | **34 / 34 pass** |

**Phase 6.1 — PASS (provider integration mocked).**
