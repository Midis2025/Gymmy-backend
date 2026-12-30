# GYMMY — Phase 5.2 Remediation Report

**Project:** GYMMY Unified Next.js Full-Stack Application  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Base Commit:** `7a8f1b5` (`main`)  
**Target Development Database:** `gymmy_dev` (MongoDB Atlas non-production database)

---

## 1. Executive Summary

Stage A of Phase 5.2 Remediation + Phase 5.3 has resolved the blocking open decisions (`OD-01`, `OD-02`, `OD-06`) and brought both the Phase 5.2 architecture documentation and the codebase into alignment prior to Phase 5.3 implementation.

All remediations were implemented locally without touching production environment variables, production MongoDB, Vercel deployments, or Git history.

---

## 2. Remediated Findings & Architectural Decisions

### 2.1 `OD-01` — Admin Access Restriction on Member Records & Member Audit Logs

- **Documentation Remediation:** Updated `GYMMY_PHASE_5_2_MEMBER_PLATFORM_ARCHITECTURE.md`, `GYMMY_PHASE_5_2_API_CONTRACT.md`, `GYMMY_PHASE_5_2_SUPER_ADMIN_MEMBER_MANAGEMENT_DESIGN.md`, and `GYMMY_PHASE_5_2_OPEN_DECISIONS_AND_VERIFICATION.md` to record that regular `admin` accounts are prohibited from reading, filtering, or modifying `member` accounts and member-generated audit logs.
- **Backend Remediation:**
  - `src/services/admin.service.ts` and `src/lib/api-handlers/admin.handlers.ts`:
    - Regular `admin` queries passing `role=member` receive `403 FORBIDDEN`.
    - Regular `admin` calls to inspect (`getUserById`), update, or change status of a `member` account return `403 FORBIDDEN`.
    - Unfiltered `listUsers` and `overview.recentRegistrations` exclude `member` accounts when called by a regular `admin`.
    - `getOverview().recentActivity` and `listAuditLogs()` restrict `actorUserId` to non-member operator IDs (`['admin', 'super_admin']`) for regular `admin`, and reject explicit `actorUserId` queries targeting a member with `403 FORBIDDEN` (remediating `AUD-5.3-01`). `super_admin` retains full cross-role visibility.
- **Admin Financial Stub Hardening:** Updated `src/app/api/v1/admin/subscriptions/route.ts`, `src/app/api/v1/admin/payments/route.ts`, `src/app/api/v1/admin/trials/route.ts`, and `src/app/api/v1/admin/pricing/route.ts` (and `tests/helpers/routeAgent.ts`) to require `allowedRoles: ['super_admin']` while preserving `501 NOT_IMPLEMENTED` until Phase 5.6+.
- **Admin UI Alignment:** Updated `src/lib/api/admin.ts`, `src/app/admin/page.tsx`, `src/app/admin/users/page.tsx`, and `src/app/admin/users/[id]/page.tsx` so member filters/controls are gated behind `isSuperAdmin` and `'deleted'` account status badges render cleanly.

### 2.2 `OD-02` — Free & Paid Programme Enrolment Restriction for Unverified Members

- **Documentation Remediation:** Updated Phase 5.2 architecture, API contract, and open decisions documents to mandate that unverified (`pending_verification` / `emailVerified: false`) members are blocked from enrolling in **both** `'free'` and paid programmes, as well as trials and protected nutrition endpoints.
- **Backend Remediation:** Implemented the server-authoritative `EntitlementService` (`src/services/entitlement.service.ts`), rejecting unverified members with `403 EMAIL_VERIFICATION_REQUIRED` for both free and paid programmes, trial activations, and protected nutrition resources.

### 2.3 `OD-06` — Cross-Origin Cookie Architecture (`gymmy-beta.vercel.app` vs `gymmy-backend.vercel.app`)

- **Documentation Remediation:** Documented the cross-site cookie restriction boundary in `GYMMY_PHASE_5_2_OPEN_DECISIONS_AND_VERIFICATION.md`. HttpOnly authentication cookies remain `SameSite=Lax` (and `Secure` in production / configured cookie environments) and CSRF + Origin/CORS checks remain strict; no permissive `SameSite=None` weakening or wildcard CORS (`*`) was introduced.
- **Operational Impact:** Full cookie-authenticated browser flows between `https://gymmy-beta.vercel.app` and `https://gymmy-backend.vercel.app` require either merging the member frontend into the unified origin (`gymmy-backend.vercel.app`) or hosting frontend and backend under a shared eTLD+1 domain / same-origin proxy.

### 2.4 Hardcoded Admin Shell Database Badge Removed

- Replaced the hardcoded `Database: gymmy_dev` UI text in `src/components/admin/AdminShell.tsx` with a server-authoritative `RuntimeContextDto` returned by `/api/v1/auth/me` for non-member operators and stored in `src/lib/auth/AuthProvider.tsx`:
  - Production: renders `Environment: production` without exposing internal DB labels.
  - Development / Test: renders `Env: <env> · DB: <databaseLabel>`.
  - Pre-load state: neutral fallback before session hydration completes.

### 2.5 Stub Replacement vs. Preservation

- Replaced `501 NOT_IMPLEMENTED` stubs on `GET /api/v1/auth/sessions` and `DELETE /api/v1/users/account` with full Phase 5.3 implementations.
- Preserved `501 NOT_IMPLEMENTED` stubs on Phase 2 business modules (subscriptions, payments, trials, pricing, etc.) while ensuring financial admin stubs enforce `super_admin` RBAC.

---

## 3. Updated Phase 5.2 Documentation Files

- `GYMMY_PHASE_5_2_MEMBER_PLATFORM_ARCHITECTURE.md`
- `GYMMY_PHASE_5_2_DATABASE_SCHEMA_DESIGN.md`
- `GYMMY_PHASE_5_2_API_CONTRACT.md`
- `GYMMY_PHASE_5_2_OPEN_DECISIONS_AND_VERIFICATION.md`
