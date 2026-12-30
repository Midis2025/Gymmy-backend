# GYMMY — Phase 5.7 Security Test Report

## Super Admin Management, Members Management & Admin CMS

**Test file:** `tests/phase57-member-management.security.test.ts`
**Database:** isolated in-memory MongoDB. No development or production database was
contacted.
**Result:** 20 tests, **20 passed**, 0 failed, 0 skipped.

---

## 1. Coverage by area

| Group                             | Tests | What is asserted                                                                                                                                                                                                                                                                                                            |
| --------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server-authoritative RBAC         | 4     | A regular admin receives 403 on all eleven member endpoints; a member receives 403; an unauthenticated caller receives 401; every member write is refused to a regular admin and the stored document is unchanged; an administrator record returns 404 through the member surface and never appears in the directory        |
| Analytics are database-backed     | 1     | Every figure is read before and after inserting a subscription, a trial record, a payment and a workout, and each count moves to the correct new value; `enquiries.tracked` is false with `total: null`                                                                                                                     |
| Directory and member detail       | 4     | Server-side paging and totals; no credential material in any response; an unknown query parameter is a 400; the profile labels untracked facts and keeps manual and programme figures in separate fields; 400 for a malformed id and 404 for an unknown one                                                                 |
| Administrative write restrictions | 3     | `role`, `accountStatus`, `emailVerified`, `email`, `passwordHash` and `tokenVersion` are each rejected with 400; an allowed edit applies and writes `ADMIN_MEMBER_PROFILE_UPDATED`; no route exists that marks a payment captured                                                                                           |
| Administrative notes              | 2     | A note is stored, archived rather than deleted, visible to Super Admin, absent from the member dashboard payload, and 403 to the member; the note body never reaches the audit trail                                                                                                                                        |
| Admin CMS                         | 6     | `status` is rejected on create; publishing through the status endpoint makes the programme publicly readable immediately; an edit writes the existing catalogue collection and creates no second one; a duplicate slug is 409; a regular admin can read but not write; every administrative response is `private, no-store` |

## 2. Specific findings

- **403, not a hidden menu.** The RBAC test iterates every member endpoint with a regular
  admin's cookie and asserts `403 FORBIDDEN` on each, independently of any UI.
- **No fabricated financial state.** A payment is created with `status: 'created'`, a
  `PATCH` is attempted against the member payment and subscription surfaces, and the stored
  payment is re-read and confirmed still `created`. Those routes do not exist; the attempt
  resolves to 404.
- **Untracked is labelled.** `registrationSourceTracked`, `accessEventsTracked` and
  `enquiries.tracked` are all asserted false with null or omitted values, so a Super Admin
  cannot mistake an unrecorded fact for a negative one.
- **No credential material.** Directory and profile responses are serialised and searched
  for `passwordHash`, `argon2`, `tokenHash`, `verificationToken` and `refreshTokenHash`.
- **Publish is immediately public.** `/api/v1/programs/cms-publish-me` returns 404 while the
  programme is a draft and 200 immediately after the publish transition, proving the CMS and
  the public catalogue share one collection.

## 3. Assertion changed elsewhere

`tests/admin.security.test.ts` previously asserted `/api/v1/admin/programs` returned 501 for
a regular admin. Phase 5.7 shipped the CMS, so the test now asserts the admin receives 200
on the read **and 403 on the write**. The security boundary was tightened, not relaxed: the
previous test covered only a stub. The member-role 403 assertions on the same endpoint are
unchanged.

`tests/models.unit.test.ts` was extended to 16 registered models and the `admin_notes`
collection, which is the correct response to registering a new model.

Verdict: **Phase 5.7 security tests — PASS.**
