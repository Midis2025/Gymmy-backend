# GYMMY — FRONTEND INTEGRATION AUDIT

**Audit Date:** 2026-12-29  
**Target Deployed Frontend:** `https://gymmy-beta.vercel.app/`  
**Backend Workspace:** `C:\Users\pc\Desktop\gymmy-backend`  
**Audit Basis:** Publicly accessible SSR HTML responses, Next.js React Server Component (RSC) payloads, and 34 client-side JavaScript bundles fetched from `https://gymmy-beta.vercel.app/`.

> [!IMPORTANT]
> **Source Code & Browser Tool Availability Notice**
>
> - A local Next.js frontend repository was **not found** in `C:\Users\pc\Desktop\gymmy-backend`, `C:\Users\pc\Desktop`, `C:\Users\pc\Documents`, `C:\Users\pc\Downloads`, or other checked local directories (`OneDrive`, `source`, `repos`, `projects`, `C:\projects`, `C:\dev`).
> - Live browser automation via Chrome DevTools could not connect because Chrome was not running with remote debugging enabled (`DevToolsActivePort` missing at `C:\Users\pc\AppData\Local\Google\Chrome\User Data\DevToolsActivePort`).
> - Therefore, **this audit is based on direct HTTP inspection of the deployed Vercel application's SSR HTML, RSC payloads, and client-side JavaScript chunks**, not on local Next.js source files (`package.json`, `next.config.*`, `middleware.ts`, or server-only modules). No source-level claims are fabricated.

---

## 1. Routes Inventory

### Observed Framework & Metadata

- **Framework:** Next.js App Router (bundled with React `19.3.0-canary-89d7b2b4-20261123` and Turbopack).
- **HTTP Transport & Security Headers (observed on `/`, `/dashboard`, `/admin`):**
  - `strict-transport-security: max-age=63072000; includeSubDomains; preload`
  - `cache-control: public, max-age=0, must-revalidate`
  - `content-security-policy`: not set
  - `x-frame-options`: not set
  - `set-cookie`: none (no session cookies are issued by the frontend)
- **Site Metadata Quirks:**
  - OpenGraph / Twitter image metadata in `<meta>` currently points to `http://localhost:3000/images/hero-gym.jpg` (fallback metadata URL in `Module 16864`).
  - Support placeholder email: `support@gymmy.example`.
  - Phase banner / footer notice: `"Phase 1 Frontend Preview — Authentication, live payments, and backend persistence are scheduled for Phases 2 and 3."`

### Route Classification Table

