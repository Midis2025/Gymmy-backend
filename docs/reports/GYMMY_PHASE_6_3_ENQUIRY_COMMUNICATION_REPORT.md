# GYMMY — Phase 6.3 Enquiry and Communication Report

**Date:** 30 December 2026
**Status:** Implemented and locally tested. Email delivery is **mocked**; nothing was sent.

---

## 1. Enquiry management

Directory, detail, search and filtering, status management, priority, assignment, internal
notes, **follow-up scheduling**, **resolution tracking**, spam review and enquiry analytics
are implemented over `src/models/enquiry.model.ts` and the Phase 5.8 handlers, extended
with `followUpDueAt`, `followUpRemindedAt`, `resolvedAt` and `resolutionSummary`.

The partial index `pending_followup_reminders` bounds the follow-up query to enquiries that
are actually due, so the background job reads a small, indexed slice rather than scanning.

## 2. Email

`src/services/enquiry-mail.service.ts` wraps five templates added to
`src/services/email.service.ts`:

1. customer acknowledgement,
2. administrator notification of a new enquiry,
3. assignment notification,
4. follow-up reminder,
5. resolution notice.

Delivery is recorded in `email_deliveries`, successes and failures alike, with
`unique_email_idempotency_key` preventing a retry from sending twice. A send that cannot
proceed because no provider is configured is recorded as **suppressed**, with the reason —
it is never recorded as delivered.

## 3. Background follow-up processing

`src/services/jobs/enquiry-followup.job.ts` resolves the assignee (or fallback staff) once,
sends through the mail service, treats `suppressed` as handled with the note
`EMAIL_NOT_CONFIGURED`, and stamps `followUpRemindedAt` conditionally so a concurrent run
cannot double-send. See the Phase 6.5 report for the job framework's guarantees.

## 4. What is not claimed

| Claim                                   | Status                                          |
| --------------------------------------- | ----------------------------------------------- |
| Template rendering and delivery logging | **Implemented**, **locally tested**             |
| Retry and idempotency behaviour         | **Locally tested**                              |
| Resend transport                        | **Mocked** in every test                        |
| A real email sent to a real recipient   | **Never happened**                              |
| Verified sending domain                 | **Blocked** — no verified domain or credentials |

No email was sent to any address, synthetic or genuine, at any point.

## 5. Verification

| Check                                                  | Result           |
| ------------------------------------------------------ | ---------------- |
| `tests/phase63-enquiry-communication.security.test.ts` | **19 / 19 pass** |

**Phase 6.3 — PASS (email mocked).**
