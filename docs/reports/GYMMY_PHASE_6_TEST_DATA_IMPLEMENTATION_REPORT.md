# GYMMY — Synthetic Test Users, Data and Super Admin Deletion

**Date:** 30 December 2026
**Status:** Implemented and locally tested. **The seed has not been run against `gymmy_dev`** —
see §7.

---

## 1. The synthetic cast

`src/lib/testdata/seed.ts` defines **18** synthetic member accounts, hand-written rather
than generated, so the fixture deliberately spans every state the dashboard must render:

- fitness levels: beginner, intermediate, advanced;
- preferred environments: home, gym, outdoor;
- weekly goals from 1 to 6 sessions;
- account states: active and suspended;
- verification states: verified and pending;
- enrolment states: active, paused, completed, cancelled, and none;
- workout histories: none, sparse, and dense;
- nutrition access: entitled and withheld;
- membership states: none, trialing, active paid, cancelled, expired;
- enquiry and activity histories, including an ownerless contact-form enquiry.

All names are fictional. Every address is at `synthetic.test` — a domain reserved by
RFC 2606 that cannot resolve or receive mail. **No administrator and no Super Admin account
is created.** The shared password is a constant in the seed module, used only to make the
synthetic accounts loggable in development.

Randomness is derived from each member's handle (`seededRandom(handle)`), so a re-run
produces byte-identical data and test results are repeatable.

## 2. Relationships and analytics

The seed writes programme enrolments, workout logs with real sets (so the schema's
`pre('validate')` recomputes totals exactly as it does for a genuine log), subscriptions,
payment records, trial consumptions, enquiries and administrative notes — each linked to
its owner, so the admin dashboard's analytics reflect the synthetic activity.

It **reads** the shared catalogue (published programmes, membership plans) and never
creates or modifies it. If the catalogue is empty it says so rather than inventing one:
`NO_PUBLISHED_PROGRAMMES`, `NO_MEMBERSHIP_PLANS`.

Synthetic payments are records only: `providerOrderId: null`, `signatureVerifiedAt: null`.
**No Razorpay order, payment or refund was created, and no synthetic payment is represented
as provider-confirmed.** No email or notification was sent to any synthetic address.

## 3. The marker

Every synthetic record carries `isTestData: true`, `testDataBatchId`
(`gymmy-dev-batch-001`), `testDataSeedSource` (`scripts/seed-test-data.ts`) and
`testDataCategory`; the creation timestamp is the record's own `createdAt`.

Three properties make the marker safe to delete on:

1. **Server-controlled.** No validation schema accepts any of the four fields, so no
   registration, profile or administrative API can set or clear one.
2. **Immutable.** Under `strict: 'throw'` Mongoose rejects a write to an immutable path, so
   a genuine record cannot be relabelled synthetic, nor the reverse.
3. **Absent by default.** A genuine record stores `false`; a record written before the field
   existed has no value. The deletion path matches `isTestData: true` exactly.

Production safety does not rest on the marker: the seed refuses to run outside development
and against any database but the approved one (§7).

## 4. The Super Admin page

`/admin/test-data`, reachable only by a Super Admin, shows: total synthetic users, total
associated synthetic records, records broken down by collection, the batch id, creation
dates, categories, search and filtering, per-row selection, "Delete selected", "Delete all",
and refresh. A permanent banner states that everything on the page is synthetic, and every
row carries a `TEST DATA` pill. The same pill appears beside synthetic members in the
genuine member directory at `/admin/members`, so the two are never confused.

A regular administrator receives **403** on the page's four APIs.

## 5. Deletion

Before anything is removed, the confirmation modal shows the server's own preview: exactly
which user ids, how many records per collection, the total, any refusals, and a warning when
the database cannot offer a transaction. The operator must type `DELETE TEST DATA`.

- The preview and the deletion share one filter builder, so they cannot disagree.
- The marker is read from the server's record. **No schema accepts a client-provided
  `isTestData`**, so there is nothing to trust.
- Transactional where the topology supports sessions; otherwise children before parents.
- Removed: workout logs, programme enrolments, subscriptions, synthetic payment records,
  synthetic refund requests, trial consumptions, enquiries, administrative notes, and —
  when the selection is "all" — ownerless synthetic records.
- **Never removed:** membership plans, programmes, nutrition guides or any other shared
  catalogue data; any genuine record; any administrator or Super Admin.
- A record that cannot safely be deleted is reported by id with a reason, not silently
  skipped (see SEC-6602 in the Phase 6.6 report).

Every deletion — including a refused one — is recorded as `ADMIN_TEST_DATA_DELETED` with
the acting Super Admin, the operation, the timestamp, the affected counts and the outcome.

## 6. Regression coverage

`tests/phase6-test-data.security.test.ts` — **31 / 31 pass** — covers: regular admin → 403
on all four APIs; genuine member deletion rejected; unmarked records not deletable; single
and bulk synthetic deletion; associated records removed; shared catalogue intact; the Super
Admin untouched; the marker unsettable through registration or profile APIs; synthetic rows
distinguishable in the member directory; and a refused deletion leaving no partial state.

## 7. Seeding — command and current state

```bash
# Development only. Refuses to run with NODE_ENV=production, refuses any database
# that is not in APPROVED_DEV_DATABASES (['gymmy_dev']) unless --force is passed,
# and verifies the connected database's real name before writing anything.
npm run db:seed-test-data
```

The seed is safe to run repeatedly: it recognises its own fixed batch id, does not create
duplicates, does not overwrite genuine records, skips any address that already belongs to a
genuine account (`SKIPPED_GENUINE_ACCOUNT: <email>`), and reports how many users and
associated records were created versus already present.

> **It has not been executed.** Running it writes to `gymmy_dev`, which is a live
> development database. The brief authorises `gymmy_dev` for development database
> operations, but creating eighteen accounts there is a visible change to a shared
> environment, so it is left for an explicit go-ahead. Everything the seed produces is
> exercised in the automated suite against an isolated in-memory MongoDB instead.

### Removing the generated data

1. Sign in as the Super Admin and open **Test Data** in the admin sidebar.
2. Press **Delete all**, or select rows and press **Delete selected**.
3. Read the preview: user ids, per-collection counts, total, and any refusals.
4. Type `DELETE TEST DATA` and confirm.
5. Press **Refresh** and confirm the summary reports zero synthetic users and records.

There is deliberately **no delete flag on the seed script**. Deletion is an authenticated,
audited, confirmed Super Admin action, not something a command line can do silently.

## 8. Acceptance

| Criterion                                                  | Status                                                            |
| ---------------------------------------------------------- | ----------------------------------------------------------------- |
| Synthetic users appear in the backend                      | Implemented; locally tested. Not seeded into `gymmy_dev`.         |
| Dashboard analytics reflect synthetic activity             | Implemented (`testData` scope: all / exclude / only).             |
| Test users visibly distinguishable                         | **Yes** — pill on `/admin/test-data` and `/admin/members`.        |
| Super Admin can delete individual / bulk / all             | **Yes.**                                                          |
| Associated records handled safely                          | **Yes**, with refusals reported by id.                            |
| Genuine members and the Super Admin cannot be deleted here | **Yes** — filter demands `isTestData: true` and `role: 'member'`. |
| Regular Admins cannot access test-data management          | **Yes** — 403.                                                    |
| Automated tests pass                                       | **31 / 31.**                                                      |
| No production data created, modified or deleted            | **Confirmed — none.**                                             |

**Test-data system — PASS (not yet seeded into `gymmy_dev`).**
