# GYMMY — Phase 6 Test and Verification Report

**Date:** 30 December 2026
**Rule applied throughout:** no command is reported as passing unless it was actually
executed and actually succeeded. Where a command was not run, this report says so.

---

## 1. Commands required by the brief

| #   | Command                             | Executed | Result                                                                                                                              |
| --- | ----------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `npm run format`                    | yes      | **completed** — all files written; no file required reformatting after the final edits                                              |
| 2   | `npm run typecheck`                 | yes      | **PASS** (`tsc --noEmit`, exit 0)                                                                                                   |
| 3   | `npm run lint`                      | yes      | **PASS** (`eslint .`, exit 0, no errors, no warnings)                                                                               |
| 4   | `npm run format:check`              | yes      | **PASS** — "All matched files use Prettier code style!"                                                                             |
| 5   | `npm test`                          | yes      | see §2                                                                                                                              |
| 6   | `npm run build`                     | yes      | see §3                                                                                                                              |
| 7   | `npm run env:check`                 | yes      | **PASS** — development configuration parses; all five production-required and four recommended variables present. No value printed. |
| 7b  | `npm run env:check -- --production` | yes      | **FAIL, expected** — see §4                                                                                                         |
| 8   | `npm run db:ensure-indexes`         | yes      | **PASS** against `gymmy_dev` — 20 models, every core index present, nothing dropped                                                 |

### 1.1 `db:ensure-indexes` detail

Target database reported by the script: `gymmy_dev` — the approved development database.
The script is additive (`createIndexes`, never `syncIndexes`), touches no document, and
prints the database **name** only, never the connection string.

| Model             | Indexes | Model          | Indexes | Model               | Indexes |
| ----------------- | ------- | -------------- | ------- | ------------------- | ------- |
| User              | 9       | AdminNote      | 4       | MembershipPlan      | 3       |
| Session           | 5       | Enquiry        | 9       | Subscription        | 7       |
| RefreshRecovery   | 6       | EmailDelivery  | 5       | Payment             | 7       |
| AuditLog          | 5       | JobRun         | 4       | PaymentWebhookEvent | 4       |
| AdminInvitation   | 5       | RateLimit      | 2       | TrialConsumption    | 3       |
| Program           | 5       | NutritionGuide | 4       | RefundRequest       | 7       |
| ProgramEnrollment | 5       | WorkoutLog     | 6       |                     |         |

---

## 2. Automated test suite

### 2.1 Result

`npm test` (`vitest run`), executed 30 December 2026 at 18:03:16, duration 471.02 s:

| Metric     | Value                |
| ---------- | -------------------- |
| Test files | **40 passed (40)**   |
| Tests      | **548 passed (548)** |
| Failures   | **0**                |
| Exit code  | **0**                |

Every file in the working tree was confirmed unmodified after the run began, so this
result covers exactly the tree that was committed.

### 2.2 Phase 6 suites within that run

| Suite                                             | Tests |
| ------------------------------------------------- | ----- |
| `phase61-billing-administration.security.test.ts` | 34    |
| `phase62-member-administration.security.test.ts`  | 21    |
| `phase63-enquiry-communication.security.test.ts`  | 19    |
| `phase64-analytics-exports.security.test.ts`      | 33    |
| `phase65-operational-hardening.security.test.ts`  | 30    |
| `phase66-security-audit.security.test.ts`         | 30    |
| `phase6-test-data.security.test.ts`               | 31    |

An earlier full run at 17:47 reported 40 files / 546 tests passing. The two additional
tests come from `tests/health.test.ts`, which gained coverage for the health-endpoint
fix after that run had started; the suite was therefore re-run in full rather than
reported from the earlier figure.

---

## 3. Production build

`npm run build` (`next build`) — **PASS**, exit code 0. All 98 API routes
and every admin page compiled; the route table lists them as dynamic server functions with
`Proxy (Middleware)` attached.

The previously reported failure — an invalid `minWorkers` property in
`vitest.config.ts` — is resolved. `minWorkers` is not a valid Vitest 5 project option
(only `maxWorkers` is), and it was removed. The backend project config now carries
`fileParallelism: false` and nothing else, no test was deleted or weakened, and no
dependency was changed.

---

## 4. Why `env:check --production` reports FAIL

`--production` deliberately **ignores `.env`**, because a deployed Vercel function has no
`.env` file — the script says so in its own output ("Simulating the deployed runtime:
`.env` is ignored"). Run on a developer machine that does not export the production
variables into its shell, it therefore reports `FRONTEND_URL`, `ALLOWED_ORIGINS`,
`JWT_ACCESS_SECRET` and `REFRESH_TOKEN_SECRET` as missing.

**This says nothing about the deployed environment.** It is the expected local result, and
it is reported here rather than hidden. Verifying the real production configuration means
running this check in an environment that carries those variables, which requires production
access and is therefore outside this phase's authorisation.

---

## 5. A harness defect worth recording

Running a **filtered** suite (`vitest run <path>`) intermittently fails during collection
with `TypeError: Cannot read properties of undefined (reading 'config')`, reported against
the first `describe` before any test executes, with "no tests" and a 2–5 second duration.

What was established:

- It is **not** application code. A probe file with no application imports at all fails the
  same way, and files that had just passed unchanged fail on a later run.
- It is **not** a missing package. `@vitest/runner`, `expect`, `utils` and `snapshot` are
  absent from `node_modules`, but `package-lock.json` lists only `@vitest/mocker` and
  `@vitest/spy`, so Vitest 5 bundles the rest. `npm install` reports "up to date, 545
  packages, 0 vulnerabilities".
- Adding `pool: 'forks'` with `maxWorkers: 1` made it **worse**: five runs of
  `tests/models.unit.test.ts` failed five times with those lines present and passed five
  times with them removed. They were removed; `vitest.config.ts` keeps its original
  `fileParallelism: false` and nothing else.
- Clearing `node_modules/.vite` helps only transiently.
- The symptom is consistent with a duplicate `@vitest/runner` module instance, so the
  worker state the test file sees is not the one the worker initialised.

**The unfiltered run is not affected**, which is why every figure in §2 comes from a full
`npm test`. This is a tooling defect, not a product defect, and no test was marked passing
on the strength of a run that crashed during collection.

---

## 6. What was not verified, and why

| Not verified                         | Reason                                                                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Razorpay order, payment or refund    | No credentials. Provider calls are mocked throughout.                                                                                    |
| Email delivery to a real recipient   | No verified sending domain or credentials. All transports mocked.                                                                        |
| Production environment configuration | Requires production access, which is not authorised.                                                                                     |
| Backup and restore                   | Destructive recovery testing against real databases is forbidden by the brief.                                                           |
| Synthetic seed against `gymmy_dev`   | Not run; it would add eighteen accounts to a shared development environment. The fixture is exercised against in-memory MongoDB instead. |
| Deployed health of the Vercel app    | No deployment was performed.                                                                                                             |