| Route                                                                                                                                 | HTTP Status | Page Title                                 | Inspection Status          | Auth Enforcement (Current)     | Notes / Category                                       |
| :------------------------------------------------------------------------------------------------------------------------------------ | :---------: | :----------------------------------------- | :------------------------- | :----------------------------- | :----------------------------------------------------- |
| `/`                                                                                                                                   |    `200`    | `Gymmy — Your Fitness Journey Starts Here` | **Successfully inspected** | Public                         | Landing page                                           |
| `/programs`                                                                                                                           |    `200`    | `Workout Programs \| Gymmy`                | **Successfully inspected** | Public                         | Filterable catalog (8 programs)                        |
| `/programs/[slug]` (8 slugs)                                                                                                          |    `200`    | `<Program Title> \| Gymmy`                 | **Successfully inspected** | Public                         | Program detail pages                                   |
| `/nutrition`                                                                                                                          |    `200`    | `Nutrition Guides \| Gymmy`                | **Successfully inspected** | Public                         | Nutrition overview & highlights                        |
| `/nutrition/[slug]` (6 slugs)                                                                                                         |    `200`    | `<Guide Title> \| Gymmy`                   | **Successfully inspected** | Public                         | Nutrition guide articles                               |
| `/how-it-works`                                                                                                                       |    `200`    | `How It Works \| Gymmy`                    | **Successfully inspected** | Public                         | 4-step workflow & program anatomy                      |
| `/pricing`                                                                                                                            |    `200`    | `Pricing \| Gymmy`                         | **Successfully inspected** | Public                         | 3 plans (INR), trial info, FAQ                         |
| `/about`                                                                                                                              |    `200`    | `About \| Gymmy`                           | **Successfully inspected** | Public                         | Brand story, roadmap (`Now / Next / Later`)            |
| `/contact`                                                                                                                            |    `200`    | `Contact \| Gymmy`                         | **Successfully inspected** | Public                         | Validated demo contact form                            |
| `/checkout`                                                                                                                           |    `200`    | `Start Free Trial \| Gymmy`                | **Successfully inspected** | **Client-side demo gate only** | Checks `isAuthenticated` in `localStorage`             |
| `/login`                                                                                                                              |    `200`    | `Login \| Gymmy`                           | **Successfully inspected** | Public                         | Demo login form (`localStorage`)                       |
| `/register`                                                                                                                           |    `200`    | `Create account \| Gymmy`                  | **Successfully inspected** | Public                         | Demo registration form (`localStorage`)                |
| `/forgot-password`                                                                                                                    |    `200`    | `Forgot password \| Gymmy`                 | **Successfully inspected** | Public                         | Demo password reset request                            |
| `/reset-password`                                                                                                                     |    `200`    | `Reset password \| Gymmy`                  | **Successfully inspected** | Public                         | Demo password reset (`?token=...`)                     |
| `/dashboard`                                                                                                                          |    `200`    | `Overview \| Gymmy`                        | **Successfully inspected** | **None (unprotected)**         | Renders demo member overview directly                  |
| `/dashboard/programs`                                                                                                                 |    `200`    | `My Programs · Dashboard \| Gymmy`         | **Successfully inspected** | **None (unprotected)**         | Enrolled demo programs + local counter                 |
| `/dashboard/charts`                                                                                                                   |    `200`    | `Workout Charts · Dashboard \| Gymmy`      | **Successfully inspected** | **None (unprotected)**         | 6-week consistency & training mix charts               |
| `/dashboard/nutrition`                                                                                                                |    `200`    | `Nutrition Guides · Dashboard \| Gymmy`    | **Successfully inspected** | **None (unprotected)**         | Filterable guide library inside dashboard              |
| `/dashboard/subscription`                                                                                                             |    `200`    | `Subscription · Dashboard \| Gymmy`        | **Successfully inspected** | **None (unprotected)**         | Plan switcher & trial toggle (local state)             |
| `/dashboard/payments`                                                                                                                 |    `200`    | `Payment History · Dashboard \| Gymmy`     | **Successfully inspected** | **None (unprotected)**         | Static demo payment/trial ledger                       |
| `/dashboard/settings`                                                                                                                 |    `200`    | `Profile Settings · Dashboard \| Gymmy`    | **Successfully inspected** | **None (unprotected)**         | Personal details & training preferences                |
| `/admin`                                                                                                                              |    `200`    | `Overview \| Gymmy`                        | **Successfully inspected** | **None (unprotected)**         | Admin overview with demo metrics                       |
| `/admin/users`                                                                                                                        |    `200`    | `Users · Admin \| Gymmy`                   | **Successfully inspected** | **None (unprotected)**         | Read-only searchable/filterable user table             |
| `/admin/programs`                                                                                                                     |    `200`    | `Workout Programs · Admin \| Gymmy`        | **Successfully inspected** | **None (unprotected)**         | Content table + local publish toggles                  |
| `/admin/nutrition`                                                                                                                    |    `200`    | `Nutrition Content · Admin \| Gymmy`       | **Successfully inspected** | **None (unprotected)**         | Guide table + local publish toggles                    |
| `/admin/subscriptions`                                                                                                                |    `200`    | `Subscriptions · Admin \| Gymmy`           | **Successfully inspected** | **None (unprotected)**         | Filterable sample subscriptions table                  |
| `/admin/payments`                                                                                                                     |    `200`    | `Payment Records · Admin \| Gymmy`         | **Successfully inspected** | **None (unprotected)**         | Filterable sample payment records table                |
| `/admin/trials`                                                                                                                       |    `200`    | `Trials · Admin \| Gymmy`                  | **Successfully inspected** | **None (unprotected)**         | Filterable sample trial records table                  |
| `/admin/pricing`                                                                                                                      |    `200`    | `Pricing · Admin \| Gymmy`                 | **Successfully inspected** | **None (unprotected)**         | Local preview pricing editor                           |
| `/verify-email`                                                                                                                       |    `404`    | `Page not found \| Gymmy`                  | **Not found**              | N/A                            | **Missing page** needed for Phase 1 email verification |
| `/terms`, `/privacy`, `/faq`, `/settings`, `/profile`, `/account`, `/signup`, `/signin`, `/api/health`, `/robots.txt`, `/sitemap.xml` |    `404`    | `Page not found \| Gymmy`                  | **Not found**              | N/A                            | Not implemented on deployed frontend                   |

**Discovered Program Slugs (`/programs/[slug]`, all HTTP 200):**

1. `/programs/beginner-foundation` ("Foundations of Movement")
2. `/programs/progressive-strength-builder` ("Progressive Strength Builder")
3. `/programs/minimalist-home-sculpt` ("Home Strength & Consistency")
4. `/programs/mobility-and-joint-care` ("Daily Mobility & Joint Flow")
5. `/programs/intermediate-hypertrophy-split` ("Balanced Upper / Lower")
6. `/programs/everyday-general-conditioning` ("All-Round Conditioning")
7. `/programs/advanced-athletic-performance` ("Athletic Performance Block")
8. `/programs/complete-gym-split` ("Modern Gym Blueprint")

**Discovered Nutrition Slugs (`/nutrition/[slug]`, all HTTP 200):**

