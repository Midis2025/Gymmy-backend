# GYMMY — Phase 5.3 Implementation Report

**Project:** GYMMY Unified Next.js Full-Stack Application  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Base Commit:** `7a8f1b5` (`main`)  
**Phase:** Phase 5.3 — Member Authentication, Session Management, Entitlement Foundation & Security Hardening

---

## 1. Implementation Scope

Phase 5.3 delivered the member authentication foundation, session management, server-authoritative entitlement service, verified email-change workflow, and safe account-deletion foundation without altering the existing working admin/Super Admin login architecture or production state.

---

## 2. Implemented Components by Layer

### 2.1 User Model, Token Utilities, Validation, Redaction & Email Service

- **User Schema (`src/models/user.model.ts`):**
  - Extended `ACCOUNT_STATUSES` with `'deleted'`.
  - Added fields: `pendingEmail`, `pendingEmailTokenHash` (`select: false` with partial unique index `unique_pending_email_token_hash` filtered on `{ pendingEmailTokenHash: { $type: 'string' } }`), `pendingEmailExpiresAt`, `pendingEmailSentAt`, `deletedAt`, and `anonymizedAt`.
  - Stripped all sensitive pending-email token and account fields in `stripSensitiveUserFields()`.
- **Token Utilities (`src/lib/auth/token.utils.ts`):**
  - Added `generateEmailChangeToken()` (32-byte CSPRNG) and domain-separated `hashEmailChangeToken()` (`email-change:v1:`).
- **Logging & Audit Safety (`src/lib/config/logger.ts`, `src/models/audit-log.model.ts`):**
  - Added `pendingEmailToken*` and `emailChangeToken` redaction paths and forbidden audit metadata keys so raw verification/email-change tokens never appear in logs or persisted audit documents.
- **Input Validation (`src/lib/validation/user.validation.ts`):**
  - Added `.strict()` Zod schemas: `requestEmailChangeSchema`, `verifyEmailChangeSchema`, and `deleteAccountSchema` (`confirmation: z.literal('DELETE')`).
- **Email Service (`src/services/email.service.ts`):**
  - Added `sendEmailChangeVerification()` (links to `/account/verify-email-change?token=...`) and `sendAccountDeletedNotification()`.
- **Shared DTO Types (`src/types/api.ts`, `src/lib/api/types.ts`):**
  - Added `RuntimeContextDto`, `EntitlementSnapshotDto`, `SessionItemDto`, and updated `AccountStatus`.

### 2.2 Restricted Member Authentication & Central Entitlements

- **Central Entitlement Service (`src/services/entitlement.service.ts`):**
  - Server-authoritative `EntitlementService` backed by a pluggable `MembershipStateProvider` (defaulting to `none` / `trialUsed: false`—no fabricated trials or active subscriptions).
  - Supports states: `restricted`, `free`, `trialing`, `active_paid`, `past_due`, `cancelled`, `expired`, `blocked` (`suspended` / `deleted`), and `not_member`.
  - Enforces `OD-02`: unverified members receive `403 EMAIL_VERIFICATION_REQUIRED` for both `'free'` and paid programmes, trials, and protected nutrition.
  - Enforces role boundary: `admin` and `super_admin` receive `403 FORBIDDEN` on member-only entitlement checks and cannot bypass member entitlement gates.
- **Request Security & Body Parsing (`src/lib/http/security.ts`, `src/lib/http/handler.ts`):**
  - Added `assertSessionAccountEligible()` allowing `member` + `pending_verification` as restricted authenticated sessions while rejecting `suspended`, `deleted`, and non-member `pending_verification` / `!emailVerified` accounts.
  - Added `'DELETE'` to `BODY_METHODS` in `src/lib/http/handler.ts` so `DELETE /api/v1/users/account` parses and validates its JSON body cleanly.
- **Auth Service & Handlers (`src/services/auth.service.ts`, `src/lib/api-handlers/auth.handlers.ts`):**
  - `register` issues restricted authenticated member sessions (`verificationRequired: true`, `restrictedSession: true`, `csrfToken` + HttpOnly cookies) with server-assigned `role: 'member'`.
  - `login`, `performRotation`, `recoverRotationFromRecord`, `verifyEmail`, `forgotPassword`, and `resetPassword` support restricted member sessions, block `deleted` accounts consistently, and preserve strict `emailVerified` enforcement for `admin` / `super_admin`.
  - `/api/v1/auth/me` returns authoritative `entitlement: EntitlementSnapshotDto` for members and `runtime: RuntimeContextDto` for non-member operators.

### 2.3 Owner-Scoped Session Management

- **Repositories (`src/repositories/session.repository.ts`, `src/repositories/refresh-recovery.repository.ts`):**
  - Added `listActiveByUserId()`, `revokeByIdForUser()`, and optional Mongoose `ClientSession` transaction support on `revokeAllForUser()` and `RefreshRecoveryRepository.deleteByUserId()`.
- **Endpoints (`src/app/api/v1/auth/sessions/route.ts`, `src/app/api/v1/auth/sessions/[sessionId]/route.ts`, `src/services/auth.service.ts`):**
  - `GET /api/v1/auth/sessions`: returns active sessions scoped strictly to the authenticated user with `maskIpAddress`, `deviceLabel`, `isCurrent`, and timestamps (never token hashes).
  - `DELETE /api/v1/auth/sessions/:sessionId`: enforces owner scoping, handles already-revoked sessions idempotently, clears cookies when revoking the current session, and emits `AUTH_SESSION_REVOKED` audit events.

### 2.4 Verified Email Change & Safe Account Deletion Foundation

- **Service & Handlers (`src/services/user-account.service.ts`, `src/lib/api-handlers/users.handlers.ts`):**
  - **Email Change (`POST /api/v1/users/email-change`, `POST /api/v1/users/email-change/verify`):**
    - Requires current password verification, cooldown checks, and Resend rollback if outbound verification email delivery fails before persisting active pending state.
    - Pending email never overwrites the authoritative `email` prior to verification.
    - Verification consumes the hashed single-use token atomically (with expiry enforcement), swaps `email`, sets `emailVerified: true`, increments `tokenVersion`, revokes all active sessions, and clears auth cookies.
  - **Account Deletion (`DELETE /api/v1/users/account`):**
    - Strictly limited to `user.role === 'member'` (`admin` and `super_admin` receive `403 FORBIDDEN`).
    - Requires current password and explicit `confirmation: 'DELETE'`.
    - Invokes authoritative subscription guard (`409 SUBSCRIPTION_CANCEL_REQUIRED` if an active subscription exists).
    - Atomically executes inside a MongoDB replica-set transaction when `supportsTransactions()` is true (with ordered fallback on standalone): anonymizes email/PII (`accountStatus: 'deleted'`, `deletedAt`, `anonymizedAt`, `$inc tokenVersion`), revokes all sessions (`revokeAllForUser`), deletes `RefreshRecovery` records (`deleteByUserId`), clears cookies, emits an audit log, and dispatches `sendAccountDeletedNotification()`.

### 2.5 OD-01 & Admin Console Updates

- Enforced member exclusion for regular `admin` across `admin.service.ts`, `admin.handlers.ts`, and `src/app/admin/{page,users/page,users/[id]/page}.tsx`, updated `AdminShell.tsx` to use server-provided `runtimeContext`, and hardened financial admin stubs to `['super_admin']`.
