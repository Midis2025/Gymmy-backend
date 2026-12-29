# Authentication Architecture & Cookie Deployment Topology

**Stage:** Phase 1 / Stage 6.3 (updated for the unified Next.js application)  
**Frontend Origin:** `https://gymmy-beta.vercel.app/`

---

## 1. Deployment Topology & Browser Cookie Decision

Because `vercel.app` is listed on the **Public Suffix List (PSL)**, `https://gymmy-beta.vercel.app` and any separate `https://<backend>.vercel.app` or third-party host (`onrender.com`, `railway.app`) are treated by browsers as **cross-site**, not same-site.

| Topology                                                                                                   | Cookie Attributes                                                                    | Browser Compatibility                                                                 | Recommendation                                                                                                                                        |
| :--------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Same-Origin Reverse Proxy** _(e.g. Next.js `rewrites()` on `https://gymmy-beta.vercel.app/api/v1/*`)_ | `HttpOnly`, `Secure`, `SameSite=Lax`, host-only (no `COOKIE_DOMAIN`)                 | **Highest** — first-party cookies; immune to Safari ITP & third-party cookie blocking | **Recommended** for `vercel.app` beta/preview                                                                                                         |
| **2. Same-Site Custom Subdomains** _(e.g. `https://gymmy.com` + `https://api.gymmy.com`)_                  | `HttpOnly`, `Secure`, `SameSite=Lax`, `COOKIE_DOMAIN=.gymmy.com`                     | **High** — shares registrable eTLD+1 (`gymmy.com`); not treated as third-party        | **Recommended** for custom production domain                                                                                                          |
| **3. Cross-Site Separate Origins** _(e.g. `https://gymmy-beta.vercel.app` -> `https://api.example.com`)_   | `HttpOnly`, `Secure`, `SameSite=None`                                                | **Degraded** — blocked/partitioned by Safari ITP, Chrome Privacy Sandbox, Firefox ETP | **Not recommended** for production; supported only via explicit `COOKIE_SAME_SITE=none` + `COOKIE_SECURE=true`                                        |
| **4. Unified Next.js App (current)** _(UI and `/api/v1` on one origin, `http://localhost:3000` locally)_   | `HttpOnly`, `Secure=false` locally / `true` in production, `SameSite=Lax`, host-only | **Highest** — genuinely first-party; no proxy or CORS exception needed                | **Current architecture.** Stage 6.2 merged the Express backend into the Next.js app, so topology 1 is now structural rather than a deployment choice. |

> **Critical Prerequisite:** Never fall back to storing access or refresh tokens in `localStorage` or `sessionStorage`. When deploying against `https://gymmy-beta.vercel.app`, configure a same-origin `/api/v1/*` proxy rewrite or custom subdomains under a shared registrable domain so `SameSite=Lax` first-party cookies work reliably across all browsers.

---

## 2. Password Hashing

- Algorithm: **Argon2id** (`argon2@0.45.3`), `memoryCost: 65536` (64 MiB), `timeCost: 3`, `parallelism: 1`.
- Unknown-email timing mitigation: `verifyDummyPassword()` executes an Argon2id verification against a startup-generated dummy hash when an email is not found.

---

## 3. Token & Session Lifecycle

- **Access Token (JWT, `HS256`):**
  - Short TTL (`JWT_ACCESS_EXPIRES_IN=15m`), signed with `JWT_ACCESS_SECRET` using explicit `algorithm: 'HS256'`, `issuer`, `audience`, `subject`, `jwtid`, and claims `{ sid, tv, role }`.
  - `verifyAccessToken()` enforces `algorithms: ['HS256']`, exact `issuer`/`audience`, and Zod schema validation.
  - `requireAuth` resolves the user from MongoDB, verifies `accountStatus === 'active'`, `user.tokenVersion === claims.tv`, and checks `SessionRepository.findActiveById(claims.sid, user._id, now)`.
- **Refresh Token (Opaque CSPRNG + HMAC-SHA256):**
  - 48-byte (`384`-bit) CSPRNG `base64url` token; stored in MongoDB solely as `HMAC-SHA256(REFRESH_TOKEN_SECRET, rawToken)`.
  - Scoped to `Path=/api/v1/auth` in `gymmy_refresh` `HttpOnly` cookie.