1. `/nutrition/balanced-plate-method` ("Building a Balanced Everyday Plate")
2. `/nutrition/vegetarian-meal-ideas` ("Wholesome Vegetarian Meal Ideas")
3. `/nutrition/non-vegetarian-meal-ideas` ("Simple Non-Vegetarian Meal Ideas")
4. `/nutrition/nutrition-education-basics` ("Understanding Macronutrients Calmly")
5. `/nutrition/sustainable-healthy-habits` ("Healthy Eating Habits That Stick")
6. `/nutrition/everyday-hydration-guide` ("Hydration Guidance for Active Days")

---

## 2. Page-by-Page Feature Inventory

### Global Navigation Shell

- **Public Header (`SiteHeader`, Module `87668`):**
  - Brand link (`Gymmy` -> `/`).
  - Primary nav (`Module 16864`): `Home` (`/`), `Workout Programs` (`/programs`), `Nutrition` (`/nutrition`), `How It Works` (`/how-it-works`), `Pricing` (`/pricing`), `About` (`/about`), `Contact` (`/contact`).
  - Auth CTA: Shows `Login` (`/login`) when `isAuthenticated === false` or `Dashboard` (`/dashboard`) when `isAuthenticated === true`, plus primary button `Get Started` (`/register`).
  - Mobile drawer (`#mobile-menu`) with Escape/resize handling.
- **Public Footer:**
  - Links to Platform (`/programs`, `/nutrition`, `/how-it-works`, `/pricing`), Account (`/login`, `/register`, `/dashboard`, `/admin`), Company (`/about`, `/contact`, `/pricing#faq`, `/checkout`), contact `mailto:support@gymmy.example`, and Phase 1 preview disclaimer.
- **Console Shell (`ConsoleShell`, Module `10170`):**
  - Shared by `/dashboard/*` (`variant="member"`) and `/admin/*` (`variant="admin"`).
  - Top preview banner (`role="note"`):
    - Member: `"Demo data — this dashboard is a frontend preview. Nothing shown here is saved or billed."`
    - Admin: `"Demo data — this console is an interface preview with no real administrative access or database."`
  - **Member Sidebar Links:** `Overview` (`/dashboard`), `My Programs` (`/dashboard/programs`), `Workout Charts` (`/dashboard/charts`), `Nutrition Guides` (`/dashboard/nutrition`), `Subscription` (`/dashboard/subscription`), `Payment History` (`/dashboard/payments`), `Profile Settings` (`/dashboard/settings`).
  - **Admin Sidebar Links:** `Overview` (`/admin`), `Users` (`/admin/users`), `Workout Programs` (`/admin/programs`), `Nutrition Content` (`/admin/nutrition`), `Subscriptions` (`/admin/subscriptions`), `Payment Records` (`/admin/payments`), `Trials` (`/admin/trials`), `Pricing` (`/admin/pricing`).
  - **Console User Card & Actions:**
    - Member variant displays current `localStorage` demo user or default `"Jordan Patel (Demo)"` (`JP`). Shows `"Sign out of demo"` button only when `isAuthenticated === true`, calling `signOut()` and `router.push("/")`.
    - Admin variant hardcodes `"Demo Administrator"` (`admin.demo@gymmy.example`, `DA`) and renders **no sign-out button**.

### Public Pages

- **`/` (Landing Page):** Hero with CTAs (`Explore Programs` -> `/programs`, `Start Free Trial` -> `/checkout`), 3 platform stats (`8 Structured workout programs`, `6 Balanced nutrition guides`, `7 days Free trial on every plan`), Featured Workout Programs, 8 Fitness Categories (linked with `?category=...`), 3 Fitness Levels (`Beginner`, `Intermediate`, `Advanced` linked with `?level=...`), Nutrition preview cards, 4-step How It Works, 6 Why Choose Gymmy cards, 3 Subscription Plan cards, FAQ/CTA.
- **`/programs` (`ProgramExplorer`, Module `67204`):** Client-side search (`?q=`), difficulty filter (`All`, `Beginner`, `Intermediate`, `Advanced` via `?level=`), category filter (8 categories via `?category=`), live count (`Showing X of 8 programs`), `Clear filters` / `Reset filters` empty state (`"No programs match"`).
- **`/programs/[slug]`:** Program overview, duration/frequency/session length/environment metadata, equipment list, "Who it is for", highlights, weekly theme breakdown, sample sessions with exercises/sets/reps/rest/coaching cues, safety note.
- **`/nutrition` & `/nutrition/[slug]`:** Educational nutrition guides (`Balanced Meal Guides`, `Vegetarian Ideas`, `Non-Vegetarian Ideas`, `Nutrition Education`, `Healthy Habits`, `Hydration Guidance`), meal examples, key takeaways, guidance points, medical disclaimer.
- **`/how-it-works`:** 4-step platform flow, 6-part anatomy of a program, 3 fitness level tracks, trial CTA.
- **`/pricing`:** 3 plan cards (`Monthly` ₹399/1 mo, `Quarterly` ₹999/3 mo [Featured: "Most Balanced"], `Annual` ₹3,999/12 mo ["Full Year"]), 7-day trial explanation, `FaqAccordion` (Module `72379`).
- **`/about`:** Platform mission, counts (`8` programs, `8` categories, `6` guides), 3 principles, roadmap (`Now` Website, `Next` Accounts & subscriptions, `Later` Mobile app).
- **`/contact` (`ContactForm`, Module `98715`):** Client-validated contact form showing `"Form checked — not sent"` with `mailto:support@gymmy.example` fallback.
- **`/checkout` (`CheckoutFlow`, Module `76701`):** Only page that checks `isAuthenticated`. If unauthenticated, shows `"Log in to continue"` with `/login?next=/checkout?plan=...` and `/register?next=...`. If authenticated, lets user select plan radio (`monthly | quarterly | annual`), displays `"No payment gateway is connected"` placeholder, and shows `"Trial preview complete"` on button click.

