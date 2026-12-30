# GYMMY Backend — Native Mobile Authentication Baseline Report

**Date:** 2026-12-30  
**Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Git Branch / HEAD:** `main` @ `d5b7d21` (`origin/main` aligned)

## 1. Repository & Pre-Existing Dirty File Inventory

Pre-existing uncommitted changes present before starting native mobile auth work (strictly preserved and excluded from commits):

- Modified:
  - `src/lib/validation/analytics.validation.ts`
  - `src/models/subscription.model.ts`
  - `tests/helpers/routeAgent.ts`
  - `tests/phase64-analytics-exports.security.test.ts`
- Untracked:
  - `src/app/api/v1/admin/jobs/`
  - `src/app/api/v1/admin/operations/`
  - `src/lib/api-handlers/operations.handlers.ts`
  - `src/services/jobs/`
  - `src/services/operations.service.ts`

## 2. Current Authentication Architecture Audit

- **Token Issuance (`src/services/auth.service.ts`):**
  - `AuthService.register`, `AuthService.login`, `AuthService.refresh`, `AuthService.changePassword`, and `AuthService.issueSessionForUser` already produce `tokens: { accessToken, refreshToken, csrfToken, rememberMe }`, `verificationRequired`, and `restrictedSession`.
- **HTTP Handlers (`src/lib/api-handlers/auth.handlers.ts`):**
  - Currently always call `setAuthCookies(res, env, tokens)` and omit `accessToken` and `refreshToken` from JSON responses.
  - `refresh` and `logout` currently read only `getRequestCookie(req, env.REFRESH_COOKIE_NAME)`.
- **Security Middleware (`src/lib/http/security.ts`, `src/lib/http/cors.ts`):**
  - `extractAccessToken` already supports both the HttpOnly `gymmy_access` cookie and `Authorization: Bearer <token>`.
  - `validateOriginHeader` validates `ALLOWED_ORIGINS` when browser `Origin`/`Referer` headers are sent; native mobile clients omit `Origin` and `Cookie`.
  - `validateCsrfProtection` (`csrfMode: 'auto'`) enforces `X-CSRF-Token` matching `gymmy_csrf` only when an auth cookie is present.
  - `cors.ts` does not yet include `X-Client-Platform` in `ALLOWED_HEADERS`.

## 3. Planned Backend Changes

1. Add strict `X-Client-Platform` header parsing (`web` default when absent; `'mobile'` for native mobile; `400 INVALID_CLIENT_PLATFORM` on unknown non-empty values).
2. Keep browser (`web`) behavior strictly HttpOnly cookie-only with zero JWTs/refresh tokens in JSON and zero body-token acceptance.
3. Support `X-Client-Platform: mobile` on `register`, `login`, `refresh`, `logout`, and `changePassword`:
   - Return `tokens: { accessToken, refreshToken, tokenType: 'Bearer', accessExpiresIn, rememberMe }` in JSON without setting HttpOnly auth or CSRF cookies.
   - Accept `{ refreshToken }` via strict Zod body validation on `refresh` (and optional `{ refreshToken? }` on `logout`).
   - Preserve single-flight refresh rotation, reuse/family revocation, `restrictedSession`, and `verificationRequired` flags identically across platforms.
4. Add `X-Client-Platform` to CORS `ALLOWED_HEADERS`.
5. Add dedicated Vitest security integration suite (`tests/mobile-auth.security.test.ts`) using isolated direct handler invocation without mutating pre-existing dirty test helpers.