- **Atomic Rotation, Concurrency Separation, Crash Recovery & Idempotency (`POST /api/v1/auth/refresh`):**
  - `SessionModel` tracks `rotationStatus: 'active' | 'rotating' | 'rotated' | 'revoked'`, `rotationStartedAt`, bounded `rotationLeaseExpiresAt` (`REFRESH_ROTATION_LEASE_MS`, default `5000` ms), and `rotationIdempotencyKeyHash`.
  - **In-Process & Cross-Instance Idempotent Coordination:**
    - Clients are recommended to combine browser-side single-flight coordination (`navigator.locks` / shared promise + `BroadcastChannel`) with a high-entropy `Idempotency-Key` (`16..128` safe chars, `>= 6` distinct chars) reused across retries of the same logical refresh operation.
    - Same-process concurrent calls sharing the same `Idempotency-Key` coalesce onto the single in-flight rotation promise; cross-instance concurrent calls sharing the same key poll briefly (~`300` ms) and recover seamlessly from `RefreshRecoveryModel` once `S2` is created.
    - Concurrent calls without a matching key while `rotationLeaseExpiresAt > now` receive `401 REFRESH_IN_PROGRESS` **without** clearing auth cookies and **without** revoking `familyId`.
  - **Bounded Encrypted Crash Recovery (`RefreshRecoveryModel`):**
    - Before creating `S2`, keyed rotations persist an **AES-256-GCM** encrypted recovery payload (keyed via HKDF-SHA256 from `REFRESH_RECOVERY_SECRET ?? REFRESH_TOKEN_SECRET`, bound via AAD to `userId|sourceSessionId|targetSessionId|familyId|idempotencyKeyHash`) with a short bounded TTL (`REFRESH_RECOVERY_TTL_MS`, default `120000` ms, max `300000` ms).
    - Recoveries after crashes following `S2` creation, crashes after `S1` finalisation, or HTTP timeouts reuse the exact existing `S2` (zero duplicate active sessions) ONLY when `S2` is still `'active'` and unexpired, the user account is `'active'`, `passwordChangedAt` has not invalidated `S2`, and the recovery record has not expired.
    - Stale-lease recovery (`rotationLeaseExpiresAt <= now`) atomically acquires an exclusive recovery lease, revokes any orphaned pre-recovery `S2`, and rolls `S1` back safely.
    - Downstream rotation (`T2 -> T3`), `logout`, `logout-all`, family revocation, and account suspension eagerly delete associated recovery records.
  - **Confirmed Replay Detection:** Presenting a rotated token without a valid matching recovery record (omitted key, different `Idempotency-Key`, expired recovery TTL, or post-`T2` consumption) triggers immediate family-wide revocation (`revokeFamily`), `AUTH_REFRESH_REUSE_DETECTED` audit logging, cookie clearing, and `401 REFRESH_TOKEN_REUSED` — with **zero** time-based replay grace window.
  - **Logged-out / Revoked / Expired Tokens:** Tokens revoked via `logout`/`logout-all` (`rotationStatus: 'revoked'`, `replacedBySessionId: null`) return `401 SESSION_REVOKED`; expired tokens return `401 REFRESH_TOKEN_EXPIRED`.

---

## 4. CSRF, Origin Validation & Rate Limiting

- **Origin / Referer Validation:** State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) with `Origin` or `Referer` headers must match `ALLOWED_ORIGINS` (never trusting `X-Forwarded-Host` or wildcard `*`).
- **Double-Submit CSRF Token:** The `gymmy_csrf` cookie must match the `X-CSRF-Token` header, compared with `crypto.timingSafeEqual`. Three modes are available per route:
  - `auto` (default) — enforced whenever the request carries a session cookie. Used by every authenticated state-changing route.
  - `required` — always enforced, even with no session. Used by `POST /auth/initial-setup`, so first-time Super Admin creation cannot be triggered cross-site before any session exists. Fetch a token first with `GET /api/v1/auth/csrf`.
  - `exempt` — `POST /auth/login` and `POST /auth/register`, which have no session to protect and are instead guarded by Origin validation and rate limiting.
- **Rate Limiting:** A **distributed MongoDB-backed fixed-window limiter** (`src/lib/http/rateLimit.ts`, `rate_limits` collection) replaces `express-rate-limit`, which was process-local and therefore meaningless across serverless instances. Separate key prefixes are applied to `/auth/initial-setup`, `/auth/register`, `/auth/login`, `/auth/refresh` (double quota) and `/admin/invitations/accept`, each configured by `AUTH_RATE_LIMIT_WINDOW_MS` and `AUTH_RATE_LIMIT_MAX`.
  - The counter is incremented with a single atomic `findOneAndUpdate` upsert, so concurrent instances cannot race past the limit, and expired windows are reclaimed by a TTL index rather than by application code.
  - **Fail-closed:** if the shared counter cannot be consulted (MongoDB not connected, or the update throws), these endpoints return `503 RATE_LIMIT_UNAVAILABLE` instead of degrading to a process-local counter. A per-instance fallback would silently multiply the effective quota by the number of warm instances — removing brute-force protection exactly when the platform is already unhealthy.
  - A `429` response carries `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` and `Retry-After` so clients can back off rather than retry straight back into the wall.

---

## 5. Where Authentication Runs

Since Stage 6.2 authentication is part of the Next.js application, not a separate service:

- Every `/api/v1` Route Handler declares `runtime = 'nodejs'` and `dynamic = 'force-dynamic'`. The Node runtime is required by Mongoose and by Argon2id; neither can run on the Edge runtime.
- Cookies are issued and cleared by `src/lib/auth/cookie.utils.ts` on the `NextResponse`, not by an Express middleware.
- The shared pipeline in `src/lib/http/handler.ts` applies Origin validation, CSRF, body limits, the database connection, rate limiting, authentication and RBAC in a fixed order; a handler body cannot run if any of them fails.
- `src/lib/auth/AuthProvider.tsx` is the browser-side session context. It holds no tokens — it reads `GET /api/v1/auth/me` and reacts to 401s. Tokens exist only in `HttpOnly` cookies and are never placed in `localStorage` or `sessionStorage`.

### Cross-instance rotation coordination

`AuthService.inFlightRefreshes` is a **process-local fast path only**: it coalesces concurrent
refreshes that share an `Idempotency-Key` inside one instance. It is not the coordination
mechanism. Correctness across instances rests entirely on database state — the atomic
`active -> rotating` claim with a bounded `rotationLeaseExpiresAt` lease, the encrypted
`refresh_recoveries` records, and family-wide revocation. A second instance that misses the
in-process map simply follows the database path and reaches the same outcome.
