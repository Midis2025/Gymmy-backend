# GYMMY — Phase 6.4 Analytics and Export Report

**Date:** 30 December 2026
**Status:** Implemented and locally tested.

---

## 1. Analytics

`GET /api/v1/admin/analytics` (Super Admin only) returns six sections computed from
persisted records by `src/services/platform-analytics.service.ts`:

| Section    | Metrics                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| Members    | total, verified, pending verification, active, suspended, new registrations in the window, trial and paid |
| Membership | active / trial / cancelled / expired subscriptions, plan distribution, renewals                           |
| Payments   | successful / failed / pending counts, gross collections, refunds, net collections                         |
| Programmes | published programmes, active and completed enrolments, popularity                                         |
| Workouts   | total logs, active members, progress trend, weekly activity                                               |
| Enquiries  | total, pending, resolved, spam, overdue                                                                   |

Two query parameters: `windowDays` (1–365, default 30) and `testData`
(`all` | `exclude` | `only`), so synthetic activity can be included or filtered out
deliberately rather than by accident.

### 1.1 Honesty rules

- Gross collections = captured + partially refunded + refunded payments. Refunds come only
  from `refund_requests` rows with `status: 'succeeded'`, never from an assumption.
- The payload carries `providerVerified: false`, because no figure here has been
  reconciled against a payment provider.
- Renewals are derived (`$sum: { $subtract: ['$payments', 1] }` grouped by subscription),
  not stored, and are labelled as derived.
- `unavailableMetrics` names `member.lastLoginAt`, `member.registrationSource`,
  `payments.providerSettledTotals` and `enquiries.firstResponseTime`, each with a reason.
  The dashboard renders this as a "Not tracked" panel. **No metric is fabricated.**

## 2. Exports

`GET /api/v1/admin/exports/:kind` for `members`, `subscriptions`, `payments`, `refunds`,
`enrollments`, `enquiries`.

| Requirement                  | How it is met                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Super Admin only             | RBAC in the pipeline **and** a second check inside `ExportService`.                                                                                                                           |
| Server-side filtering        | `from` / `to` / `testData` are applied in the database query; `from > to` is 422 `INVALID_DATE_RANGE`.                                                                                        |
| Bounded result size          | `.limit(MAX_EXPORT_ROWS + 1)`; exceeding 10 000 rows is refused with 413 `EXPORT_TOO_LARGE`.                                                                                                  |
| Formula-injection protection | `escapeCsvField` prefixes `=`, `+`, `-`, `@`, tab and CR with an apostrophe, then applies RFC 4180 quoting.                                                                                   |
| Personal-information control | Explicit projections only. The payments export omits `idempotencyKey`; the enquiry export omits `submitterIpHash`, `submitterUserAgent` and note bodies, carrying only `internal_note_count`. |
| Audit logging                | `ADMIN_DATA_EXPORTED` is recorded **after** the CSV is built, so a refused export is not logged as one.                                                                                       |
| No secrets or auth data      | No projection includes any credential field; proven by a sweep in Phase 6.6.                                                                                                                  |

Responses carry `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment`,
`X-Content-Type-Options: nosniff`, `X-Export-Row-Count`, `Cache-Control: private, no-store`
and `Vary: Cookie, Authorization`.

### 2.1 A note on the byte-order mark

`buildCsv` emits a UTF-8 BOM so Excel opens the file in the right encoding. A route test
cannot assert it: `Response.text()` strips a leading BOM per the fetch standard. The raw
bytes do begin `ef bb bf` — verified directly — so the BOM is asserted at the `buildCsv`
level and the route test asserts the first field instead, with a comment explaining why.

## 3. Dashboard

`/admin/analytics` renders all six sections, the window and test-data selectors, six export
buttons that download through an object URL, and the "Not tracked" panel. The nav entry is
Super Admin only.

## 4. Verification

| Check                                              | Result           |
| -------------------------------------------------- | ---------------- |
| `tests/phase64-analytics-exports.security.test.ts` | **33 / 33 pass** |

**Phase 6.4 — PASS.**