### Authentication Pages

- **`/login` (`LoginForm`, Module `28420`):** Email, password (with show/hide toggle), `"Keep me signed in on this device"` checkbox, `"Forgot password?"` link (`/forgot-password`), `"Create an account"` link (`/register`), demo notice banner. Calls `signIn()` (writes `gymmy.demo.session` to `localStorage`) and redirects to sanitized `?next=` or `/dashboard`.
- **`/register` (`RegisterForm`, Module `97670`):** Full name, email, password, confirm password, frontend-preview terms checkbox, `"Already have an account? Login"` link (`/login`). Calls `register()` (writes `gymmy.demo.session` to `localStorage`) and redirects to sanitized `?next=` or `/dashboard`.
- **`/forgot-password` (`ForgotPasswordForm`, Module `92841`):** Email input. Calls `requestPasswordReset()` which resolves immediately with demo message and renders `"Preview reset screen"` button linking to `/reset-password?token=demo`.
- **`/reset-password` (`ResetPasswordForm`, Module `806`):** Reads `token` from `?token=` query string (`a.get("token") ?? "demo"`), New password, Confirm new password. Calls `resetPassword()` and shows `"Form checked"` + `"Back to login"` (`/login`).

### Member Dashboard Pages (`/dashboard/*`)

- **`/dashboard`:** Personalized greeting (`Welcome back, <firstName>` via `GreetingName`, Module `55914`), `"Continue training"` CTA, 4 KPI cards (`Sessions this week: 5/4`, `Minutes this week: 210`, `Sessions, 6 weeks: 23`, `Trial days left: 7`), active programs progress cards (2), 6-week bar chart (`WeeklyChartPanel`), `This week` session list (4 rows), subscription summary card (`Trialing`, `Quarterly Plan`, `Manage subscription`).
- **`/dashboard/programs` (`MyPrograms`, Module `47928`):** Lists enrolled programs (`Progressive Strength Builder`, `Daily Mobility & Joint Flow`) with progress bars, `"Mark session done"` (increments local React state only, resets on leave), `"Undo"`, `"Program details"` link, and `"More to explore"` suggested programs.
- **`/dashboard/charts` (`WeeklyChartPanel`, Module `41918`):** 4 KPI cards (`Total sessions: 23`, `Total minutes: 1035`, `Average session: 45 min`, `Weeks on goal: 4/6`), toggleable chart (`sessions` vs `minutes`) with dashed weekly goal line, `Training mix` breakdown (`Strength 52%`, `Mobility 30%`, `Conditioning 18%`), `Workout log` table (`Mon..Thu`).
- **`/dashboard/nutrition` (`GuideLibrary`, Module `78254`):** Category filter pills (`All guides` + 6 categories) and 6 nutrition guide cards linking to `/nutrition/[slug]`.
- **`/dashboard/subscription` (`SubscriptionManager`, Module `60305`):** Current plan summary (`StatusBadge`), `Auto-renew` switch (`Switch`, Module `85990`), `"Cancel trial"` / `"Resume trial"` toggle, `"Change plan"` radio selector (`Monthly`, `Quarterly`, `Annual`). All local React state only.
- **`/dashboard/payments`:** Static table of 2 demo records (`DEMO-TRIAL-0001`, `DEMO-SCHED-0002`) with columns `Plan`, `Date`, `Method`, `Amount`, `Status`.
- **`/dashboard/settings` (`ProfileForm`, Module `34403`):** Two cards:
  1. `Personal details`: `Full name`, `Email`, `Member since: Demo Preview Profile`
  2. `Training preferences`: `Fitness level`, `Where you train`, `Weekly session goal`
     Submit button `"Save changes"` validates locally and prints `"Checked. This is a demo, so changes are not stored after you leave this page."` Does **not** even persist back to `localStorage`. **No password change, session management, email verification status, or account deletion UI exists here yet.**

### Admin Console Pages (`/admin/*`)

