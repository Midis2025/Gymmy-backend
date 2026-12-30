# GYMMY — Phase 5.8 Final Security Audit Report

**Scope:** every attack surface introduced or touched by Phases 5.5 – 5.8, audited against
the actual code and verified by executed tests.
**Databases:** isolated in-memory MongoDB only. No development or production database was
contacted at any point.
**Mode:** local verification only. Nothing was committed, pushed, merged or deployed.

---

## 1. Audit matrix

Each row names where the control lives and the test that proves it. "Suite" refers to the
Phase number of the test file that carries the assertion.

| #   | Risk                                | Control                                                                                                             | Verified                                                                                                                                                                                    | Result   |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | Authentication bypass               | Pipeline stage 8; no handler trusts a body-supplied identity                                                        | 5.8 audit: eight authenticated surfaces return 401 with no cookie and 401 with a forged token                                                                                               | **PASS** |
| 2   | RBAC bypass                         | `allowedRoles` in the handler factory **and** `assertSuperAdmin` / `assertAdmin` in the service                     | 5.7: a regular admin gets 403 on all 11 member endpoints; 5.8 audit: 403 on Super Admin surfaces                                                                                            | **PASS** |
| 3   | Member IDOR                         | Every member query filters on `{ _id, userId }`; a miss is 404                                                      | 5.5 and 5.8 audit: read, update and delete of another member's workout all 404; the stored document is unchanged                                                                            | **PASS** |
| 4   | Cross-member data access            | Lists are scoped to `auth.userId`; admin reads are role-gated                                                       | 5.6: no cross-member payment or subscription reads; 5.8 audit: Alice's list contains none of Bob's records                                                                                  | **PASS** |
| 5   | Entitlement bypass                  | `EntitlementService` + `DatabaseMembershipProvider`                                                                 | 5.8 audit: a free member gets 403 on a `paid_only` guide and its content is absent from the response; a cancelled subscription reports `canAccessPaidPrograms: false`                       | **PASS** |
| 6   | Session revocation                  | `tokenVersion` and session records checked on every request                                                         | 5.8 audit: after `logout-all`, the same access cookie yields 401                                                                                                                            | **PASS** |
| 7   | Refresh token rotation              | One-time refresh with reuse detection                                                                               | 5.8 audit: replaying the original refresh cookie after a successful refresh is refused                                                                                                      | **PASS** |
| 8   | Email verification gate             | `EntitlementService` restricts an unverified account                                                                | Phase 5.2/5.4 suites (pre-existing, re-run and passing)                                                                                                                                     | **PASS** |
| 9   | Account deletion / suspension       | Account state checked on every member surface                                                                       | 5.5 and 5.8 audit: a suspended account is refused on overview, workouts and progress                                                                                                        | **PASS** |
| 10  | Payment tampering                   | Amount read from the plan record; order echo compared; `.strict()` schema with no amount field                      | 5.6: a client-supplied amount is rejected; a provider mismatch aborts with 502                                                                                                              | **PASS** |
| 11  | Webhook replay                      | `unique_provider_webhook_event_id` on `(provider, eventId)`                                                         | 5.6: a replayed event returns `duplicate: true` with HTTP 200 and changes nothing                                                                                                           | **PASS** |
| 12  | Webhook signature validation        | HMAC-SHA256 over the **raw** body, constant-time compare, verified before parsing                                   | 5.6: an invalid signature is rejected and is not recorded under the event id; 5.8 audit: an unsigned webhook is refused                                                                     | **PASS** |
| 13  | Duplicate payment processing        | Conditional `findOneAndUpdate` claim on `status ∈ {created, authorized}`                                            | 5.6: a webhook/callback race activates exactly once                                                                                                                                         | **PASS** |
| 14  | Subscription race conditions        | `unique_active_subscription_per_user` partial unique index                                                          | 5.6 and the index integration test                                                                                                                                                          | **PASS** |
| 15  | Trial abuse                         | `unique_trial_consumption_per_user` in its own collection, surviving cancellation                                   | 5.6: a second trial is refused; the record survives cancelling the subscription                                                                                                             | **PASS** |
| 16  | Admin privilege escalation          | `updateAdminMemberSchema` rejects `role`, `accountStatus`, `emailVerified`, `email`, `passwordHash`, `tokenVersion` | 5.7: each is a 400 and the stored role and email are unchanged                                                                                                                              | **PASS** |
| 17  | Fabricated financial state          | No route anywhere writes a payment or subscription status administratively                                          | 5.7 and 5.8 audit: four `PATCH` attempts across admin and member surfaces all resolve to 404 and the payment stays `created`                                                                | **PASS** |
| 18  | Data leakage                        | DTOs omit hashes and tokens                                                                                         | 5.7 and 5.8 audit: five response bodies searched for `passwordHash`, `argon2`, `tokenHash`, `verificationToken`, `refreshTokenHash`, `rzp_test`, `rzp_live`, `KEY_SECRET`, `WEBHOOK_SECRET` | **PASS** |
| 19  | Cache isolation                     | `Cache-Control: private, no-store` and `Vary: Cookie, Authorization` on every authenticated response                | 5.8 audit: six member and admin endpoints asserted; 5.7 and 5.8 assert the same on their own surfaces                                                                                       | **PASS** |
| 20  | Rate-limit bypass                   | Per-IP limits on every write and on public submission                                                               | 5.8: a burst of contact submissions is 429'd                                                                                                                                                | **PASS** |
| 21  | Invalid input                       | `.strict()` Zod schemas throughout                                                                                  | 5.7 and 5.8 audit: unknown query parameters are 400, not ignored; malformed ids are 400; unknown ids are 404                                                                                | **PASS** |
| 22  | MongoDB transaction / write failure | Conditional claims with explicit rollback                                                                           | 5.5: a failed workout write rolls back the enrolment claim (`$pull` + `$inc -1`)                                                                                                            | **PASS** |
| 23  | Spam and abuse of the public form   | Honeypot, link heuristic, duplicate window, IP burst, rate limit                                                    | 5.8: each signal asserted; a flagged submission receives an identical receipt                                                                                                               | **PASS** |
| 24  | Complaint suppression               | Reclassifying as spam is `super_admin` only                                                                         | 5.8: a regular admin's attempt is 403 and the status stays `open`                                                                                                                           | **PASS** |
| 25  | Submission record tampering         | Administrative update cannot touch what the submitter sent                                                          | 5.8: seven field attempts each 400; email and message unchanged                                                                                                                             | **PASS** |

