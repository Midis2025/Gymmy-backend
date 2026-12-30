# GYMMY — Phase 5.7 Implementation Report

## Super Admin Management, Members Management & Admin CMS

**Scope:** a dedicated Members Management surface, database-backed member analytics, a
twelve-tab member detail view, administrative notes, and a programme/nutrition CMS.
**Mode:** local development and verification only. No commit, push, merge, deployment or
production change was performed.

---

## 1. The Members Management page is a distinct surface

`/admin/members` is **not** the existing users list. `/admin/users` continues to manage
accounts of every role; `/admin/members` is a Super Admin view of member records alone,
combining analytics, a server-side directory, and per-member detail.

The separation is enforced in the service: `resolveMember` returns `404 MEMBER_NOT_FOUND`
for a user whose role is not `member`, so an administrator record can never be read through
this surface.

## 2. Server-authoritative access control

Every `/api/v1/admin/members/*` endpoint is declared `allowedRoles: ['super_admin']` in the
handler factory, so the pipeline rejects a regular admin before the handler body runs; and
`MemberManagementService.assertSuperAdmin` repeats the check inside the service, so a future
handler that forgets the role list still cannot read member data.

Navigation hiding is a convenience only. `AdminShell` filters the Members entry for a
non-super-admin and the page renders a notice instead of fetching, but both are cosmetic —
the test suite asserts 403 directly against the API with a regular admin's session.

## 3. Analytics are read from MongoDB

`getAnalyticsOverview` aggregates `users`, `subscriptions`, `trial_consumptions`,
`program_enrollments`, `payments` and `workout_logs`. Nothing is hard-coded. The test
suite asserts the figures change when records are inserted.

Business concepts are kept apart rather than merged into one status:

- member counts (total, verified, pending, active, suspended, deleted, new registrations)
- subscription counts by status, plus trials ever started — a trial is never counted as an
  active paid subscription
- programme enrolment counts by status
- payment counts and paise totals by status, including refunds, with `pendingCount`
  separate from captured
- workouts split into `manualLogged` and `programSessionsCompleted`
- `enquiries: { tracked: false, total: null, open: null }` — Phase 5.8 owns the enquiry
  collection, so the figure is reported as untracked rather than as a misleading zero

## 4. Directory without N+1 queries

`listMembers` pages `users` first, then issues a fixed number of bounded `$in` queries and
aggregations covering that page only — never one query per row. Filters that live in
another collection (subscription status, plan code, enrolment status) resolve to an
intersected id set capped by `MAX_RELATED_FILTER_IDS = 5000`; past the cap the request is
refused with `400 FILTER_TOO_BROAD` rather than silently serving a truncated page.

Search, filtering, sorting and pagination are all server-side. `limit` is capped at 100.
The query schema is `.strict()`, so an unknown parameter such as `role=super_admin` is a
400 rather than an ignored field.

## 5. Member detail — twelve tabs

`/admin/members/[memberId]` renders Overview, Personal Profile, Registration &
Verification, Services & Purchases, Programme Enrolments, Nutrition Access, Subscription &
Membership, Payment History, Workout & Progress, Activity History, Account & Security and
Administrative Notes. Each tab fetches only its own slice, so opening a member never pulls
every related record into one browser request.

### Untracked facts are labelled, not invented

| Concept                                         | Reported as                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------- |
| Registration source                             | `registrationSourceTracked: false`, value `null`                                |
| Nutrition guide reads                           | `accessEventsTracked: false` — entitlement is shown, consumption is not claimed |
| Last login                                      | `lastLoginTracked`, with the value omitted when false                           |
| Enquiries                                       | `tracked: false`, totals `null`                                                 |
| Page views, service selection without enrolment | listed in `untrackedConcepts`                                                   |

The Services & Purchases tab distinguishes the stages `viewed`, `selected`, `registered`,
`enrolled`, `purchased`, `active`, `expired`, `cancelled` and `untracked`, and only emits a
stage the stored records actually support. No purchase or service is inferred.

### What is never exposed

Password hashes, verification tokens, access tokens, refresh tokens and token hashes are
absent from every DTO on this surface. Payment rows carry provider identifiers, amounts and
a `signatureVerified` flag — never card data, secrets or signatures.

## 6. Administrative writes cannot fabricate state

`updateAdminMemberSchema` accepts only `name`, `fitnessLevel`, `preferredEnvironment` and
`weeklyGoalSessions`, and is `.strict()`. `email`, `role`, `accountStatus`,
`emailVerified`, `passwordHash` and every token field are rejected with a 400. Status
changes continue to use the existing dedicated endpoint, keeping their own confirmation and
audit path.

