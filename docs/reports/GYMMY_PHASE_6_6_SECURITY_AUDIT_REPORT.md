# GYMMY — Phase 6.6 Full Backend Security Audit

**Date:** 30 December 2026
**Method:** direct code inspection plus an adversarial regression suite,
`tests/phase66-security-audit.security.test.ts`, written for this audit.
**Scope:** the 40 areas enumerated in the Phase 6 brief, across the whole backend.

---

## 1. Findings

Three issues were found. All three are **fixed**, each with a regression test. No finding
is left unresolved.

### SEC-6601 — Rate-limit partition and audit IP taken from a client-controlled header

| Field        | Value                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| **Severity** | **Medium**                                                                                                             |
| **Areas**    | 28 (rate-limit bypass), 31 and 32 (audit record accuracy)                                                              |
| **Affected** | `src/lib/http/security.ts` → `extractClientIp`; every endpoint with a rate limit, and every audit record's `ipAddress` |

**Root cause.** `extractClientIp` read the **first** entry of `X-Forwarded-For`.
`X-Forwarded-For` is a request header the client writes. An edge that _appends_ the
observed peer — rather than replacing the header — leaves the caller's own forged value at
the front of the list. The rate limiter keys its bucket on that value
(`src/lib/http/handler.ts:158`), so a caller could choose a fresh bucket for every request
by rotating the header, and could likewise choose what IP its actions were audited under.

**Evidence.** Before the fix, `extractClientIp` on a request carrying
`x-forwarded-for: 10.0.0.9, 203.0.113.5` returned `10.0.0.9` — the attacker-supplied hop.
Rotating the first entry therefore produced a new rate-limit key each time.

**Remediation.** The right-most entry is now used: it is the hop our own edge observed, and
the only part of the chain a caller cannot forge. This is correct under both platform
behaviours — a header the platform replaces has one entry, and a header it appends to has
the real peer last. Deployments behind more than one trusted reverse proxy must revisit the
selection; the code says so.

A single-entry chain still resolves to that entry, so no existing behaviour changed:
`tests/phase58-enquiries.security.test.ts`, which asserts an audited IP of `203.0.113.77`
from a one-entry header, continues to pass.

**Regression test.** _"does not let a rotating X-Forwarded-For header widen a rate limit"_
asserts the forged first hop is ignored, that two different forged prefixes resolve to the
same bucket, and that a one-entry chain is still honoured.

---

### SEC-6602 — Deletion refusals reported as a count without naming the records

| Field        | Value                                                                           |
| ------------ | ------------------------------------------------------------------------------- |
| **Severity** | **Low**                                                                         |
| **Areas**    | 2, 32 (audit-log integrity and operator clarity)                                |
| **Affected** | `src/services/test-data.service.ts`, `src/lib/api/types.ts`, `/admin/test-data` |

**Root cause.** When a deletion request named records that are not synthetic members, the
response reported only `{ reason, count }`. A Super Admin who selected twenty rows and saw
"1 not eligible" could not tell _which_ row had been held back. The brief requires that a
record which cannot safely be deleted is "report[ed] clearly".

**Remediation.** Each refusal group now carries `userIds`. The reason text is deliberately
left undifferentiated — it does not say whether an id was absent, unmarked, or not a member
— because distinguishing those would answer a question about genuine records that this
endpoint has no business answering. The caller supplied the ids, so naming them back leaks
nothing new.

**Regression test.** _"deletes nothing at all when a deletion request names one genuine
member"_ asserts the synthetic account is removed, the genuine account survives, and the
refusal names exactly the genuine id with the undifferentiated reason.

---

### SEC-6603 — Ownerless synthetic records counted but never deleted

| Field        | Value                               |
| ------------ | ----------------------------------- |
| **Severity** | **Low** (development-data hygiene)  |
| **Areas**    | 5, 34                               |
| **Affected** | `src/services/test-data.service.ts` |

**Root cause.** The summary counted every record marked `isTestData: true`, but the
deletion filtered by owner. A synthetic record with no owner — a contact-form enquiry whose
`submittedByUserId` is `null` — was therefore counted and never removed, so "delete all
synthetic data" left residue and the summary kept reporting it.

**Remediation.** One shared filter builder, `ownedRecordFilter(entry, ids, scopeAll)`, now
serves the preview count and both deletion paths, so the preview cannot disagree with the
outcome. When the selection is "all", ownerless synthetic records are included.