- **`/admin`:** 4 KPI cards (`Sample users: 5`, `Open trials: 2`, `Active subscriptions: 2`, `Content items: 14`), `PlatformSeriesPanel` (Module `94241`, toggles `active users` / `trial starts` across `Wk 1..Wk 6`), `Trials needing attention` list, `Recent subscriptions` table.
- **`/admin/users` (`UsersTable`, Module `91195`):** Search by name or email (`#user-search`), Role filter pills (`All`, `Member`, `Coach`, `Admin`), responsive table (`User`, `Role`, `Plan`, `Joined`, `Status`), empty state `"No sample users match that search."`, status counter `"Showing X of 5 sample users"`. **Read-only: no create, edit, suspend/reactivate, or delete controls.**
- **`/admin/programs` (`ContentTable`, Module `29759`):** Search programs, columns (`Title`, `Length`, `Access`, `Page` link, `Published` switch toggle — local state only).
- **`/admin/nutrition` (`ContentTable`, Module `29759`):** Search guides, columns (`Title`, `Read time`, `Contents`, `Page` link, `Published` switch toggle — local state only).
- **`/admin/subscriptions` (`SubscriptionsTable`, Module `16586`):** Filter pills (`all`, `trialing`, `active`, `paused`, `cancelled`), columns (`Member`, `Plan`, `Billing cycle`, `Next event`, `Amount`, `Status`), empty state.
- **`/admin/payments` (`PaymentsTable`, Module `16586`):** Filter pills (`All`, `Demo Record`, `Trial Period`, `Scheduled`, `Refunded`), columns (`Reference`, `Plan`, `Date`, `Amount`, `Status`), empty state.
- **`/admin/trials` (`TrialsTable`, Module `16586`):** Filter pills (`All`, `Active Trial`, `Ending Soon`, `Converted (Demo)`, `Expired`), columns (`Member`, `Selected plan`, `Started`, `Ends`, `State`), empty state.
- **`/admin/pricing` (`PricingEditor`, Module `17347`):** Number inputs (`Monthly (INR)`, `Quarterly (INR)`, `Annual (INR)`), Reset button, live `Card preview` below. Local state only.

---

## 3. Forms and Field Specifications

All forms use `noValidate` and custom client-side validation from `Module 91039` (email regex `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`, password min length `8`).

| Form / Page                                   | Field ID & `name`                                  | Input Type              | Label & Placeholder                                                            | Client Validation / Constraints                                                                                  |
| :-------------------------------------------- | :------------------------------------------------- | :---------------------- | :----------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| **`LoginForm`** (`/login`)                    | `login-email` (`name="email"`)                     | `email`                 | `Email`, placeholder `you@example.com`                                         | Required, email regex                                                                                            |
|                                               | `login-password` (`name="password"`)               | `password` (toggleable) | `Password` (action link: `Forgot password?`)                                   | Required (non-empty)                                                                                             |
|                                               | _(unnamed checkbox)_                               | `checkbox`              | `Keep me signed in on this device`                                             | Optional boolean (`rememberMe`, default `true`)                                                                  |
| **`RegisterForm`** (`/register`)              | `register-name` (`name="name"`)                    | `text`                  | `Full name`                                                                    | Required, trimmed length `>= 2`                                                                                  |
|                                               | `register-email` (`name="email"`)                  | `email`                 | `Email`, placeholder `you@example.com`                                         | Required, email regex                                                                                            |
|                                               | `register-password` (`name="new-password"`)        | `password` (toggleable) | `Password`, hint `At least 8 characters.`                                      | Required, length `>= 8`                                                                                          |
|                                               | `register-confirm` (`name="confirm-password"`)     | `password` (toggleable) | `Confirm password`                                                             | Must equal `password`                                                                                            |
|                                               | _(unnamed checkbox)_                               | `checkbox`              | `I understand this is a frontend preview and no real account will be created.` | Required `true` (demo wording — update when integrating)                                                         |
| **`ForgotPasswordForm`** (`/forgot-password`) | `forgot-email` (`name="email"`)                    | `email`                 | `Email`, placeholder `you@example.com`                                         | Required, email regex                                                                                            |
| **`ResetPasswordForm`** (`/reset-password`)   | _(URL query `?token=`)_                            | query param             | N/A                                                                            | Defaults to `"demo"` if missing; backend must require valid token                                                |
|                                               | `reset-password` (`name="new-password"`)           | `password` (toggleable) | `New password`, hint `At least 8 characters.`                                  | Required, length `>= 8`                                                                                          |
|                                               | `reset-confirm` (`name="confirm-password"`)        | `password` (toggleable) | `Confirm new password`                                                         | Must equal `password`                                                                                            |
| **`ProfileForm`** (`/dashboard/settings`)     | `profile-name`                                     | `text`                  | `Full name`                                                                    | Required, trimmed length `>= 2`                                                                                  |
|                                               | `profile-email`                                    | `email`                 | `Email`                                                                        | Required, email regex                                                                                            |
|                                               | `profile-level`                                    | `select`                | `Fitness level`                                                                | `"Beginner" \| "Intermediate" \| "Advanced"`                                                                     |
|                                               | `profile-environment`                              | `select`                | `Where you train`                                                              | `"Gym" \| "Home" \| "Hybrid"`                                                                                    |
|                                               | `profile-goal`                                     | `number`                | `Weekly session goal`, hint `Between 1 and 7 sessions per week.`               | Clamped integer `1..7`                                                                                           |
| **`ContactForm`** (`/contact`)                | `contact-name` (`name="name"`)                     | `text`                  | `Name`                                                                         | Trimmed length `>= 2`                                                                                            |
|                                               | `contact-email` (`name="email"`)                   | `email`                 | `Email`                                                                        | Required, email regex                                                                                            |
|                                               | `contact-topic` (`name="topic"`)                   | `select`                | `Topic`                                                                        | `"General question" \| "Workout programs" \| "Nutrition guides" \| "Subscription and trial" \| "Something else"` |
|                                               | `contact-message` (`name="message"`)               | `textarea`              | `Message`                                                                      | Trimmed length `>= 10`                                                                                           |
| **`CheckoutFlow`** (`/checkout`)              | `plan` (radio group)                               | `radio`                 | `1. Choose your plan`                                                          | `"monthly" \| "quarterly" \| "annual"`                                                                           |
| **`PricingEditor`** (`/admin/pricing`)        | `price-monthly`, `price-quarterly`, `price-annual` | `number`                | `<Plan> (INR)`                                                                 | Nullable decimal `>= 0`                                                                                          |

