# GYMMY — Phase 5.8 Final Integration Report

## Contact Workflows & Full Integration

**Mode:** local development and verification only. No commit, push, merge, deployment or
production change was performed.

---

## 1. Contact & enquiry system

### Data model

`src/models/enquiry.model.ts` adds the `enquiries` collection with `strict: 'throw'`.

| Field group     | Notes                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`          | `general`, `program`, `membership`, `support`; immutable                                                                                    |
| Contact details | `name`, `email`, `phone`, `subject`, `message`, `referenceSlug`                                                                             |
| Workflow        | `status` (new, open, awaiting_member, resolved, closed, spam), `priority`, `assignedToUserId`, `firstRespondedAt`, `resolvedAt`, `closedAt` |
| Provenance      | `submittedByUserId` when the sender was signed in; `submitterIpHash`; `submitterUserAgent` — all immutable                                  |
| Classification  | `spamSignals`, codes only, capped at 10                                                                                                     |
| Internal notes  | embedded, capped at `MAX_ENQUIRY_INTERNAL_NOTES` (50)                                                                                       |

The submitter's IP is stored **only** as an HMAC-SHA256 digest keyed with an existing
server secret. That is enough to correlate a burst without keeping an address in clear
text, and the digest is useless to anyone who only reads the database. There is no field
anywhere on this record for a password, a token or a payment reference.

Internal notes are embedded because they are bounded and are only ever read alongside their
enquiry. The member history rule — do not embed an open-ended history in a document — is
not in tension with this: the enquiry itself is the bounded unit.

Indexes: `{status, createdAt}`, `{type, status, createdAt}`, `{priority, status, createdAt}`,
`{assignedToUserId, status, createdAt}` for the admin queues, plus `{email, createdAt}` and
`{submitterIpHash, createdAt}` for duplicate and burst detection.

### Endpoints

| Method & path                                   | Access                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| `POST /api/v1/contact`                          | Public, `optionalAuth`, CSRF-exempt, 10 requests per window per IP  |
| `GET /api/v1/admin/enquiries`                   | `admin`, `super_admin`                                              |
| `GET /api/v1/admin/enquiries/analytics`         | `admin`, `super_admin`                                              |
| `GET /api/v1/admin/enquiries/:enquiryId`        | `admin`, `super_admin`                                              |
| `PATCH /api/v1/admin/enquiries/:enquiryId`      | `admin`, `super_admin`; reclassifying as spam is `super_admin` only |
| `POST /api/v1/admin/enquiries/:enquiryId/notes` | `admin`, `super_admin`                                              |

The public route is CSRF-exempt because an anonymous visitor has no session for an attacker
to act on, and submitting an enquiry grants nothing. Origin validation and the rate limit
remain in force.

### Spam protection

Four independent signals, all recorded as codes on the stored record:

| Signal                 | Trigger                                                              |
| ---------------------- | -------------------------------------------------------------------- |
| `honeypot_filled`      | The `website` field — never rendered for a human — contains anything |
| `excessive_links`      | More than three `http(s)://` occurrences in the message              |
| `duplicate_submission` | The same email and subject within ten minutes                        |
| `ip_burst`             | Ten or more submissions from the same hashed IP within an hour       |

A flagged submission is **stored** with `status: 'spam'` and answered with the identical
receipt a genuine submission receives, so an automated client learns nothing from the
response and a false positive is recoverable: a Super Admin can reclassify it.

### What the public endpoint returns

Exactly four fields: `id`, `type`, `receivedAt` and a fixed message. No administrative
field — `internalNotes`, `spamSignals`, `status`, `priority`, `submitterIpHash` — appears
in a public response.

### What this does not do

**No email is sent.** GYMMY has no outbound delivery channel wired to enquiries, and none
is claimed: the admin screen states plainly that replies are sent from the team mailbox and
that the record tracks status, priority and internal notes only. No auto-reply, no
notification and no SLA timer exists.

## 2. Administrative restrictions

`updateEnquirySchema` accepts only `status`, `priority` and `assignedToUserId`. Every field
the submitter typed — name, email, phone, subject, message, type — is rejected with a 400,
so the record of what was received cannot be rewritten after the fact. `spamSignals` and
`internalNotes` cannot be set directly either.

Assignment is validated against the user collection: an enquiry can only be assigned to an
**active administrator**; a member id or an unknown id is a 400.

Reclassifying an enquiry as spam is reserved for `super_admin`, so an ordinary admin cannot
bury a complaint.

Status changes and note additions are audited. The audit metadata carries the field names
and the status transition; it never carries the note body or the message text.

## 3. Analytics wiring

`EnquiryService.getAnalytics` groups the collection by status and by type. The member
analytics overview (Phase 5.7) previously reported
`enquiries: { tracked: false, total: null, open: null }`; it now runs a real aggregation and
reports `tracked: true` with live counts. The Phase 5.7 test expectation was updated
accordingly — a zero there now means "none recorded", not "not tracked".

## 4. Admin UI

`/admin/enquiries` provides the queue with server-side filtering by status, type, priority
and free-text search, an expandable detail view, status and priority controls, internal
notes, and a visible explanation when a submission carries spam signals. The navigation
entry was added and "Enquiries" was removed from the planned-modules list.

## 5. Integration verification — member journey

`tests/phase58-final-security-audit.security.test.ts` walks one member end to end and
asserts the state at each step:

1. The public catalogue is readable without a session.
2. Starting the trial moves the subscription record to `trialing`.
3. Enrolment creates a `program_enrollments` record.
4. A manual workout appears in `manual.totalWorkouts` and leaves
   `programSessions.totalCompleted` and `programCompletion[].completedCount` at zero.
5. A programme-session completion increments the programme figures while leaving the manual
   figure unchanged.
6. `/api/v1/member/overview` agrees with `/api/v1/member/progress`: two workouts in total,
   one active programme.
7. A contact submission from the signed-in member is linked to their account.

## 6. Integration verification — Super Admin journey

The same suite then signs in as Super Admin and asserts that the analytics overview, the
member profile, the services tab and the enquiry queue all describe that journey correctly,
and specifically that:

- a trial is counted under `trialing` and **not** under `activePaid`;
- `payments.capturedCount` is zero — trialing is not a purchase;
- the services tab reports `stage: 'enrolled'` and contains **no** `purchased` record;
- `nutrition.accessEventsTracked` is false — entitlement is not reported as consumption;
- the enquiry appears in the admin queue.

## 7. Frontend integration — what is and is not verified

The public marketing site is a **separate deployment** (`gymmy-beta.vercel.app`) and its
source is not present in this workspace. Therefore:

- **Verified here:** the admin UI in this repository (members, programmes, nutrition,
  enquiries), and the typed client functions in `src/lib/api/admin.ts` that a frontend would
  call, including `submitContactEnquiryApi`.
- **Not verified here, and not claimed:** that the public website's contact form, checkout
  page or catalogue pages are wired to these endpoints. No browser-level integration test
  was run against the public site, and no assertion in this repository covers it.

## 8. Verification

| Check                                                 | Result              |
| ----------------------------------------------------- | ------------------- |
| `npx tsc --noEmit`                                    | exit 0              |
| `tests/phase58-enquiries.security.test.ts`            | 19 tests, 19 passed |
| `tests/phase58-final-security-audit.security.test.ts` | 16 tests, 16 passed |

Verdict: **Phase 5.8 — PASS for the contact system and in-repository integration;
public-website integration remains unverified by design, because its source is not in this
workspace.**
