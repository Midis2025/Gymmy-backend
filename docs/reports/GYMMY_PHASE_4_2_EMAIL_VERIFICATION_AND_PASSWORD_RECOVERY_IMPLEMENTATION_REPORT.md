# GYMMY — Phase 4.2 Email Verification & Password Recovery Implementation Report

| Field                    | Value                                                                                     |
| :----------------------- | :---------------------------------------------------------------------------------------- |
| Workspace                | `C:\Users\pc\Desktop\gymmy-backend`                                                       |
| Framework                | Unified Next.js `16.5.3` App Router (`React 19.1.0`, `TypeScript 5.8`, `Mongoose 9.13.7`) |
| Production Origin        | `https://gymmy-backend.vercel.app`                                                        |
| Git Branch / Base Commit | `main` (`12c47cc`) — zero commit, push, or deploy performed                               |

---

## 1. Features Implemented

1. **Email Verification on Registration & Atomic Verification (`POST /api/v1/auth/verify-email`):**
   - Registration (`AuthService.register`) generates a 32-byte CSPRNG verification token (`generateVerificationToken`), persists only its domain-separated HMAC-SHA256 hash (`email-verify:v1:...`), expiration timestamp (`EMAIL_VERIFICATION_TTL_MS`, default 30 min), and `emailVerificationSentAt` on `UserModel`, then sends the Gymmy verification email outside any DB transaction.
   - `verifyEmail` hashes the inbound token, atomically consumes it in one `UserModel.findOneAndUpdate` (`accountStatus: { $ne: 'suspended' }`), sets `emailVerified: true`, `emailVerifiedAt`, `accountStatus: 'active'`, clears `emailVerificationTokenHash` and `emailVerificationExpiresAt`, and blocks suspended or replayed tokens.
2. **Enumeration-Safe Resend Verification (`POST /api/v1/auth/resend-verification`):**
   - Always returns generic HTTP `200` (`accepted: true`) for existing, already-verified, suspended, and non-existent emails.
   - Enforces distributed per-IP (`auth-resend-verify-ip`) and per-account-hash (`auth-resend-verify-acct`, 5/hour default) MongoDB rate limits **before** user lookup.
   - Enforces cooldown (`EMAIL_VERIFICATION_COOLDOWN_MS`, default 60 s), invalidates any previous verification token, and rolls back `emailVerificationSentAt` & undelivered token hashes if the email provider fails transiently.
3. **Forgot Password (`POST /api/v1/auth/forgot-password`) & Secure Password Reset (`POST /api/v1/auth/reset-password`):**
   - `forgotPassword` is enumeration-safe, applies distributed per-IP + per-account-hash hourly limits before DB lookup, enforces 60 s cooldown, generates a 32-byte CSPRNG token stored as a domain-separated HMAC hash (`password-reset:v1:...`, 30 min TTL), invalidates prior unused reset tokens, and sends links built exclusively from server-side `env.FRONTEND_URL`.
   - `resetPassword` enforces `recoveryPasswordSchema` (**min 12 chars**, max 128 chars, whitespace & diversity check, common-password rejection, confirmation match), hashes with **Argon2id**, atomically consumes the reset token + increments `tokenVersion` + updates `passwordChangedAt`, revokes all `SessionModel` rows & `RefreshRecoveryModel` records for the user, clears auth cookies, and sends a security notification email.
4. **Authenticated Password Change Security Notification (`POST /api/v1/auth/change-password`):**
   - Preserves existing `tokenVersion` increment + session revocation + credential rotation and dispatches the branded `"Security alert: Your Gymmy password was changed"` notification email.

---

## 2. Database Schema Changes (`src/models/user.model.ts`)

Added backward-compatible fields (safe defaults; existing `super_admin` and active `admin`/`member` users remain `emailVerified: true` / `accountStatus: 'active'` with zero downgrades):

- `emailVerifiedAt` (`Date | null`, default `null`)
- `emailVerificationTokenHash` (`string | null`, `select: false`, default `null`, stripped in `toJSON`/`toObject`)
- `emailVerificationExpiresAt` (`Date | null`, default `null`)
- `emailVerificationSentAt` (`Date | null`, default `null`)
- `passwordResetTokenHash` (`string | null`, `select: false`, default `null`, stripped in `toJSON`/`toObject`)
- `passwordResetExpiresAt` (`Date | null`, default `null`)
- `passwordResetSentAt` (`Date | null`, default `null`)

Added partial unique indexes (and **no TTL indexes** on `users`, avoiding unintended user deletion):