There is no administrative route in the codebase that writes a payment or subscription
state. The member payment and subscription endpoints are `GET` only; a `PATCH` to either
does not resolve to any route. Provider-authoritative financial state is written solely by
verified Razorpay responses and signed webhook events.

Sensitive actions are audited (`ADMIN_MEMBER_PROFILE_UPDATED`, note create and archive).
Note bodies are deliberately **not** copied into audit metadata.

## 7. Administrative notes

`src/models/admin-note.model.ts` adds the `admin_notes` collection with author name and
role snapshots and five categories. Notes are archived, never deleted. They are returned
only by `/api/v1/admin/members/:memberId/notes` under `super_admin`; no member-facing
endpoint returns them, which the test suite asserts against the member dashboard payload.

`AdminNote` is registered in `registeredModels`, so its indexes are created by the standard
initialisation path.

## 8. Admin CMS

`CatalogueAdminService` writes to the **existing** `programs` and `nutrition_guides`
collections that the public catalogue reads. No parallel collection was created, which the
test suite asserts by counting documents after an edit.

| Rule                                 | Implementation                                                                                                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New content is a draft               | `createProgramSchema` has no `status` field; a create always writes `draft`                                                                                                         |
| Publishing is separate and audited   | `PATCH …/status` with its own audit action per transition                                                                                                                           |
| A programme needs content to publish | Publishing an empty programme is `409 PROGRAM_NOT_PUBLISHABLE`                                                                                                                      |
| Archiving cannot strand members      | Refused with `409 PROGRAM_HAS_ACTIVE_ENROLLMENTS` while active enrolments exist                                                                                                     |
| Duplicate slugs                      | `409 PROGRAM_SLUG_TAKEN` / `409 NUTRITION_GUIDE_SLUG_TAKEN`, not a 500                                                                                                              |
| Public reflection                    | Because the CMS writes the catalogue's own collection, a publish is visible on the public API immediately — asserted by a test that reads `/api/v1/programs/:slug` before and after |

Reads are available to `admin` and `super_admin`; every write is `super_admin` only, checked
by the pipeline and again in the service.

The editors store the content an administrator enters. They do not author routines or
nutritional guidance of their own.

## 9. Navigation

`AdminShell` now lists Dashboard, Members, Programmes, Nutrition, Users, Administrators,
Audit Logs and Account Settings, and the stale "Phase 2 Modules — Planned" list was reduced
to the modules that genuinely remain unbuilt (Subscriptions, Payments, Enquiries). Brand
identity, responsive drawer behaviour and the runtime badge are unchanged.

## 10. Files

**Created:** `src/models/admin-note.model.ts`,
`src/lib/validation/member-management.validation.ts`, `src/lib/validation/cms.validation.ts`,
`src/services/member-management.service.ts`, `src/services/catalogue-admin.service.ts`,
`src/lib/api-handlers/member-management.handlers.ts`, `src/lib/api-handlers/cms.handlers.ts`,
18 route files under `/api/v1/admin/members`, `/api/v1/admin/programs` and
`/api/v1/admin/nutrition`, `src/app/admin/members/page.tsx`,
`src/app/admin/members/[memberId]/page.tsx`, the programme and nutrition CMS pages, and
`ContentEditorFields`, `ProgramEditor`, `NutritionGuideEditor`.

**Modified:** `src/lib/config/models.ts` (now 16 registered models),
`src/types/api.ts`, `src/lib/api/types.ts`, `src/lib/api/admin.ts`,
`src/components/admin/AdminShell.tsx`, `tests/helpers/routeAgent.ts`,
`tests/models.unit.test.ts`, `tests/admin.security.test.ts`.

The 501 stubs at `/api/v1/admin/programs` and `/api/v1/admin/nutrition` were replaced by
real implementations. The financial stubs (`/payments`, `/pricing`, `/subscriptions`,
`/trials`) are untouched and still answer 501 under `super_admin`.

## 11. Verification

| Check                                              | Result                |
| -------------------------------------------------- | --------------------- |
| `npx tsc --noEmit`                                 | exit 0                |
| `tests/phase57-member-management.security.test.ts` | 20 tests, 20 passed   |
| Full suite after Phase 5.7                         | 306 tests, 306 passed |

Verdict: **Phase 5.7 — PASS.**