---

## 4. Frontend Data Structures

Observed directly in JS modules (`50628`, `51810`, `60136`) and RSC payloads:

### Demo Member / Session User (`Module 50628` & `51810`)

```ts
type FitnessLevel = 'Beginner' | 'Intermediate' | 'Advanced';
type PreferredEnvironment = 'Gym' | 'Home' | 'Hybrid';

interface DemoUser {
  id: string; // e.g. "demo-user-01"
  fullName: string; // e.g. "Jordan Patel (Demo)"
  email: string; // e.g. "jordan.demo@gymmy.example"
  role: 'member' | string; // demo default: "member"
  fitnessLevel: FitnessLevel; // "Intermediate"
  preferredEnvironment: PreferredEnvironment; // "Hybrid"
  weeklyGoalSessions: number; // 1..7 (default 4)
  memberSinceLabel: string; // "Demo Preview Profile"
  avatarInitials: string; // "JP"
}

interface DemoSessionState {
  user: DemoUser | null;
  isAuthenticated: boolean;
  mode: 'frontend-demo';
}
```

### Admin Users Table Row (`/admin/users`)

```ts
interface AdminUserRow {
  id: string; // "usr-01" .. "usr-05"
  name: string; // Note: uses `name` here vs `fullName` in DemoUser
  email: string;
  role: 'Member' | 'Coach' | 'Admin';
  plan: 'monthly' | 'quarterly' | 'annual' | 'none';
  status: 'trialing' | 'active' | 'paused' | 'cancelled' | 'none';
  joinedLabel: string; // e.g. "Demo Day 1"
}
```

### Out-of-Scope Phase 2+ Structures Observed on Frontend (for Modularity Awareness)

- **Plans (`Module 60136`):** `id` (`monthly | quarterly | annual`), `name`, `durationLabel`, `durationMonths`, `trialDays` (`7`), `featured`, `pricing` (`currencyCode: "INR"`, `currencySymbol: "₹"`, `priceAmount: 399 | 999 | 3999`), `features[]`.
- **Programs:** `id`, `slug`, `title`, `category`, `tags[]`, `level`, `durationWeeks`, `sessionsPerWeek`, `sessionLengthMinutes`, `environment`, `equipment[]`, `weeklyStructure[]`, `sampleSessions[]`.
- **Nutrition Guides:** `id`, `slug`, `title`, `category`, `readTimeMinutes`, `summary`, `keyTakeaways[]`, `exampleMeals[]`, `guidancePoints[]`, `disclaimer`.
- **Subscriptions / Trials / Payments:** Demo records (`SUB-01..04`, `trl-01..04`, `DEMO-TRIAL-0001`, etc.) — **explicitly excluded from Phase 1 implementation**.

---

## 5. Demo Data & Storage Dependencies

1. **Network & API Calls:** **Zero** `fetch()` calls to any backend API or `/api/*` endpoint exist in any of the 34 downloaded JS chunks. Zero `NEXT_PUBLIC_*` environment variables are referenced in client bundles.
2. **Browser Storage (`Module 51810`):**
   - `window.localStorage` key: `"gymmy.demo.session"` stores serialized `DemoUser` JSON on `signIn()` or `register()`, and removes it on `signOut()`.
   - `window.addEventListener("storage", ...)` syncs across tabs via `useSyncExternalStore`.
   - `sessionStorage` and `document.cookie` are **not used** by application code.
