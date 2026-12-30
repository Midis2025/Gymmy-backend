# GYMMY — Phase 6 Baseline Report

**Date:** 30 December 2026
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`
**Inspected by:** direct repository inspection, not by reading prior reports

---

## 1. Git state

| Fact         | Value                                                                   |
| ------------ | ----------------------------------------------------------------------- |
| Branch       | `main`                                                                  |
| HEAD         | `7a8f1b5 feat(auth): complete email verification and password recovery` |
| Working tree | **Dirty — 140 paths**                                                   |
| Breakdown    | 68 untracked (`??`), 41 modified (`M`), 31 deleted (`D`)                |

The 31 deletions are the Phase 1 reports that were relocated from the repository root into
`docs/reports/`; they reappear among the untracked paths. The 68 untracked and 41 modified
paths are the uncommitted Phase 5.3 – 5.8 delivery. **Everything here must be preserved.**
No `git reset`, `checkout`, `clean`, `stash`, commit, branch, merge, push or pull request
will be performed in Phase 6.

## 2. What already exists

### Models (17 registered)

`user`, `session`, `refresh-recovery`, `audit-log`, `admin-invitation`, `rate-limit`,
`program`, `nutrition-guide`, `program-enrollment`, `workout-log`, `membership-plan`,
`subscription`, `payment`, `payment-webhook-event`, `trial-consumption`, `admin-note`,
`enquiry`.

### Services (17)

`admin`, `audit-log`, `auth`, `billing`, `catalogue`, `catalogue-admin`, `email`,
`enquiry`, `entitlement`, `health`, `invitation`, `member-dashboard`,
`member-management`, `membership.provider`, `super-admin-bootstrap`, `user-account`,
`workout`.

### Handler factories (13)

`admin`, `auth`, `billing`, `catalogue`, `cms`, `enquiry`, `health`, `invitations`,
`member`, `member-management`, `stubs`, `users`, `workout`.

### API surface

80 route files under `src/app/api/v1/**`. Admin dashboard pages exist for Dashboard,
Members (+ detail), Programmes (list/new/edit), Nutrition (list/new/edit), Enquiries,
Users (+ detail), Administrators, Audit Logs and Settings.

### Tests

32 files, 341 tests, all passing at the Phase 5.8 completion point.

## 3. Gaps Phase 6 must close

### Still 501 stubs

Four admin routes remain `createUnimplementedRouteHandlers` under `super_admin`:

- `GET|POST /api/v1/admin/pricing`
- `GET|POST /api/v1/admin/payments`
- `GET|POST /api/v1/admin/subscriptions`
- `GET|POST /api/v1/admin/trials`

These are the Phase 6.1 billing administration surface.

### Absent entirely

| Gap                                                         | Phase                  |
| ----------------------------------------------------------- | ---------------------- |
| Refund request workflow and refund model                    | 6.1                    |
| Billing analytics                                           | 6.1                    |
| Admin plan/subscription/payment UI pages                    | 6.1                    |
| Member suspension / reactivation through the member surface | 6.2                    |
| Enquiry follow-up scheduling and resolution tracking        | 6.3                    |
| Enquiry email templates and delivery logging                | 6.3                    |
| Platform-wide analytics beyond the member overview          | 6.4                    |
| CSV export of any kind (OD-05)                              | 6.4                    |
| Background jobs of any kind                                 | 6.5                    |
| Health checks beyond the basic probe                        | 6.5                    |
| Backup and recovery documentation                           | 6.5                    |
| Test-data marker, seeding and management                    | additional requirement |

### Present and reusable — not to be rebuilt

- `createApiHandler` 11-stage pipeline with `allowedRoles`, `csrfMode`, `rateLimit`.
- `AuditLogService.recordStrict` (transaction-aware) and `.record` (best-effort).
- `EmailService` — already Resend-backed, with timeout, retries and idempotency keys.
  Phase 6.3 extends it with enquiry templates rather than introducing a second mailer.
- `escapeRegex`, `parseSearchParamsStrict`, `paginate`.
- `toPaymentDto`, `toSubscriptionDto`, `toMembershipPlanDto`, `toWorkoutLogDto`,
  `toProgramEnrollmentDto`.
- `registeredModels` in `src/lib/config/models.ts` as the single index source of truth.

## 4. Constraints carried into Phase 6

- Development database is `gymmy_dev`; tests use in-memory MongoDB only.
- No Razorpay credentials. Refunds and provider calls stay behind an abstraction with
  mocked tests, and no provider verification will be claimed.
- No verified Resend domain for enquiry mail. Templates and delivery logging are built;
  no real email is sent.
- Open decisions OD-03 (trial mechanics), OD-04 (cancellation timing), OD-06 (hosting
  topology) and the legal items LV-01/LV-02 remain the user's to settle.

**Baseline inspection — PASS**