## 2. Regular expression and injection surfaces

Every free-text search path (`member-management.service.ts`, `catalogue-admin.service.ts`,
`enquiry.service.ts`) passes user input through `escapeRegex` before constructing a
`RegExp`, so a crafted search term cannot become a pattern. Query objects are built from
validated, enumerated values; no user string reaches an operator position.

## 3. Query bounding

| Surface                | Bound                                                                        |
| ---------------------- | ---------------------------------------------------------------------------- |
| Member workouts        | `limit` ≤ 50                                                                 |
| Progress window        | ≤ 52 weeks                                                                   |
| Admin member directory | `limit` ≤ 100; related-id filters capped at 5000 with `400 FILTER_TOO_BROAD` |
| Admin sub-resources    | `limit` ≤ 100                                                                |
| Enquiry queue          | `limit` ≤ 100                                                                |
| Webhook body           | `WEBHOOK_BODY_LIMIT`, `413` above it                                         |
| Enquiry internal notes | 50 per enquiry, enforced by schema validator                                 |

No endpoint accepts an unbounded page size, and no aggregation runs without a `$match` or a
bounded `$in`.

## 4. Audit logging

Sensitive actions across these phases write immutable audit records:
`ADMIN_MEMBER_PROFILE_UPDATED`, `ADMIN_MEMBER_NOTE_*`, `ADMIN_PROGRAM_CREATED` /
`_UPDATED` / `_PUBLISHED` / `_DRAFT` / `_ARCHIVED`, the nutrition equivalents,
`ADMIN_ENQUIRY_UPDATED` and `ADMIN_ENQUIRY_NOTE_ADDED`.

Note and message bodies are deliberately excluded from audit metadata — asserted by tests
in both Phase 5.7 and Phase 5.8 — so the audit trail cannot become a second, less protected
copy of private content.

## 5. No assertion was weakened

Three pre-existing expectations changed during these phases. Each tracked shipped
behaviour; none relaxed a security boundary:

| File                                                        | Change                                                                                                     | Why it is not a weakening                                                                                   |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `tests/phase54-catalogue-member-dashboard.security.test.ts` | `workoutsSummary` now expects a real read instead of the `available: false` placeholder                    | Phase 5.5 shipped the model the placeholder was waiting for                                                 |
| `tests/admin.security.test.ts`                              | `/api/v1/admin/programs` for a regular admin: 501 → 200 on read, **plus a new 403 assertion on the write** | The old test covered a stub; the new one covers a real boundary and adds a check                            |
| `tests/phase57-member-management.security.test.ts`          | `enquiries.tracked` false → true                                                                           | Phase 5.8 shipped the collection; a zero now means "none recorded"                                          |
| `tests/models.unit.test.ts`                                 | Registry 9 → 17 models                                                                                     | Extending the list is the correct response to adding models; the test exists to catch an _unregistered_ one |

## 6. Known gaps, stated plainly

| Gap                                                    | Status                                                                                                                                                                                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Razorpay live/test credentials                         | **Not available.** All provider behaviour is verified against mocked HTTP responses only (PV-01 … PV-04). The integration must not be called production-ready until a configured test account has exercised a real order, capture, webhook and refund. |
| Public website integration                             | **Not verified.** The public site is a separate deployment whose source is absent from this workspace.                                                                                                                                                 |
| Outbound email for enquiries                           | **Not implemented.** No auto-reply or notification exists, and none is claimed in the UI.                                                                                                                                                              |
| Last-login tracking                                    | **Not implemented.** Reported as `lastLoginTracked: false` rather than guessed.                                                                                                                                                                        |
| Registration source, nutrition read events, page views | **Not tracked.** Reported as untracked on every surface that could be misread as "none".                                                                                                                                                               |
| CSV export (OD-05)                                     | **Not implemented.**                                                                                                                                                                                                                                   |
| OD-03 trial mechanics, OD-04 cancellation timing       | **Provisional defaults**, documented as such.                                                                                                                                                                                                          |

## 7. Executed verification

| Suite                                           | Tests | Passed |
| ----------------------------------------------- | ----- | ------ |
| `phase55-workout-tracking.security.test.ts`     | 21    | 21     |
| `phase56-billing-payments.security.test.ts`     | 36    | 36     |
| `phase57-member-management.security.test.ts`    | 20    | 20     |
| `phase58-enquiries.security.test.ts`            | 19    | 19     |
| `phase58-final-security-audit.security.test.ts` | 16    | 16     |

Verdict: **Final security audit — PASS, with the external-verification gaps above recorded
as outstanding rather than resolved.**