3. **Ephemeral Client State:**
   - `ProfileForm` (`/dashboard/settings`) validates locally and does not save to `localStorage` or any API.
   - `MyPrograms` (`/dashboard/programs`) tracks session increments in component `useState` only.
   - `SubscriptionManager` (`/dashboard/subscription`), `ContentTable` (`/admin/programs`, `/admin/nutrition`), and `PricingEditor` (`/admin/pricing`) mutate local component `useState` only.
4. **Hardcoded Server-Rendered Demo Datasets:**
   - Dashboard KPIs, 6-week chart data, workout log, payment history, and all Admin overview/users/subscriptions/payments/trials tables are embedded directly in Next.js Server Component props.

---

## 6. API Integration Requirements (Phase 1 Scope)

> [!NOTE]
> Per Phase 1 scope boundaries, only **Foundation, Authentication, Authorization, Profile, and Admin User Management** endpoints are built in Phase 1. Billing, payments, workout analytics, program enrolment, and nutrition management belong to later phases.

| Frontend Flow / Page                     | Required Phase 1 Backend Endpoint                                                                                                                                                               | Integration Notes                                                                                                       |
| :--------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| Health / readiness                       | `GET /api/v1/health`                                                                                                                                                                            | App health + DB connectivity                                                                                            |
| `/register`                              | `POST /api/v1/auth/register`                                                                                                                                                                    | Accepts `{ name / fullName, email, password }`; server assigns `role: "member"`, sends verification email via Resend    |
| `/login`                                 | `POST /api/v1/auth/login`                                                                                                                                                                       | Accepts `{ email, password, rememberMe? }`; sets HTTP-only access/refresh cookies                                       |
| Sign out (`ConsoleShell`)                | `POST /api/v1/auth/logout`                                                                                                                                                                      | Revokes session + clears cookies                                                                                        |
| Silent token renewal                     | `POST /api/v1/auth/refresh`                                                                                                                                                                     | Rotates refresh token via HTTP-only cookie                                                                              |
| Header / Session hydration               | `GET /api/v1/auth/me`                                                                                                                                                                           | Replaces `localStorage` `"gymmy.demo.session"`                                                                          |
| `/verify-email` _(new route needed)_     | `POST /api/v1/auth/verify-email` (+ resend endpoint)                                                                                                                                            | Consumes single-use verification token                                                                                  |
| `/forgot-password`                       | `POST /api/v1/auth/forgot-password`                                                                                                                                                             | Sends Resend reset email; generic 200/202 response                                                                      |
| `/reset-password`                        | `POST /api/v1/auth/reset-password`                                                                                                                                                              | Accepts `{ token, password }`; revokes active sessions                                                                  |
| `/dashboard/settings` (future UI wiring) | `POST /api/v1/auth/change-password`, `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`                                                                                            | Current-password verification + session management                                                                      |
| `/dashboard/settings` (`ProfileForm`)    | `GET /api/v1/users/profile`, `PATCH /api/v1/users/profile`, `DELETE /api/v1/users/account`                                                                                                      | Must support `fullName`/`name`, `email`, `fitnessLevel`, `preferredEnvironment`/`workoutLocation`, `weeklyGoalSessions` |
| `/admin/users`                           | `GET /api/v1/admin/users`, `GET /api/v1/admin/users/:id`, `POST /api/v1/admin/users`, `PATCH /api/v1/admin/users/:id`, `PATCH /api/v1/admin/users/:id/status`, `DELETE /api/v1/admin/users/:id` | Search (`q`), filter by `role` and `status`, suspend/reactivate, super-admin user creation                              |

---

## 7. Authentication & Authorization Requirements

1. **Current Vulnerability if Left Unchanged:** All `/dashboard/*` and `/admin/*` pages return HTTP `200` to unauthenticated visitors. Auth state is simulated in `localStorage`, which cannot enforce access control or protect cookies/tokens against XSS.
2. **Required Session Model:**
   - Move authentication entirely to **HTTP-only, Secure (in production), SameSite cookies** issued by the Express backend (`credentials: "include"` on frontend `fetch`).
   - Implement **CSRF protection** + **Origin / CORS allowlist** (`https://gymmy-beta.vercel.app` and local `http://localhost:3000`).
   - Honor `rememberMe` on login by adjusting session/cookie lifetime within safe bounds (or standard refresh-token TTL vs session cookie).
   - Remove `localStorage` `"gymmy.demo.session"` during frontend integration so no sensitive user/auth state is persisted in `localStorage`.
3. **Open Redirect Protection Observed:** Frontend `Module 85001` already sanitizes `?next=` (`!a || !a.startsWith("/") || a.startsWith("//") || a.includes("\\")`). Preserve this on integration.
4. **Role & Route Protection:**
   - Backend must enforce RBAC (`member`, `admin`, `super_admin`) on every protected API endpoint.
   - Frontend Next.js middleware / server layout checks should call `GET /api/v1/auth/me` (or verify presence + backend check) to redirect unauthenticated `/dashboard/*` visitors to `/login?next=...` and non-admin `/admin/*` visitors appropriately.

---