- `unique_email_verification_token_hash` (`partialFilterExpression: { emailVerificationTokenHash: { $type: 'string' } }`)
- `unique_password_reset_token_hash` (`partialFilterExpression: { passwordResetTokenHash: { $type: 'string' } }`)

---

## 3. API Endpoints Added / Implemented

- `POST /api/v1/auth/verify-email` (replaces 501 stub)
- `POST /api/v1/auth/resend-verification` (new Next.js App Router route + OPTIONS)
- `POST /api/v1/auth/forgot-password` (replaces 501 stub)
- `POST /api/v1/auth/reset-password` (replaces 501 stub)

All 4 route modules declare `export const runtime = 'nodejs'` and `export const dynamic = 'force-dynamic'`.

---

## 4. Frontend Pages Added / Enhanced

- Enhanced [login page](<file:///C:/Users/pc/Desktop/gymmy-backend/src/app/(auth)/admin/login/page.tsx>): added `Forgot password?` link (`/admin/forgot-password`) and inline `"Resend verification email"` action when sign-in receives `403 EMAIL_VERIFICATION_REQUIRED`.
- Created `/admin/forgot-password` ([page.tsx](<file:///C:/Users/pc/Desktop/gymmy-backend/src/app/(auth)/admin/forgot-password/page.tsx>)): email validation, loading state, generic success confirmation, rate-limit feedback.
- Created `/admin/reset-password` ([page.tsx](<file:///C:/Users/pc/Desktop/gymmy-backend/src/app/(auth)/admin/reset-password/page.tsx>)): `Suspense` query-token reader, live 12-char strength checklist, show/hide toggles, invalid/expired link recovery path, sign-in redirect link.
- Created `/admin/verify-email` ([page.tsx](<file:///C:/Users/pc/Desktop/gymmy-backend/src/app/(auth)/admin/verify-email/page.tsx>) + [verifyEmailDedup.ts](file:///C:/Users/pc/Desktop/gymmy-backend/src/lib/auth/verifyEmailDedup.ts)): React 19 StrictMode-deduplicated one-time auto-verification, progress/success/error states, inline resend verification form.

---

## 5. Email Templates & Resend Reliability (`src/services/email.service.ts`)

Implemented responsive Gymmy-branded HTML + fallback plain-text (`text`) templates for:

1. Initial email verification (`sendEmailVerification`)
2. Resend email verification (`sendResendVerification`)
3. Password reset request (`sendPasswordReset`)
4. Password changed security notification for both reset & authenticated change (`sendPasswordChangedNotification`)
5. Existing administrator invitation (`sendAdminInvitation`, preserved)

Implemented bounded retry (`EMAIL_MAX_RETRIES`, default `2`) on `429`/`5xx`/network faults with Resend `Idempotency-Key`, `AbortController` timeout (`EMAIL_REQUEST_TIMEOUT_MS`, default `8000` ms), immediate fail on `4xx` rejections, invalid `EMAIL_FROM` guard, zero raw tokens in logger metadata, and explicit `accepted` vs actual inbox delivery semantics.

---

## 6. Environment Variables (`src/lib/config/env.ts` & `.env.example`)

All new variables are optional with production-safe defaults (`FRONTEND_URL` remains the single trusted base URL for all email action links):

- `EMAIL_VERIFICATION_TTL_MS` (`1800000`), `EMAIL_VERIFICATION_COOLDOWN_MS` (`60000`), `EMAIL_VERIFICATION_RESEND_MAX_PER_HOUR` (`5`)
- `PASSWORD_RESET_TTL_MS` (`1800000`), `PASSWORD_RESET_COOLDOWN_MS` (`60000`), `PASSWORD_RESET_MAX_PER_HOUR` (`5`)
- `EMAIL_REQUEST_TIMEOUT_MS` (`8000`), `EMAIL_MAX_RETRIES` (`2`)

---

## 7. Security Controls & Validation Results

- Focused Phase 4.2 suite (`phase42-verification-and-recovery.security.test.ts` + `phase42-recovery-ui.test.tsx`): **2 files, 10 tests passed**.
- Complete Vitest suite (`npm test`): **24 test files passed (24), 205 tests passed (205), 0 failed, 0 skipped**.
- `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`: all exited **`0`**.

---

## 8. Known Limitations

1. **Resend live inbox delivery not executed in automated tests:** Email dispatch is verified against mocked HTTP Resend responses (`fetch` stubs) in Vitest; live delivery requires configured `RESEND_API_KEY` + verified sender domain in `EMAIL_FROM`.
2. **Synchronous email latency on `forgot-password` / `resend-verification`:** See Phase 4.3 Security Audit §3 regarding HTTP response timing vs provider durability tradeoffs.
