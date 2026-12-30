# GYMMY — Phase 5.3 Security Test Report

**Project:** GYMMY Unified Next.js Full-Stack Application  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Base Commit:** `7a8f1b5` (`main`)

---

## 1. Automated Test Suite Summary

All automated checks ran after the final code and test edit on isolated test databases (`tests/helpers/dbTestEnv.ts` / MongoMemoryReplSet) without modifying `gymmy_dev` or production data:

- **Command executed:** `npm run format; npm run typecheck; npm run lint; npm run format:check; npm test; npm run build`
- **Vitest result:** **25 passed (25) test files, 214 passed (214) tests, 0 failed, 0 skipped** (`106.33s`).
- **Build & Static Analysis:** `tsc --noEmit`, `eslint .`, `prettier --check .`, and `next build` (Next.js 16.5.3 Turbopack) all exited with code `0`.

---

## 2. Phase 5.3 & Remediated Phase 5.2 Test Files

### 2.1 New Security Suite: `tests/phase53-member-auth-entitlements.security.test.ts`

Covers end-to-end Next.js route-handler security, authentication, RBAC, IDOR, entitlements, session management, email change, and account deletion:

- **Restricted Registration & Member Login:**
  - Server-side `role: 'member'` assignment and rejection/ignoring of client-supplied role privileges.
  - Pending verification status (`pending_verification`, `emailVerified: false`) issuing restricted authenticated sessions (`verificationRequired: true`, `restrictedSession: true`, CSRF + HttpOnly cookies).
  - Admin/Super Admin accounts still blocked if unverified.
- **Entitlement Enforcement (`EntitlementService`):**
  - Unverified members blocked (`403 EMAIL_VERIFICATION_REQUIRED`) on both `'free'` and paid programme checks, trial activations, and protected nutrition checks (`OD-02`).
  - Verified members transition cleanly to `free` entitlement state without fabricated trials/paid access.
  - Suspended and deleted members blocked; `admin` and `super_admin` receive `403 FORBIDDEN` on member-only entitlement checks.
- **Owner-Scoped Session Management (`GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:sessionId`):**
  - Lists only authenticated user's active sessions with masked IPs and zero raw/hashed tokens.
  - Rejects cross-user session revocation attempts (IDOR).
  - Revoked sessions cannot refresh tokens or authenticate protected routes; revoking current session clears cookies; concurrent refresh attempts cannot both rotate.
- **Verified Email Change (`POST /api/v1/users/email-change`, `POST /api/v1/users/email-change/verify`):**
  - Enforces current password check, duplicate email protection, and cooldown rules.
  - Rolls back pending state safely if Resend email delivery fails (tested with mocked `fetch`).
  - Keeps authoritative email unchanged until single-use token verification; atomic verification swaps email, sets `emailVerified: true`, increments `tokenVersion`, revokes all sessions, clears cookies, and rejects token replay.
- **Safe Account Deletion (`DELETE /api/v1/users/account`):**
  - Enforces current password and `confirmation: 'DELETE'`.
  - Rejects `admin` and `super_admin` self-deletion (`403 FORBIDDEN` — `AUD-5.3-02` regression guard).
  - Rejects deletion with `409 SUBSCRIPTION_CANCEL_REQUIRED` when authoritative provider reports an active subscription.
  - On valid member deletion, anonymizes PII (`accountStatus: 'deleted'`), revokes all sessions and `RefreshRecovery` records inside replica-set transaction when supported, clears cookies, and prevents login/refresh/API reuse while preserving anonymized record identity.

### 2.2 Updated Existing Suites

- `tests/admin.security.test.ts`: Added `OD-01` & `AUD-5.3-01` assertions verifying regular `admin` is blocked (`403 FORBIDDEN`) from filtering/inspecting/modifying `member` accounts, viewing member records in `overview.recentRegistrations` / `recentActivity` / `/api/v1/admin/audit-logs`, and accessing `super_admin`-only financial stubs.
- `tests/auth.security.test.ts`: Updated to cover restricted member registration/session behaviour and preserved Super Admin/admin auth guarantees.
- `tests/admin-auth-and-dashboard.test.tsx`: Updated Admin UI component/auth tests for server-authoritative `runtimeContext` badge and `isSuperAdmin` member gating.
- `tests/model-indexes.integration.test.ts`: Added verification for `unique_pending_email_token_hash` partial unique index and User schema constraints.
- `tests/helpers/routeAgent.ts`: Updated `DELETE` body handling and `super_admin`-gated financial stub route test coverage.

---

## 3. Known Testing Boundaries

- Outbound transactional emails via Resend are verified using mocked `fetch` in the automated suite because live production Resend credentials and verified DNS domains are external to the local sandbox.
- Live `gymmy_dev` was inspected strictly read-only (`userCount: 1`, Super Admin intact); write tests ran solely against isolated Vitest test databases.
