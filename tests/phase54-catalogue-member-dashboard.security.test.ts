import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { NutritionGuideModel } from '@/models/nutrition-guide.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { ProgramModel, type ContentAccessTier, type ProgramStatus } from '@/models/program.model';
import { UserModel } from '@/models/user.model';
import type {
  MembershipProviderSnapshot,
  MembershipStateProvider,
} from '@/services/entitlement.service';
import {
  DEFAULT_TEST_PASSWORD,
  resetTestDatabase,
  seedUser,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { RouteAgent } from './helpers/routeAgent';

async function seedProgram(overrides: {
  slug: string;
  title?: string;
  level?: 'Beginner' | 'Intermediate' | 'Advanced';
  environment?: 'Gym' | 'Home' | 'Hybrid';
  category?: string;
  accessTier?: ContentAccessTier;
  status?: ProgramStatus;
  sortOrder?: number;
}) {
  return ProgramModel.create({
    slug: overrides.slug,
    title: overrides.title ?? `Program ${overrides.slug}`,
    summary: `Structured guide summary for ${overrides.slug}.`,
    category: overrides.category ?? 'Strength',
    tags: ['strength', 'progressive'],
    level: overrides.level ?? 'Beginner',
    environment: overrides.environment ?? 'Hybrid',
    durationWeeks: 4,
    sessionsPerWeek: 3,
    sessionLengthMinutes: 45,
    equipment: ['Dumbbells'],
    whoItIsFor: ['General strength learners'],
    highlights: ['Progressive overload'],
    weeklyStructure: [{ weekNumber: 1, theme: 'Foundation', summary: 'Movement patterns' }],
    sessions: [
      {
        sessionKey: 'w1-d1',
        weekNumber: 1,
        orderInWeek: 1,
        title: 'Day 1 Preview Session',
        category: 'Strength',
        estimatedMinutes: 40,
        isFreePreview: true,
        exercises: [
          {
            name: 'Goblet Squat',
            sets: '3',
            reps: '10',
            restSeconds: 60,
            coachingCue: 'Keep chest tall',
          },
        ],
      },
      {
        sessionKey: 'w1-d2',
        weekNumber: 1,
        orderInWeek: 2,
        title: 'Day 2 Locked Session',
        category: 'Strength',
        estimatedMinutes: 45,
        isFreePreview: false,
        exercises: [
          {
            name: 'Romanian Deadlift',
            sets: '3',
            reps: '8',
            restSeconds: 90,
            coachingCue: 'SECRET_PAID_CUE_DO_NOT_LEAK',
          },
        ],
      },
    ],
    accessTier: overrides.accessTier ?? 'trial_or_paid',
    status: overrides.status ?? 'published',
    sortOrder: overrides.sortOrder ?? 1,
    publishedAt: overrides.status === 'draft' ? null : new Date('2026-12-01T00:00:00Z'),
  });
}

async function seedNutritionGuide(overrides: {
  slug: string;
  title?: string;
  category?:
    | 'Balanced Meal Guides'
    | 'Vegetarian Ideas'
    | 'Non-Vegetarian Ideas'
    | 'Nutrition Education'
    | 'Healthy Habits'
    | 'Hydration Guidance';
  accessTier?: ContentAccessTier;
  status?: ProgramStatus;
  sortOrder?: number;
}) {
  return NutritionGuideModel.create({
    slug: overrides.slug,
    title: overrides.title ?? `Guide ${overrides.slug}`,
    category: overrides.category ?? 'Balanced Meal Guides',
    readTimeMinutes: 5,
    summary: `Public summary teaser for ${overrides.slug}.`,
    keyTakeaways: ['PROTECTED_TAKEAWAY_1', 'PROTECTED_TAKEAWAY_2'],
    exampleMeals: [
      {
        mealTime: 'Breakfast',
        title: 'PROTECTED_MEAL_TITLE',
        description: 'Balanced protein and fibre breakfast.',
      },
    ],
    guidancePoints: ['PROTECTED_GUIDANCE_POINT'],
    accessTier: overrides.accessTier ?? 'trial_or_paid',
    status: overrides.status ?? 'published',
    sortOrder: overrides.sortOrder ?? 1,
    publishedAt: overrides.status === 'draft' ? null : new Date('2026-12-01T00:00:00Z'),
  });
}

function makeProvider(map: Record<string, MembershipProviderSnapshot>): MembershipStateProvider {
  return {
    getMembershipSnapshot: (userId) =>
      Promise.resolve(
        map[userId.toString()] ?? {
          subscriptionStatus: 'none',
          trialUsed: false,
          trialEndsAt: null,
          currentPeriodEnd: null,
        },
      ),
  };
}

async function loginMemberWithCsrf(agent: RouteAgent, email: string) {
  const csrfRes = await agent.get('/api/v1/auth/csrf');
  const csrfCookie = csrfRes.cookies.gymmy_csrf ?? '';
  const loginRes = await agent
    .post('/api/v1/auth/login')
    .set('Cookie', `gymmy_csrf=${csrfCookie}`)
    .set('X-CSRF-Token', csrfCookie)
    .send({ email, password: DEFAULT_TEST_PASSWORD });
  expect(loginRes.status).toBe(200);
  const accessCookie = loginRes.cookies.gymmy_access ?? '';
  const refreshCookie = loginRes.cookies.gymmy_refresh ?? '';
  const updatedCsrf = loginRes.cookies.gymmy_csrf ?? csrfCookie;
  return {
    accessCookie,
    refreshCookie,
    csrfToken: updatedCsrf,
    cookieHeader: `gymmy_access=${accessCookie}; gymmy_refresh=${refreshCookie}; gymmy_csrf=${updatedCsrf}`,
  };
}

describe('Phase 5.4 — Public Catalogue & Member Dashboard Read APIs Security', () => {
  let env: AppEnv;

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    env = ctx.env;
  }, 120_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
  });

  describe('Stage 3: Public Catalogue & Content Separation', () => {
    it('exposes only published programmes, paginates/filters safely, and hides unpublished or draft items', async () => {
      await seedProgram({
        slug: 'foundations-of-movement',
        title: 'Foundations of Movement',
        level: 'Beginner',
        environment: 'Hybrid',
        category: 'Mobility',
        accessTier: 'free',
        status: 'published',
        sortOrder: 1,
      });
      await seedProgram({
        slug: 'progressive-strength-builder',
        title: 'Progressive Strength Builder',
        level: 'Intermediate',
        environment: 'Gym',
        category: 'Strength',
        accessTier: 'trial_or_paid',
        status: 'published',
        sortOrder: 2,
      });
      await seedProgram({
        slug: 'draft-secret-program',
        title: 'Draft Secret Program',
        status: 'draft',
        sortOrder: 3,
      });
      await seedProgram({
        slug: 'archived-legacy-program',
        title: 'Archived Program',
        status: 'archived',
        sortOrder: 4,
      });

      const app = new RouteAgent({ env });

      const listRes = await app.get(
        '/api/v1/programs?page=1&limit=1&sortBy=sortOrder&sortOrder=asc',
      );
      expect(listRes.status).toBe(200);
      expect(String(listRes.headers['cache-control'])).toContain('public');
      expect(String(listRes.headers.vary)).toContain('Cookie');

      const listBody = listRes.body as {
        success: boolean;
        data: {
          programs: Array<Record<string, unknown>>;
          pagination: { totalItems: number; totalPages: number; page: number; limit: number };
        };
      };
      expect(listBody.data.pagination).toEqual({
        page: 1,
        limit: 1,
        totalItems: 2,
        totalPages: 2,
      });
      expect(listBody.data.programs).toHaveLength(1);
      expect(listBody.data.programs[0]?.slug).toBe('foundations-of-movement');
      // List payload never leaks full sessions/exercises or internal DB fields
      expect(listBody.data.programs[0]?.sessions).toBeUndefined();
      expect(listBody.data.programs[0]?.createdByUserId).toBeUndefined();

      const filterRes = await app.get('/api/v1/programs?level=Intermediate&environment=Gym');
      expect(filterRes.status).toBe(200);
      const filterBody = filterRes.body as {
        data: { programs: Array<{ slug: string }>; pagination: { totalItems: number } };
      };
      expect(filterBody.data.pagination.totalItems).toBe(1);
      expect(filterBody.data.programs[0]?.slug).toBe('progressive-strength-builder');

      // Draft and archived programmes cannot be fetched publicly
      expect((await app.get('/api/v1/programs/draft-secret-program')).status).toBe(404);
      expect((await app.get('/api/v1/programs/archived-legacy-program')).status).toBe(404);

      // Invalid filter / pagination / unknown params rejected strictly
      expect((await app.get('/api/v1/programs?level=Elite')).status).toBe(400);
      expect((await app.get('/api/v1/programs?limit=200')).status).toBe(400);
      expect((await app.get('/api/v1/programs?status=draft')).status).toBe(400);
    });

    it('separates free previews from protected sessions on /api/v1/programs/:slug and switches caching cleanly', async () => {
      await seedProgram({
        slug: 'paid-strength-block',
        accessTier: 'trial_or_paid',
        status: 'published',
      });
      const verifiedMember = await seedUser({
        email: 'trial.prog@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const unverifiedMember = await seedUser({
        email: 'unv.prog@gymmy.example',
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
      });

      const app = new RouteAgent({
        env,
        membershipProvider: makeProvider({
          [verifiedMember._id.toString()]: {
            subscriptionStatus: 'trialing',
            trialUsed: true,
            trialEndsAt: new Date(Date.now() + 86_400_000),
            currentPeriodEnd: null,
          },
        }),
      });

      // Anonymous visitor: sees preview session only, paid exercise cues stripped, public cache ok
      const anonRes = await app.get('/api/v1/programs/paid-strength-block');
      expect(anonRes.status).toBe(200);
      expect(String(anonRes.headers['cache-control'])).toContain('public');
      expect(JSON.stringify(anonRes.body)).not.toContain('SECRET_PAID_CUE_DO_NOT_LEAK');
      const anonData = (anonRes.body as { data: { program: Record<string, unknown> } }).data
        .program;
      expect(anonData.contentLocked).toBe(true);
      expect(anonData.lockedSessionCount).toBe(1);

      // Unverified member: still locked & response is private, no-store
      const unvSession = await loginMemberWithCsrf(app, unverifiedMember.email);
      const unvRes = await app
        .get('/api/v1/programs/paid-strength-block')
        .set('Cookie', unvSession.cookieHeader);
      expect(unvRes.status).toBe(200);
      expect(unvRes.headers['cache-control']).toBe('private, no-store');
      expect(JSON.stringify(unvRes.body)).not.toContain('SECRET_PAID_CUE_DO_NOT_LEAK');

      // Trialing verified member: unlocked & private, no-store
      const trialSession = await loginMemberWithCsrf(app, verifiedMember.email);
      const trialRes = await app
        .get('/api/v1/programs/paid-strength-block')
        .set('Cookie', trialSession.cookieHeader);
      expect(trialRes.status).toBe(200);
      expect(trialRes.headers['cache-control']).toBe('private, no-store');
      expect(JSON.stringify(trialRes.body)).toContain('SECRET_PAID_CUE_DO_NOT_LEAK');
    });

    it('protects nutrition guide content publicly while serving published summaries and previews', async () => {
      await seedNutritionGuide({
        slug: 'balanced-plate-method',
        category: 'Balanced Meal Guides',
        accessTier: 'free',
        status: 'published',
        sortOrder: 1,
      });
      await seedNutritionGuide({
        slug: 'vegetarian-meal-ideas',
        category: 'Vegetarian Ideas',
        accessTier: 'trial_or_paid',
        status: 'published',
        sortOrder: 2,
      });
      await seedNutritionGuide({
        slug: 'draft-nutrition-guide',
        status: 'draft',
        sortOrder: 3,
      });

      const app = new RouteAgent({ env });

      const listRes = await app.get('/api/v1/nutrition');
      expect(listRes.status).toBe(200);
      const listJson = listRes.body as { data: { guides: Array<Record<string, unknown>> } };
      expect(listJson.data.guides).toHaveLength(2);
      expect(JSON.stringify(listJson)).not.toContain('PROTECTED_TAKEAWAY_1');
      expect(JSON.stringify(listJson)).not.toContain('PROTECTED_MEAL_TITLE');

      // Draft unreachable
      expect((await app.get('/api/v1/nutrition/draft-nutrition-guide')).status).toBe(404);
      // Invalid category filter rejected
      expect((await app.get('/api/v1/nutrition?category=KetoMagic')).status).toBe(400);

      // Free guide full content available publicly
      const freeRes = await app.get('/api/v1/nutrition/balanced-plate-method');
      expect(freeRes.status).toBe(200);
      const freeGuide = (freeRes.body as { data: { guide: Record<string, unknown> } }).data.guide;
      expect(freeGuide.contentLocked).toBe(false);
      expect(freeGuide.keyTakeaways).toEqual(['PROTECTED_TAKEAWAY_1', 'PROTECTED_TAKEAWAY_2']);

      // Protected guide hides takeaways/meals/guidance publicly
      const paidPreviewRes = await app.get('/api/v1/nutrition/vegetarian-meal-ideas');
      expect(paidPreviewRes.status).toBe(200);
      const paidPreview = (paidPreviewRes.body as { data: { guide: Record<string, unknown> } }).data
        .guide;
      expect(paidPreview.contentLocked).toBe(true);
      expect(paidPreview.keyTakeaways).toBeNull();
      expect(paidPreview.exampleMeals).toBeNull();
      expect(paidPreview.guidancePoints).toBeNull();
      expect(JSON.stringify(paidPreview)).not.toContain('PROTECTED_TAKEAWAY_1');
      expect(JSON.stringify(paidPreview)).not.toContain('PROTECTED_MEAL_TITLE');
    });
  });

  describe('Stage 4: Member Dashboard Overview, Enrolments & Nutrition Gating', () => {
    it('enforces auth, member-only scope, restricted overview, and blocks suspended/deleted users', async () => {
      await seedNutritionGuide({
        slug: 'free-hydration',
        category: 'Hydration Guidance',
        accessTier: 'free',
        status: 'published',
      });
      await seedNutritionGuide({
        slug: 'paid-macros',
        category: 'Nutrition Education',
        accessTier: 'paid_only',
        status: 'published',
      });

      const restrictedMember = await seedUser({
        email: 'restricted.dash@gymmy.example',
        name: 'Restricted Member',
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
      });
      const adminUser = await seedUser({
        email: 'admin.dash@gymmy.example',
        role: 'admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const app = new RouteAgent({ env });

      // Unauthenticated rejected
      expect((await app.get('/api/v1/member/overview')).status).toBe(401);
      expect((await app.get('/api/v1/member/activity')).status).toBe(401);

      // Admin cannot use member dashboard overview or bypass member boundaries
      const adminSession = await loginMemberWithCsrf(app, adminUser.email);
      expect(
        (await app.get('/api/v1/member/overview').set('Cookie', adminSession.cookieHeader)).status,
      ).toBe(403);

      // Restricted member receives own overview with honest non-fabricated states
      const memberSession = await loginMemberWithCsrf(app, restrictedMember.email);
      const ovRes = await app
        .get('/api/v1/member/overview')
        .set('Cookie', memberSession.cookieHeader);
      expect(ovRes.status).toBe(200);
      expect(ovRes.headers['cache-control']).toBe('private, no-store');

      const ov = (
        ovRes.body as {
          data: {
            profile: { email: string };
            verification: { emailVerified: boolean; verificationRequired: boolean };
            entitlement: { state: string };
            membershipSummary: {
              billingAvailable: boolean;
              scheduledPhase: string;
              trialUsed: boolean;
            };
            nutritionSummary: {
              publishedCount: number;
              freeCount: number;
              protectedCount: number;
              canAccessProtectedContent: boolean;
            };
            workoutsSummary: {
              available: boolean;
              scheduledPhase: string | null;
              totalWorkouts: number;
            };
          };
        }
      ).data;

      expect(ov.profile.email).toBe(restrictedMember.email);
      expect(ov.verification.emailVerified).toBe(false);
      expect(ov.verification.verificationRequired).toBe(true);
      expect(ov.entitlement.state).toBe('restricted');
      expect(ov.membershipSummary.billingAvailable).toBe(false);
      expect(ov.membershipSummary.trialUsed).toBe(false);
      expect(ov.nutritionSummary).toEqual({
        publishedCount: 2,
        freeCount: 1,
        protectedCount: 1,
        canAccessProtectedContent: false,
      });
      // Phase 5.5 shipped the workout_logs model, so the summary is now a real
      // read rather than a placeholder. This member has logged nothing yet.
      expect(ov.workoutsSummary).toEqual({
        available: true,
        scheduledPhase: null,
        totalWorkouts: 0,
        recentWorkouts: [],
      });

      // Suspending member immediately locks out dashboard overview
      await UserModel.updateOne(
        { _id: restrictedMember._id },
        { $set: { accountStatus: 'suspended' } },
      );
      expect(
        (await app.get('/api/v1/member/overview').set('Cookie', memberSession.cookieHeader)).status,
      ).toBe(403);
    });

    it('enforces OD-02, entitlement tiers, cross-member IDOR blocking, historical access, and atomic max-3 active enrolments', async () => {
      const freeProg = await seedProgram({ slug: 'free-prog', accessTier: 'free' });
      const trialProgA = await seedProgram({ slug: 'trial-prog-a', accessTier: 'trial_or_paid' });
      const trialProgB = await seedProgram({ slug: 'trial-prog-b', accessTier: 'trial_or_paid' });
      const trialProgC = await seedProgram({ slug: 'trial-prog-c', accessTier: 'trial_or_paid' });
      const trialProgD = await seedProgram({ slug: 'trial-prog-d', accessTier: 'trial_or_paid' });
      const paidOnlyProg = await seedProgram({ slug: 'paid-only-prog', accessTier: 'paid_only' });
      const draftProg = await seedProgram({
        slug: 'draft-prog',
        status: 'draft',
        accessTier: 'free',
      });

      const unverified = await seedUser({
        email: 'unv.enr@gymmy.example',
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
      });
      const freeMember = await seedUser({
        email: 'free.enr@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const trialMember = await seedUser({
        email: 'trial.enr@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const otherMember = await seedUser({
        email: 'other.enr@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });

      const app = new RouteAgent({
        env,
        membershipProvider: makeProvider({
          [trialMember._id.toString()]: {
            subscriptionStatus: 'trialing',
            trialUsed: true,
            trialEndsAt: new Date(Date.now() + 86_400_000),
            currentPeriodEnd: null,
          },
          [otherMember._id.toString()]: {
            subscriptionStatus: 'active',
            trialUsed: true,
            trialEndsAt: null,
            currentPeriodEnd: new Date(Date.now() + 86_400_000),
          },
        }),
      });

      // 1. OD-02: Unverified member blocked from BOTH free and paid programmes
      const unvSess = await loginMemberWithCsrf(app, unverified.email);
      const unvFreeRes = await app
        .post('/api/v1/member/enrollments')
        .set('Cookie', unvSess.cookieHeader)
        .set('X-CSRF-Token', unvSess.csrfToken)
        .send({ programId: freeProg._id.toString() });
      expect(unvFreeRes.status).toBe(403);
      expect((unvFreeRes.body as { error: { code: string } }).error.code).toBe(
        'EMAIL_VERIFICATION_REQUIRED',
      );

      // 2. Verified free member can enrol in free programme, blocked on paid tiers, client userId rejected
      const freeSess = await loginMemberWithCsrf(app, freeMember.email);
      const clientInjected = await app
        .post('/api/v1/member/enrollments')
        .set('Cookie', freeSess.cookieHeader)
        .set('X-CSRF-Token', freeSess.csrfToken)
        .send({ programId: freeProg._id.toString(), userId: otherMember._id.toString() });
      expect(clientInjected.status).toBe(400);

      const freeOk = await app
        .post('/api/v1/member/enrollments')
        .set('Cookie', freeSess.cookieHeader)
        .set('X-CSRF-Token', freeSess.csrfToken)
        .send({ programId: freeProg._id.toString() });
      expect(freeOk.status).toBe(201);
      const freeEnrollmentId = (freeOk.body as { data: { enrollment: { id: string } } }).data
        .enrollment.id;

      const freePaidBlocked = await app
        .post('/api/v1/member/enrollments')
        .set('Cookie', freeSess.cookieHeader)
        .set('X-CSRF-Token', freeSess.csrfToken)
        .send({ programId: trialProgA._id.toString() });
      expect(freePaidBlocked.status).toBe(403);
      expect((freePaidBlocked.body as { error: { code: string } }).error.code).toBe(
        'ENTITLEMENT_REQUIRED',
      );

      // Draft programme cannot be enrolled
      expect(
        (
          await app
            .post('/api/v1/member/enrollments')
            .set('Cookie', freeSess.cookieHeader)
            .set('X-CSRF-Token', freeSess.csrfToken)
            .send({ programId: draftProg._id.toString() })
        ).status,
      ).toBe(404);

      // 3. Cross-member IDOR blocked on GET and PATCH /api/v1/member/enrollments/:enrollmentId
      const otherSess = await loginMemberWithCsrf(app, otherMember.email);
      expect(
        (
          await app
            .get(`/api/v1/member/enrollments/${freeEnrollmentId}`)
            .set('Cookie', otherSess.cookieHeader)
        ).status,
      ).toBe(404);
      expect(
        (
          await app
            .patch(`/api/v1/member/enrollments/${freeEnrollmentId}`)
            .set('Cookie', otherSess.cookieHeader)
            .set('X-CSRF-Token', otherSess.csrfToken)
            .send({ status: 'cancelled' })
        ).status,
      ).toBe(404);

      // 4. Trialing member blocked on paid_only programme
      const trialSess = await loginMemberWithCsrf(app, trialMember.email);
      expect(
        (
          await app
            .post('/api/v1/member/enrollments')
            .set('Cookie', trialSess.cookieHeader)
            .set('X-CSRF-Token', trialSess.csrfToken)
            .send({ programId: paidOnlyProg._id.toString() })
        ).status,
      ).toBe(403);

      // 5. Concurrent max-3 active enrolments race test
      const concurrentPrograms = [freeProg, trialProgA, trialProgB, trialProgC, trialProgD];
      const raceResults = await Promise.all(
        concurrentPrograms.map((p) =>
          app
            .post('/api/v1/member/enrollments')
            .set('Cookie', trialSess.cookieHeader)
            .set('X-CSRF-Token', trialSess.csrfToken)
            .send({ programId: p._id.toString() }),
        ),
      );
      const createdCount = raceResults.filter((r) => r.status === 201).length;
      const limitRejectedCount = raceResults.filter(
        (r) =>
          r.status === 409 &&
          (r.body as { error: { code: string } }).error.code === 'ENROLLMENT_LIMIT_REACHED',
      ).length;
      expect(createdCount).toBe(3);
      expect(limitRejectedCount).toBe(2);

      const persistedUser = await UserModel.findById(trialMember._id).lean();
      expect(persistedUser?.activeEnrollmentCount).toBe(3);

      const activeDocs = await ProgramEnrollmentModel.find({
        userId: trialMember._id,
        status: 'active',
      }).lean();
      expect(activeDocs).toHaveLength(3);

      const firstCreated = raceResults.find((r) => r.status === 201);
      const firstEnrollment = (
        firstCreated?.body as { data: { enrollment: { id: string; programId: string } } }
      ).data.enrollment;

      // Cancel one active slot -> frees slot and preserves historical cancelled enrolment
      const cancelRes = await app
        .patch(`/api/v1/member/enrollments/${firstEnrollment.id}`)
        .set('Cookie', trialSess.cookieHeader)
        .set('X-CSRF-Token', trialSess.csrfToken)
        .send({ status: 'cancelled' });
      expect(cancelRes.status).toBe(200);
      expect(
        (cancelRes.body as { data: { enrollment: { status: string } } }).data.enrollment.status,
      ).toBe('cancelled');

      const afterCancelUser = await UserModel.findById(trialMember._id).lean();
      expect(afterCancelUser?.activeEnrollmentCount).toBe(2);

      // Historical cancelled enrolment remains readable
      const histRes = await app
        .get('/api/v1/member/enrollments?status=cancelled')
        .set('Cookie', trialSess.cookieHeader);
      expect(histRes.status).toBe(200);
      expect(
        (histRes.body as { data: { enrollments: Array<{ id: string }>; activeCount: number } }).data
          .enrollments,
      ).toHaveLength(1);
      expect((histRes.body as { data: { activeCount: number } }).data.activeCount).toBe(2);
    });

    it('enforces server-side verification & entitlement rules on /api/v1/member/nutrition* without frontend bypass', async () => {
      await seedNutritionGuide({
        slug: 'member-free-guide',
        accessTier: 'free',
        status: 'published',
      });
      await seedNutritionGuide({
        slug: 'member-trial-guide',
        accessTier: 'trial_or_paid',
        status: 'published',
      });
      await seedNutritionGuide({
        slug: 'member-paid-guide',
        accessTier: 'paid_only',
        status: 'published',
      });

      const unverified = await seedUser({
        email: 'unv.nutr@gymmy.example',
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
      });
      const verifiedFree = await seedUser({
        email: 'free.nutr@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const trialing = await seedUser({
        email: 'trial.nutr@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const paidMember = await seedUser({
        email: 'paid.nutr@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const superAdmin = await seedUser({
        email: 'super.nutr@gymmy.example',
        role: 'super_admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const app = new RouteAgent({
        env,
        membershipProvider: makeProvider({
          [trialing._id.toString()]: {
            subscriptionStatus: 'trialing',
            trialUsed: true,
            trialEndsAt: new Date(Date.now() + 86_400_000),
            currentPeriodEnd: null,
          },
          [paidMember._id.toString()]: {
            subscriptionStatus: 'active',
            trialUsed: true,
            trialEndsAt: null,
            currentPeriodEnd: new Date(Date.now() + 86_400_000),
          },
        }),
      });

      expect((await app.get('/api/v1/member/nutrition')).status).toBe(401);
      expect((await app.get('/api/v1/member/nutrition/member-trial-guide')).status).toBe(401);

      // Unverified member blocked on protected guide, strict unknown query params rejected
      const unvSess = await loginMemberWithCsrf(app, unverified.email);
      expect(
        (
          await app
            .get('/api/v1/member/nutrition?hasAccess=true')
            .set('Cookie', unvSess.cookieHeader)
        ).status,
      ).toBe(400);
      const unvProtected = await app
        .get('/api/v1/member/nutrition/member-trial-guide')
        .set('Cookie', unvSess.cookieHeader);
      expect(unvProtected.status).toBe(403);
      expect((unvProtected.body as { error: { code: string } }).error.code).toBe(
        'EMAIL_VERIFICATION_REQUIRED',
      );

      // Verified free member blocked on trial_or_paid, allowed on free
      const freeSess = await loginMemberWithCsrf(app, verifiedFree.email);
      expect(
        (
          await app
            .get('/api/v1/member/nutrition/member-free-guide')
            .set('Cookie', freeSess.cookieHeader)
        ).status,
      ).toBe(200);
      const freeProtected = await app
        .get('/api/v1/member/nutrition/member-trial-guide')
        .set('Cookie', freeSess.cookieHeader);
      expect(freeProtected.status).toBe(403);
      expect((freeProtected.body as { error: { code: string } }).error.code).toBe(
        'ENTITLEMENT_REQUIRED',
      );

      // Trialing member accesses trial_or_paid but NOT paid_only
      const trialSess = await loginMemberWithCsrf(app, trialing.email);
      const trialGuide = await app
        .get('/api/v1/member/nutrition/member-trial-guide')
        .set('Cookie', trialSess.cookieHeader);
      expect(trialGuide.status).toBe(200);
      expect(
        (trialGuide.body as { data: { guide: { keyTakeaways: string[] } } }).data.guide
          .keyTakeaways,
      ).toEqual(['PROTECTED_TAKEAWAY_1', 'PROTECTED_TAKEAWAY_2']);
      expect(
        (
          await app
            .get('/api/v1/member/nutrition/member-paid-guide')
            .set('Cookie', trialSess.cookieHeader)
        ).status,
      ).toBe(403);

      // Active paid member accesses paid_only
      const paidSess = await loginMemberWithCsrf(app, paidMember.email);
      expect(
        (
          await app
            .get('/api/v1/member/nutrition/member-paid-guide')
            .set('Cookie', paidSess.cookieHeader)
        ).status,
      ).toBe(200);

      // Admin/Super Admin cannot bypass member nutrition endpoint
      const saSess = await loginMemberWithCsrf(app, superAdmin.email);
      expect(
        (
          await app
            .get('/api/v1/member/nutrition/member-trial-guide')
            .set('Cookie', saSess.cookieHeader)
        ).status,
      ).toBe(403);
    });

    it('preserves admin vs super_admin RBAC separation and cleans member enrolments on account deletion', async () => {
      const freeProg = await seedProgram({ slug: 'cleanup-prog', accessTier: 'free' });
      const member = await seedUser({
        email: 'rbac.member@gymmy.example',
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const admin = await seedUser({
        email: 'rbac.admin@gymmy.example',
        role: 'admin',
        accountStatus: 'active',
        emailVerified: true,
      });
      const superAdmin = await seedUser({
        email: 'rbac.super@gymmy.example',
        role: 'super_admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const app = new RouteAgent({ env });

      // Regular admin blocked from member records; Super Admin retains authorized access
      const adminSess = await loginMemberWithCsrf(app, admin.email);
      expect(
        (
          await app
            .get(`/api/v1/admin/users/${member._id.toString()}`)
            .set('Cookie', adminSess.cookieHeader)
        ).status,
      ).toBe(403);

      const saSess = await loginMemberWithCsrf(app, superAdmin.email);
      expect(
        (
          await app
            .get(`/api/v1/admin/users/${member._id.toString()}`)
            .set('Cookie', saSess.cookieHeader)
        ).status,
      ).toBe(200);

      // Member enrols, then deletes account -> enrolments cleaned up cleanly
      const memberSess = await loginMemberWithCsrf(app, member.email);
      const enrollRes = await app
        .post('/api/v1/member/enrollments')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ programId: freeProg._id.toString() });
      expect(enrollRes.status).toBe(201);
      expect(await ProgramEnrollmentModel.countDocuments({ userId: member._id })).toBe(1);

      const delRes = await app
        .delete('/api/v1/users/account')
        .set('Cookie', memberSess.cookieHeader)
        .set('X-CSRF-Token', memberSess.csrfToken)
        .send({ currentPassword: DEFAULT_TEST_PASSWORD, confirmation: 'DELETE' });
      expect(delRes.status).toBe(200);
      expect(await ProgramEnrollmentModel.countDocuments({ userId: member._id })).toBe(0);
      const deletedUser = await UserModel.findById(member._id).lean();
      expect(deletedUser?.activeEnrollmentCount).toBe(0);

      expect(Types.ObjectId.isValid(member._id.toString())).toBe(true);
    });
  });
});
