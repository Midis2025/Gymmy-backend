# GYMMY — Phase 6.5 Operational Hardening Report

**Date:** 30 December 2026
**Scope:** database hardening, background jobs, operational monitoring, backup and recovery
**Status:** Implemented and locally tested. Backup and recovery procedures are **documented, not exercised** — see §5.

---

## 1. Database hardening

### 1.1 Model registration

`src/lib/config/models.ts` remains the single source of truth. Phase 6 raised the registry
from 17 to **20** models by adding `refund-request`, `email-delivery` and `job-run`. Nothing
imports a model by path for the purpose of registration, so a model that is not in the
registry cannot be silently relied upon.

`ensureCoreIndexes()` is additive (`createIndexes`), never reconciling (`syncIndexes`), so
running it cannot drop an index that a running deployment depends on.

### 1.2 Index coverage added in Phase 6.5

| Index                         | Collection      | Purpose                                                                                                                                                          |
| ----------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending_renewal_reminders`   | `subscriptions` | Partial index over `currentPeriodEnd` where `renewalReminderSentAt: null` and `status: 'active'` — bounds the renewal-reminder job to rows that still need work. |
| `unique_running_job_per_name` | `job_runs`      | Partial unique index that makes concurrent execution of one job impossible.                                                                                      |

Both are declared on the schema, so `npm run db:ensure-indexes` and the test bootstrap
create them identically.

### 1.3 Concurrency and duplicate processing

Phase 6.5 adds no optimistic in-application locking. Every mutation a job performs is a
**conditional update**: `updateOne({ _id, status: <the status that was read> }, …)`. A row
another writer changed between the read and the write therefore matches nothing, the job
counts it as `CONCURRENT_CHANGE_SKIPPED`, and no state is overwritten on a stale read.

Duplicate processing is prevented at the database, not in code:

- one running row per job name (`unique_running_job_per_name`);
- one open refund per payment (`unique_open_refund_per_payment`);
- one provider webhook event per id (`unique_provider_webhook_event_id`);
- one payment per idempotency key (`unique_payment_idempotency_key`).

### 1.4 Connection lifecycle

Unchanged from Phase 1 Stage 3: a single cached Mongoose connection, verified by name
before use. Tests connect to an isolated in-memory replica set and refuse outright to run
against a database whose name is `gymmy_dev`, `gymmy`, `gymmy_prod` or `gymmy_production`
(`tests/helpers/dbTestEnv.ts`).

---

## 2. Background jobs

Five jobs live under `src/services/jobs/`, each returning a `JobOutcome`
(`examined`, `changed`, `skipped`, `notes`).

| Job                        | What it does                                                                                                                                                                           | What it will never do                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `subscription_expiry`      | Moves an `active`/`past_due` subscription past `currentPeriodEnd` to `expired`, conditionally.                                                                                         | Touch a payment or a refund.                                                                                            |
| `renewal_reminder`         | Finds subscriptions renewing within `RENEWAL_REMINDER_LEAD_DAYS` (7) and asks the notifier to send.                                                                                    | Stamp `renewalReminderSentAt` unless delivery was accepted.                                                             |
| `payment_reconciliation`   | Closes an order older than `RECONCILIATION_GRACE_HOURS` (24) **that the provider never saw** — no `providerOrderId` and no `providerPaymentId` — as `ABANDONED_BEFORE_PROVIDER_ORDER`. | Capture, succeed, or alter any payment the provider has seen. Those are reported as `AWAITING_PROVIDER_CONFIRMATION:n`. |
| `enquiry_followup`         | Sends the due follow-up reminders listed by `pending_followup_reminders`.                                                                                                              | Resolve or close an enquiry on the member's behalf.                                                                     |
| `temporary_record_cleanup` | Deletes dead sessions older than `SESSION_RETENTION_DAYS` (30), nulls expired token hashes, marks expired invitations `revoked`.                                                       | Delete an invitation, a payment, a refund, a subscription, an enquiry or an audit record.                               |

### 2.1 The five required properties

1. **Authenticated execution.** `POST /api/v1/admin/jobs/:jobName` is Super Admin only;
   a regular administrator receives 403 before the handler runs.
2. **Idempotency.** Each job claims work conditionally and records what it has already
   done (`renewalReminderSentAt`, `followUpRemindedAt`, a settled status), so a second run
   over the same window changes nothing.
3. **Bounded execution.** `DEFAULT_BATCH_LIMIT = 500`, overridable per call between 1 and
   5 000. A job that hits the ceiling says so (`BATCH_LIMIT_REACHED`) rather than running
   unbounded.
4. **Failure recovery.** The claim row is settled in a `finally`, so a crash cannot leave a
   job permanently "running". Only the error **class name** is stored in `failureCode`; the
   message and stack go to the structured log, never to the API.
5. **Structured logging.** Every run logs through the pino logger and writes a `job_runs`
   row; `ADMIN_JOB_EXECUTED` is recorded in the audit log against the acting Super Admin.

### 2.2 No legally relevant record is deleted

`temporary_record_cleanup` is the only job that deletes anything, and its targets are
limited to expired sessions and expired token material. Invitations are _marked_ `revoked`,
never removed. Financial collections are out of its reach by construction.

---

## 3. Monitoring

`GET /api/v1/admin/operations` (Super Admin only) reports **statuses, never values**:

- runtime: node version, environment name, uptime, application version;
- database: connection state word derived from `mongoose.connection.readyState`,
  registered model count, collections present, indexes present;
- dependencies: `email.configured`, `paymentProvider.configured`, and
  `paymentProvider.verified: false` stated as a fact, not an aspiration;
- jobs: last outcome per job, or `never_run`.

No connection string, key, secret, token or stack trace appears in the response. Correlation
is by `x-request-id`, set and echoed by `src/proxy.ts` and returned on every response.

`GET /api/v1/admin/jobs` returns the same job health without running anything.

---

## 4. What Phase 6.5 deliberately does not claim

- **Email delivery is not verified.** `renewal_reminder` ships with
  `UnconfiguredRenewalNotifier`, which returns `{ delivered: false, reason: 'RENEWAL_CHANNEL_NOT_APPROVED' }`.
  No renewal reminder has ever been sent.
- **Payment reconciliation is not provider-verified.** With no Razorpay credentials the job
  reports `PROVIDER_NOT_CONFIGURED` and leaves every provider-visible order untouched.
- **No scheduler is wired.** The jobs are exposed as authenticated endpoints. Choosing a
  scheduler (Vercel Cron, an external trigger) is an infrastructure decision and is listed
  as an open item.

---

## 5. Backup, restoration and recovery

> **Nothing in this section was executed.** The brief forbids destructive recovery testing
> against real databases, and no backup or restore was performed against `gymmy_dev` or
> production. What follows is the documented procedure, to be validated by an operator.

### 5.1 Backup

The deployment uses MongoDB Atlas. Atlas cloud backups are the primary mechanism:

1. In the Atlas project, open **Backup** for the cluster.
2. For the production cluster, confirm **Continuous Cloud Backup** is enabled with a
   point-in-time window of at least 7 days, and that snapshot retention covers the
   financial-record retention period — **which is an open business decision and has not been
   set** (see the open-decisions report).
3. Confirm the snapshot schedule and retention policy in writing before relying on it.

A logical backup, for a copy that leaves Atlas, is taken with the database tools:

```bash
# Reads only. Never run against production without written approval.
mongodump --uri "$MONGODB_URI" --out "backup/$(date +%Y-%m-%dT%H-%M-%S)" --gzip
```

The connection string must come from the environment, never from a command line that a
shell history or process list would capture.

### 5.2 Restoration

Restoration must go to a **new** target, never over a live database:

```bash
# Restore into an isolated database and inspect it before any cutover.
mongorestore --uri "$RESTORE_TARGET_URI" --nsFrom 'gymmy_prod.*' --nsTo 'gymmy_restore.*' \
  --gzip "backup/<timestamp>"