**Regression test.** Covered in `tests/phase6-test-data.security.test.ts` (31 / 31 pass).

---

## 2. The forty areas

| #   | Area                             | Verdict      | Evidence                                                                                                                                                                                                                                                       |
| --- | -------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Authentication                   | No finding   | Forged bearer token on a Phase 6 endpoint → 401 (6.6). Full coverage in `auth.security.test.ts`.                                                                                                                                                               |
| 2   | Authorization                    | **SEC-6602** | All 30 Phase 6 endpoints swept: unauthenticated → 401, member → 403, regular admin → 403 (6.6).                                                                                                                                                                |
| 3   | Super Admin privilege escalation | No finding   | `super_admin` is not an assignable role (`ASSIGNABLE_ADMIN_ROLES = ['member','admin']`); role rejected on the profile schema; `unique_single_super_admin_role` makes a second impossible. Three escalation paths attempted in 6.6, all refused, count still 1. |
| 4   | Regular Admin restrictions       | No finding   | Same sweep: 403 on every Super Admin surface, at the RBAC stage before the handler.                                                                                                                                                                            |
| 5   | Member IDOR                      | No finding   | Another member's workout → 404 on read, patch and delete; the record is unchanged (6.6).                                                                                                                                                                       |
| 6   | Cross-member data access         | No finding   | A member's payment list excludes another member's payments; an admin note resolves only under its own member (6.6).                                                                                                                                            |
| 7   | Session revocation               | No finding   | `logout-all` then three Phase 6 reads → 401 each (6.6).                                                                                                                                                                                                        |
| 8   | Refresh-token rotation           | No finding   | `refresh-rotation`, `refresh-recovery`, `refresh-orphan-consistency` suites.                                                                                                                                                                                   |
| 9   | CSRF                             | No finding   | `csrf-endpoint.security.test.ts`; double-submit enforced whenever an auth cookie is present.                                                                                                                                                                   |
| 10  | CORS                             | No finding   | `production-cors-auth.security.test.ts`; preflight advertises `X-Client-Platform`.                                                                                                                                                                             |
| 11  | Origin validation                | No finding   | `validateOriginHeader` refuses a disallowed origin or referer on every unsafe method.                                                                                                                                                                          |
| 12  | Cookie security                  | No finding   | `http-security.test.ts` asserts HttpOnly, SameSite and Path on every auth cookie.                                                                                                                                                                              |
| 13  | Email verification               | No finding   | `phase42-verification-and-recovery.security.test.ts`.                                                                                                                                                                                                          |
| 14  | Password recovery                | No finding   | Same suite; reset tokens are hashed and `select: false`.                                                                                                                                                                                                       |
| 15  | Account deletion                 | No finding   | Deleting the last active Super Admin is refused; test-data endpoints cannot reach any administrator.                                                                                                                                                           |
| 16  | Account suspension               | No finding   | A suspended Super Admin gets 403 `ACCOUNT_SUSPENDED` on Phase 6 reads, and the export returns no CSV body (6.6).                                                                                                                                               |
| 17  | Entitlement enforcement          | No finding   | `phase53-member-auth-entitlements`, `phase58-final-security-audit`.                                                                                                                                                                                            |
| 18  | Programme access                 | No finding   | Same.                                                                                                                                                                                                                                                          |
| 19  | Nutrition access                 | No finding   | Same — protected nutrition withheld without entitlement.                                                                                                                                                                                                       |
| 20  | Workout ownership                | No finding   | See area 5.                                                                                                                                                                                                                                                    |
| 21  | Subscription manipulation        | No finding   | No endpoint sets a subscription status directly; the expiry job uses conditional updates.                                                                                                                                                                      |
| 22  | Payment tampering                | No finding   | `PATCH`, `POST` and `DELETE` on `/admin/payments/:id` all → 404; status, amount and signature unchanged (6.6).                                                                                                                                                 |
| 23  | Refund tampering                 | No finding   | Over-refund → 422 with the provider never called; client-asserted `status`/`providerRefundId` → 400 (6.6).                                                                                                                                                     |
| 24  | Webhook signatures               | No finding   | `phase56-billing-payments.security.test.ts` — HMAC over the raw body, `timingSafeEqual`.                                                                                                                                                                       |
| 25  | Webhook replay protection        | No finding   | `unique_provider_webhook_event_id`; same suite.                                                                                                                                                                                                                |
| 26  | Duplicate payment processing     | No finding   | `unique_payment_idempotency_key`; replayed refund key returns the original row (6.6).                                                                                                                                                                          |
| 27  | Trial abuse                      | No finding   | `unique_trial_consumption_per_user`; `phase56` suite.                                                                                                                                                                                                          |
| 28  | Rate-limit bypass                | **SEC-6601** | Fixed; regression test in 6.6.                                                                                                                                                                                                                                 |
| 29  | Enquiry spam protection          | No finding   | `phase58-enquiries.security.test.ts`; spam status and rate limiting on the public form.                                                                                                                                                                        |
| 30  | CSV injection                    | No finding   | A member's own display name set to `=HYPERLINK(...)`, an enquiry name to `+…` and a subject to `@SUM(1+1)` all emerge apostrophe-prefixed, and no field begins with a bare trigger (6.6).                                                                      |
| 31  | Sensitive-data exposure          | No finding   | 15 Phase 6 surfaces swept for 15 forbidden strings — hashes, token hashes, idempotency keys, `submitterIpHash`, the user agent, connection strings and the live JWT and refresh secrets. None appears (6.6).                                                   |
| 32  | Audit-log integrity              | **SEC-6602** | `POST`, `PATCH`, `DELETE` on `/admin/audit-logs` → 404, count unchanged; an export is recorded against the acting Super Admin with no exported row in the metadata (6.6).                                                                                      |
| 33  | Cache isolation                  | No finding   | Six Phase 6 reads all carry `Cache-Control: private, no-store`; exports add `Vary: Cookie, Authorization` (6.6).                                                                                                                                               |
| 34  | Database query abuse             | No finding   | `windowDays[$gt]`, `__proto__[admin]`, `$where`, a duplicated key, `status[$ne]` and `search[$regex]` are each rejected 400/422, and `Object.prototype` is unpolluted (6.6).                                                                                   |
| 35  | Background-job authorization     | No finding   | A regular admin's run attempt → 403, and all five jobs remain `never_run`, so the refusal leaves no claim row (6.6).                                                                                                                                           |
| 36  | Race conditions                  | No finding   | Three concurrent refund requests → exactly one 201 and two 409; three concurrent job runs → one 200 and two 409 `JOB_ALREADY_RUNNING` (6.6).                                                                                                                   |
| 37  | Transaction rollback             | No finding   | A mixed deletion removes only the synthetic record and refuses the genuine one by name; genuine accounts intact (6.6). Transactional when the topology supports sessions, ordered children-before-parents otherwise.                                           |
| 38  | Invalid input handling           | No finding   | An unknown field on each Phase 6 write body → 400 `VALIDATION_ERROR`, with the same body minus the field accepted as a control (6.6).                                                                                                                          |
| 39  | Error leakage                    | No finding   | A handler throwing an error whose message contains a connection string, a password and a line number answers 500 `INTERNAL_SERVER_ERROR` with none of it, and no stack (6.6).                                                                                  |
| 40  | Financial integrity              | No finding   | Every money field in billing analytics is an integer in paise, and no `rupees` field exists anywhere (6.6). See also areas 22, 23, 26.                                                                                                                         |

---

## 3. Controls that were not weakened

No authentication, authorization, CSRF, CORS, cookie, session or rate-limit control was
relaxed to make any Phase 6 feature work. The one change to a security primitive
(`extractClientIp`) makes a bucket harder to choose, not easier.

The test-data marker deserves a specific statement, because it is the newest trust
boundary: it is **never** read from a request. No validation schema in `src/lib/validation`
accepts `isTestData`, `testDataBatchId`, `testDataSeedSource` or `testDataCategory`; all
four are `immutable` under `strict: 'throw'`; and the deletion filter demands
`isTestData: true` **and** `role: 'member'`, so no administrator — synthetic or genuine —
is reachable through those endpoints.

---

## 4. Verification

| Check                                           | Result                                   |
| ----------------------------------------------- | ---------------------------------------- |
| `tests/phase66-security-audit.security.test.ts` | see the Phase 6 test verification report |
| `npm run typecheck`                             | **pass**                                 |
| `npm run lint`                                  | **pass**                                 |
| `npm run format:check`                          | **pass**                                 |

**Phase 6.6 — PASS. Three findings, all fixed, all covered by regression tests.**
