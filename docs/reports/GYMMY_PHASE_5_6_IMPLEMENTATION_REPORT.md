# GYMMY — Phase 5.6 Implementation Report

## Razorpay Membership, Trials & Payments

**Scope:** website-first subscription and billing: plans, trials, checkout, payment
verification, webhooks, renewal, failure, cancellation and refunds.
**Mode:** local development and verification only. No commit, push, merge, deployment or
production change was performed. **No live Razorpay transaction was initiated.**

---

## 1. Verified against the provider's own documentation

Two documentation searches were run against `razorpay.com` before any code was written.
What the implementation relies on, and where it is stated:

| Fact used                                                                                                                                                                                                                                | Source                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `X-Razorpay-Signature` is HMAC-SHA256 over the **raw** request body with the webhook secret; parsing and re-serialising breaks the digest                                                                                                | [Validate and Test Webhooks](https://razorpay.com/docs/webhooks/validate-test)                                                       |
| Constant-time comparison is recommended; `x-razorpay-event-id` is unique per event and is the dedupe key; secret rotation needs the old secret for in-flight retries                                                                     | [About Webhooks](https://razorpay.com/docs/webhooks)                                                                                 |
| Orders take an integer amount in the smallest currency sub-unit (₹299 → 29900); INR minimum is 100 paise                                                                                                                                 | [Create an Order](https://razorpay.com/docs/api/orders/create)                                                                       |
| The checkout callback returns `razorpay_payment_id`, `razorpay_order_id`, `razorpay_signature`; the callback signature is HMAC-SHA256 of `order_id\|payment_id`; skipping server-side verification lets anyone fake a successful payment | [Standard Checkout integration steps](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps) |

No business or legal rule was invented. Plan prices and the trial length were taken from
the Phase 5.2 baseline-locked decisions (₹399 monthly / ₹999 quarterly / ₹3,999 annual,
seven-day trial) and are seeded, not hard-coded into logic.

## 2. New files

| File                                        | Purpose                                                      |
| ------------------------------------------- | ------------------------------------------------------------ |
| `src/models/membership-plan.model.ts`       | `membership_plans`; `amountPaise` integer, min 100           |
| `src/models/subscription.model.ts`          | `subscriptions`; purchase-time plan and price snapshots      |
| `src/models/payment.model.ts`               | `payments`; authoritative payment status and refunds         |
| `src/models/payment-webhook-event.model.ts` | `payment_webhook_events`; replay guard                       |
| `src/models/trial-consumption.model.ts`     | `trial_consumptions`; one trial per member, for ever         |
| `src/lib/billing/razorpay.signature.ts`     | Constant-time HMAC verification                              |
| `src/lib/billing/razorpay.client.ts`        | Minimal REST client over `fetch`                             |
| `src/services/billing.service.ts`           | Plans, trial, checkout, verification, webhooks, cancellation |
| `src/services/membership.provider.ts`       | `DatabaseMembershipProvider` (read-only)                     |
| `src/lib/validation/billing.validation.ts`  | Strict schemas; no client-supplied amount                    |
| `src/lib/api-handlers/billing.handlers.ts`  | `createBillingHandlers` factory                              |
| `scripts/seed-membership-plans.ts`          | Idempotent plan upserts (`npm run db:seed-plans`)            |

Nine routes were added under `/api/v1/membership`, `/api/v1/member/membership`,
`/api/v1/member/payments`, `/api/v1/member/subscriptions` and `/api/v1/webhooks/razorpay`.

No `razorpay` npm dependency was added: the client is `fetch` plus `node:crypto`, which
keeps the serverless bundle small and the trust surface small.

## 3. Money representation

Every amount is an **integer number of paise** with an explicit `INR` currency. The models
carry an integer validator and a 100-paise minimum. Rupee values appear only in formatting.
Plan code, plan name, amount, currency and interval are snapshotted onto the subscription
and payment at purchase time, so a later plan edit cannot rewrite history.

## 4. Payment integrity

| Rule                                         | How it is enforced                                                                                                                                             |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The client never names a price               | `createCheckoutOrderSchema` accepts `planCode` and an idempotency key only; the amount is read from the plan record                                            |
| The provider must agree                      | If the created order echoes a different amount or currency, it is discarded with `502`                                                                         |
| A frontend success is not proof              | `verifyCheckout` requires the HMAC, ownership of the order, **and** a server-side `fetchPayment` confirming `status === 'captured'` with an exact amount match |
| One activation per payment                   | `applyCapturedPayment` claims with `findOneAndUpdate({ _id, status: { $in: ['created','authorized'] } })`, so a webhook/callback race activates once           |
| Replay is refused                            | `unique_provider_webhook_event_id` on `(provider, eventId)`; a duplicate returns `duplicate: true` and HTTP 200 so Razorpay stops retrying                     |
| An invalid signature cannot burn an event id | The signature is verified **before** parsing, and an invalid-signature event is never recorded under the unique id                                             |
| Captured is never downgraded                 | `payment.failed` is applied conditionally on `status: { $in: ['created','authorized'] }`                                                                       |
| Duplicate orders                             | `unique_payment_idempotency_key` on `(userId, idempotencyKey)`; a replay returns the existing order                                                            |
| One trial per member                         | `unique_trial_consumption_per_user`, in its own collection, so it survives subscription deletion or cancellation                                               |
| Refund dedupe                                | Keyed on `providerRefundId`                                                                                                                                    |

Secrets are never logged, echoed or returned. The client logs the provider error **code**
only. There is no administrative route anywhere in the codebase that sets a payment to
`captured`.

## 5. Raw body handling

`createApiHandler` already supported `parseJsonBody: false`, so the webhook handler reads
`await req.text()` itself and verifies the signature over those exact bytes. No shared
pipeline behaviour was changed, and CSRF and Origin enforcement were not weakened for any
other route. The webhook enforces `WEBHOOK_BODY_LIMIT` and answers `413` above it.

## 6. Entitlement integration

`defaultNullMembershipProvider` returned a hard-coded "no membership" state. The member,
workout and catalogue handlers now default to `databaseMembershipProvider`, which reads the
entitling subscription plus the trial record, reports `expired` when a window has closed,
and falls back to the most recent history row so `cancelled` and `expired` remain
distinguishable from `none`. It never writes. The null provider remains as the
`EntitlementService` fallback for unit tests.

## 7. Environment configuration

`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`,
`RAZORPAY_API_BASE_URL`, `RAZORPAY_REQUEST_TIMEOUT_MS`, `MEMBERSHIP_TRIAL_DAYS` and
`WEBHOOK_BODY_LIMIT` were added. Cross-field rules: the three credentials must be set
together; the key secret must differ from every other configured secret; a `rzp_live_` key
is refused outside production. With no credentials configured, billing endpoints answer
`503 PAYMENTS_NOT_CONFIGURED` rather than failing open.

## 8. Provisional decisions and what remains unverified

| Id    | Decision                                                                                                   | Status                                                              |
| ----- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| OD-03 | Trial mechanics: implemented as an internal cardless trial, which needs no Razorpay Subscriptions approval | **Provisional** — documented default, not a confirmed business rule |
| OD-04 | Cancellation timing: trial cancels immediately, a paid period sets `cancelAtPeriodEnd`                     | **Provisional**                                                     |
| PV-01 | Razorpay account capabilities (Subscriptions, refunds)                                                     | **Unverified** — no credentials available                           |
| PV-02 | Trial mechanics as actually offered by the account                                                         | **Unverified**                                                      |
| PV-03 | Live webhook payload schema                                                                                | **Unverified** — implemented against documented shapes              |
| PV-04 | Refunds API behaviour against a live account                                                               | **Unverified**                                                      |

Because no live or test Razorpay credentials were available in this workspace, the
provider integration is exercised only against mocked HTTP responses. **Phase 5.6 is
implementation-complete but externally unverified.** It must not be described as
production-ready until a configured Razorpay test account has exercised a real order,
a real captured payment, a real webhook delivery and a real refund.

## 9. Verification

| Check                                             | Result              |
| ------------------------------------------------- | ------------------- |
| `npx tsc --noEmit`                                | exit 0              |
| `tests/phase56-billing-payments.security.test.ts` | 36 tests, 36 passed |

Verdict: **Phase 5.6 — PASS (implementation and mocked integration); external provider
verification BLOCKED on credentials.**