```

For an Atlas point-in-time restore, choose **Restore to a new cluster**. Restoring in place
is not an approved procedure for this project, because it destroys the evidence needed to
diagnose whatever caused the restore.

### 5.3 Recovery validation

After a restore, and before any cutover, verify on the **restored copy**:

1. `npm run db:ensure-indexes` against the restored database — it is additive, so it
   reports what was missing without dropping anything.
2. Collection counts for `users`, `subscriptions`, `payments`, `refund_requests`,
   `audit_logs` against the figures recorded at backup time.
3. Exactly one `super_admin` exists, and `unique_single_super_admin_role` is present.
4. Financial reconciliation: the sum of `amountPaise` for captured payments, and of
   succeeded refunds, matches the last analytics snapshot taken before the incident.
5. `GET /api/v1/admin/operations` against the restored database reports
   `database.collectionsPresent` and `indexesPresent` as expected.
6. No synthetic record is present in a production restore:
   `db.users.countDocuments({ isTestData: true })` must be `0`.

### 5.4 Operational recovery steps

| Situation                          | Step                                                                                                                                                                                                                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application unhealthy, data intact | Redeploy the last known-good build. Do not restore data.                                                                                                                                                                                                    |
| Index missing or corrupt           | `npm run db:ensure-indexes`. Additive, safe to repeat.                                                                                                                                                                                                      |
| A job appears wedged in `running`  | Inspect `job_runs`. The row is settled in a `finally`; a genuinely stuck row means the process died hard. Clear that single row after confirming the process is gone.                                                                                       |
| Bad data written by a known change | Point-in-time restore **to a new cluster**, validate per §5.3, then migrate the affected documents forward. Never restore in place.                                                                                                                         |
| Suspected credential compromise    | Rotate `JWT_ACCESS_SECRET` and `REFRESH_TOKEN_SECRET`, which invalidates every session, then rotate database and provider credentials. This is a production operation and requires explicit approval.                                                       |
| Accidental synthetic data in prod  | It cannot be created there — the seed refuses to run outside development and against any database but the approved one. If a marked record is nevertheless found, use the Super Admin test-data page, which deletes only records the **server** has marked. |

### 5.5 Not done, and why

- No backup was taken, because taking one requires production access.
- No restore was performed, because the brief forbids destructive recovery tests against
  real databases.
- Retention periods are unset, because financial-record retention is an open business
  decision.

---

## 6. Verification

| Check                                                  | Result                 |
| ------------------------------------------------------ | ---------------------- |
| `tests/phase65-operational-hardening.security.test.ts` | **30 / 30 pass**       |
| `npx tsc --noEmit`                                     | clean                  |
| `npx eslint src/ tests/`                               | clean                  |
| Backup / restore executed                              | **No — not permitted** |

**Phase 6.5 — PASS (backup and recovery documented, not exercised).**
