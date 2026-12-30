# GYMMY — Phase 5.6 Security Test Report

## Razorpay Membership, Trials & Payments

**Test file:** `tests/phase56-billing-payments.security.test.ts`
**Database:** isolated in-memory MongoDB. **No live Razorpay call was made**: every
provider HTTP call is stubbed with `vi.spyOn(globalThis, 'fetch')`, using test-only
credentials (`rzp_test_…`) created inside the test.
**Result:** 36 tests, **36 passed**, 0 failed, 0 skipped.

---

## 1. Coverage by area

| Group                                        | Tests | What is asserted                                                                                                                                                                                                                                     |
| -------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan catalogue and secret containment        | 3     | Plans are public and cacheable; no response, error or log contains a key id, key secret or webhook secret                                                                                                                                            |
| Trial activation                             | 4     | One trial per member; a second attempt is refused; the trial record survives cancellation; a trial does not create a paid subscription                                                                                                               |
| Checkout amount integrity and idempotency    | 4     | The amount comes from the plan; a client-supplied amount is rejected; a provider amount mismatch aborts with 502; an idempotency-key replay returns the existing order                                                                               |
| Checkout verification                        | 5     | A wrong signature is refused; another member's order is refused; a provider status other than `captured` is refused; an amount mismatch is refused; a verified capture activates exactly once                                                        |
| Webhook authenticity, replay and idempotency | 8     | An invalid signature is rejected and not recorded; a replayed event id returns `duplicate: true` with HTTP 200; a captured payment is not downgraded by a later `payment.failed`; refunds dedupe on the provider refund id; an oversized body is 413 |
| Entitlement integration                      | 2     | A captured payment moves the member to `active_paid`; an expired window reports `expired`                                                                                                                                                            |
| Access control and data isolation            | 5     | 401 unauthenticated, 403 for non-member roles, no cross-member payment or subscription reads                                                                                                                                                         |
| Financial record protection                  | 4     | No route marks a payment captured; immutable fields reject modification; status transitions are conditional                                                                                                                                          |
| Unconfigured provider                        | 1     | With no credentials, checkout answers `503 PAYMENTS_NOT_CONFIGURED` rather than failing open                                                                                                                                                         |

## 2. Specific findings

- **A frontend success response is never authoritative.** The verification test posts a
  correctly signed callback while the stubbed `fetchPayment` reports `authorized` rather
  than `captured`; the request is refused and no subscription is activated.
- **Replay cannot burn a legitimate event id.** An event delivered with a bad signature is
  rejected _before_ parsing, and the test confirms the same event id is still accepted when
  later delivered with a valid signature.
- **Amount manipulation is blocked at two points.** The request schema has no amount field,
  and the created order is compared against the plan record before being returned.
- **No secret leaks.** Each response body, error envelope and captured log line is searched
  for the test key id, key secret and webhook secret.

## 3. What these tests do not establish

They do not establish that Razorpay behaves as documented. Every provider response is a
stub. The following remain **unverified** and are recorded as such in the implementation
report: live order creation (PV-01), live trial mechanics (PV-02), live webhook payload
shape (PV-03) and live refund behaviour (PV-04).

Verdict: **Phase 5.6 security tests — PASS against mocked provider behaviour; live
provider verification outstanding.**