## 8. Admin Functionality Audit

Based on `/admin` and `/admin/users`:

- **Implemented UI:** Search box (`#user-search`) and role tabs (`All`, `Member`, `Coach`, `Admin`), displaying `name`, `email`, `role`, `plan`, `joinedLabel`, `status`.
- **Important Mismatches / Findings:**
  1. **Role Vocabulary Mismatch:** `UsersTable` displays `"Member" | "Coach" | "Admin"`, whereas Phase 1 backend specification defines `member | admin | super_admin`. Recommend documenting whether `Coach` is a Phase 2+ role or should be excluded/mapped in Phase 1 (do not invent unrequested RBAC roles without clarification; keep Phase 1 roles strictly `member`, `admin`, `super_admin` as specified).
  2. **Status Field Semantics:** `/admin/users` currently displays _subscription_ status (`trialing | active | paused | cancelled | none`), whereas Phase 1 backend `Users` collection tracks _account_ status (`active | suspended | pending_verification`). Both concepts are distinct; `/admin/users` will need to display `accountStatus` (e.g., `active`, `suspended`, `pending_verification`) separately from subscription status once billing is added in Phase 2.
  3. **Missing Admin UI Controls:** `/admin/users` currently has no UI triggers for creating admins (`POST /api/v1/admin/users`), editing user details (`PATCH /api/v1/admin/users/:id`), suspending/reactivating accounts (`PATCH /api/v1/admin/users/:id/status`), or deleting users (`DELETE /api/v1/admin/users/:id`). Also `/admin` sidebar lacks a sign-out button.

---

## 9. Missing or Inaccessible Information

1. **Local Frontend Source Code Unavailable:** Cannot inspect `package.json` (exact Next.js minor version and dependency versions), `tsconfig.json`, `next.config.*`, `middleware.ts`, server-only helper files, or `.env.example` of the Next.js repo.
2. **Runtime Browser Interaction Unavailable:** Could not execute live click-throughs in Chrome DevTools due to missing `DevToolsActivePort`, though all client-side React behavior (`localStorage`, `onSubmit`, validation, state hooks) was directly read from the 34 downloaded JS chunks.
3. **Resend & MongoDB Atlas Credentials:** No `.env` credentials exist in `C:\Users\pc\Desktop\gymmy-backend` yet (expected for local development setup using `.env.example` placeholders and an isolated local/in-memory MongoDB test database for automated tests).

---

## 10. Backend Implementation Recommendations & Required Frontend Integration Changes

### Sufficient Information Assessment

**Sufficient information EXISTS to proceed with the Phase 1 Backend Foundation (Stages 2–10).** Every auth screen, form field, validation rule, profile attribute, and admin user-management requirement was directly verified in the deployed Next.js bundles and RSC payloads.

### Key Recommendations for Backend Alignment

1. **Profile Field Naming Consistency:**
   - The frontend `ProfileForm` and `DemoUser` use `fullName`, `email`, `fitnessLevel` (`Beginner | Intermediate | Advanced`), `preferredEnvironment` (`Gym | Home | Hybrid`), and `weeklyGoalSessions` (`1..7`), while `RegisterForm` sends `name` (`name="name"`) and `UsersTable` uses `name`.
   - **Recommendation:** Store canonical fields clearly on `User` (`name`, `email`, plus optional profile fields `fitnessLevel`, `workoutLocation` / `preferredEnvironment`, `weeklyGoalSessions`) and document the exact request/response contract in the typed integration contract (Stage 8), supporting clean canonical field names and unambiguous mapping.
2. **Email Normalization & Verification:**
   - Normalize emails (`trim().toLowerCase()`) and support `pending_verification` / `active` / `suspended` statuses.
   - Note that `/verify-email` currently returns `404` on the frontend — the frontend will need a `/verify-email` route added during frontend integration (Phase 1 integration prep will document its exact query parameter `?token=...` and `POST /api/v1/auth/verify-email` contract).
3. **Required Frontend Integration Changes (for Phase 1 Integration Prep — do not modify frontend during audit):**
   - Replace `gymmy.demo.session` (`localStorage`) in `Module 51810` with API calls (`credentials: "include"`) against `NEXT_PUBLIC_API_BASE_URL` (e.g., `http://localhost:4000/api/v1`).
   - Add `/verify-email` page and wire email verification resend UX.
   - Update `RegisterForm` consent checkbox copy and `LoginForm` / `ForgotPasswordForm` / `ResetPasswordForm` submit handlers to call real endpoints and surface structured backend errors.
   - Add server-side or layout auth protection for `/dashboard/*` and `/admin/*` using `/api/v1/auth/me` (never trusting client state as a security boundary).
   - Extend `/dashboard/settings` with Change Password, Active Sessions (view + revoke), and Delete Account controls.
   - Extend `/admin/users` with account status (`active | suspended | pending_verification`), suspend/reactivate actions, and super-admin user management controls, plus add Sign Out to the Admin sidebar.
