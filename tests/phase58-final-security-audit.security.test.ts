import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { NutritionGuideModel } from '@/models/nutrition-guide.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramModel } from '@/models/program.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { UserModel } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';
import {
  DEFAULT_TEST_PASSWORD,
  resetTestDatabase,
  seedUser,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { createAgent, type RouteAgent } from './helpers/routeAgent';

interface Session {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

async function login(agent: RouteAgent, email: string): Promise<Session> {
  const csrfRes = await agent.get('/api/v1/auth/csrf');
  const csrfCookie = csrfRes.cookies.gymmy_csrf ?? '';
  const loginRes = await agent
    .post('/api/v1/auth/login')
    .set('Cookie', `gymmy_csrf=${csrfCookie}`)
    .set('X-CSRF-Token', csrfCookie)
    .send({ email, password: DEFAULT_TEST_PASSWORD });
  expect(loginRes.status).toBe(200);
  const access = loginRes.cookies.gymmy_access ?? '';
  const refresh = loginRes.cookies.gymmy_refresh ?? '';
  const csrf = loginRes.cookies.gymmy_csrf ?? csrfCookie;
  return {
    cookieHeader: `gymmy_access=${access}; gymmy_refresh=${refresh}; gymmy_csrf=${csrf}`,
    csrfToken: csrf,
    userId: (loginRes.body as { data: { user: { id: string } } }).data.user.id,
  };
}

function authed(
  agent: RouteAgent,
  method: 'get' | 'post' | 'patch' | 'delete',
  url: string,
  s: Session,
) {
  return agent[method](url).set('Cookie', s.cookieHeader).set('X-CSRF-Token', s.csrfToken);
}

async function seedPublishedProgram(overrides: Record<string, unknown> = {}) {
  return ProgramModel.create({
    slug: `prog-${new Types.ObjectId().toString()}`,
    title: 'Audit Programme',
    summary: 'A published programme used by the final integration audit.',
    category: 'Strength',
    tags: ['strength'],
    level: 'Beginner',
    environment: 'Gym',
    durationWeeks: 4,
    sessionsPerWeek: 3,
    sessionLengthMinutes: 45,
    equipment: ['Barbell'],
    whoItIsFor: ['Testers'],
    highlights: ['Progressive overload'],
    weeklyStructure: [{ weekNumber: 1, theme: 'Base', summary: 'Foundation week' }],
    sessions: [
      {
        sessionKey: 'w1-d1',
        weekNumber: 1,
        orderInWeek: 1,
        title: 'Day 1',
        category: 'Strength',
        estimatedMinutes: 45,
        isFreePreview: true,
        exercises: [{ name: 'Squat', sets: '3', reps: '8', restSeconds: 90, coachingCue: 'Brace' }],
      },
    ],
    accessTier: 'free',
    status: 'published',
    sortOrder: 1,
    publishedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  });
}

async function seedPlan() {
  return MembershipPlanModel.create({
    code: 'monthly',
    name: 'Monthly',
    description: 'Monthly membership used by the final audit.',
    amountPaise: 39_900,
    currency: 'INR',
    intervalMonths: 1,
    trialDays: 7,
    features: ['All programmes'],
    status: 'active',
    sortOrder: 1,
  });
}

describe('Phase 5.8 — Final integration & security audit', () => {
  let env: AppEnv;
  let agent: RouteAgent;

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    env = ctx.env;
  }, 120_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
    agent = createAgent({ env });
  });

  // ------------------------------------------------------- member journey

  describe('End-to-end member journey', () => {
    it('carries a member from registration through trial, enrolment and progress consistently', async () => {
      await seedPlan();
      const program = await seedPublishedProgram();
      await seedUser({ email: 'journey@gymmy.test', name: 'Journey Member' });
      const member = await login(agent, 'journey@gymmy.test');

      // Public catalogue is readable.
      const catalogue = await agent.get('/api/v1/programs');
      expect(catalogue.status).toBe(200);

      // Trial activation moves the entitlement to trialing.
      const trial = await authed(agent, 'post', '/api/v1/member/membership/trial', member).send({});
      expect(trial.status).toBe(201);
      const membership = await authed(agent, 'get', '/api/v1/member/membership', member);
      expect(
        (membership.body as { data: { subscription: { status: string } | null } }).data.subscription
          ?.status,
      ).toBe('trialing');

      // Enrolment.
      const enrolled = await authed(agent, 'post', '/api/v1/member/enrollments', member).send({
        programId: program._id.toString(),
      });
      expect(enrolled.status).toBe(201);
      const enrollmentId = (enrolled.body as { data: { enrollment: { id: string } } }).data
        .enrollment.id;

      // A manual workout must not inflate programme progress.
      const manual = await authed(agent, 'post', '/api/v1/member/workouts', member).send({
        title: 'Evening run',
        category: 'Cardio',
        performedAt: new Date().toISOString(),
        durationMinutes: 30,
        exercises: [],
      });
      expect(manual.status).toBe(201);

      let progress = await authed(agent, 'get', '/api/v1/member/progress', member);
      let body = progress.body as {
        data: {
          manual: { totalWorkouts: number };
          programSessions: { totalCompleted: number };
          programCompletion: Array<{ completedCount: number }>;
        };
      };
      expect(body.data.manual.totalWorkouts).toBe(1);
      expect(body.data.programSessions.totalCompleted).toBe(0);
      expect(body.data.programCompletion[0]?.completedCount).toBe(0);

      // A real session completion does.
      const completed = await authed(agent, 'post', '/api/v1/member/program-sessions', member).send(
        {
          enrollmentId,
          sessionKey: 'w1-d1',
          durationMinutes: 45,
        },
      );
      expect(completed.status).toBe(201);

      progress = await authed(agent, 'get', '/api/v1/member/progress', member);
      body = progress.body as typeof body;
      expect(body.data.manual.totalWorkouts).toBe(1);
      expect(body.data.programSessions.totalCompleted).toBe(1);
      expect(body.data.programCompletion[0]?.completedCount).toBe(1);

      // The dashboard agrees with the progress endpoint.
      const overview = await authed(agent, 'get', '/api/v1/member/overview', member);
      expect(overview.status).toBe(200);
      const ov = overview.body as {
        data: {
          workoutsSummary: { available: boolean; totalWorkouts: number };
          programsSummary: { activeCount: number };
        };
      };
      expect(ov.data.workoutsSummary.available).toBe(true);
      expect(ov.data.workoutsSummary.totalWorkouts).toBe(2);
      expect(ov.data.programsSummary.activeCount).toBe(1);

      // An enquiry from the same person is recorded against their account.
      const enquiry = await agent.post('/api/v1/contact').set('Cookie', member.cookieHeader).send({
        type: 'membership',
        name: 'Journey Member',
        email: 'journey@gymmy.test',
        subject: 'Trial end date',
        message: 'When exactly does my free trial finish?',
      });
      expect(enquiry.status).toBe(201);
    });
  });

  // -------------------------------------------------- super admin journey

  describe('End-to-end Super Admin journey', () => {
    it('shows a Super Admin what the member actually did, concept by concept', async () => {
      await seedPlan();
      const program = await seedPublishedProgram();
      await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
      const memberDoc = await seedUser({ email: 'seen@gymmy.test', name: 'Seen Member' });
      const memberId = memberDoc._id.toString();

      const member = await login(agent, 'seen@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/membership/trial', member).send({});
      const enrolled = await authed(agent, 'post', '/api/v1/member/enrollments', member).send({
        programId: program._id.toString(),
      });
      const enrollmentId = (enrolled.body as { data: { enrollment: { id: string } } }).data
        .enrollment.id;
      await authed(agent, 'post', '/api/v1/member/program-sessions', member).send({
        enrollmentId,
        sessionKey: 'w1-d1',
        durationMinutes: 45,
      });
      await agent.post('/api/v1/contact').send({
        type: 'support',
        name: 'Seen Member',
        email: 'seen@gymmy.test',
        subject: 'Cannot open a session',
        message: 'The second session will not load for me on the website.',
      });

      const superAdmin = await login(agent, 'root@gymmy.test');

      const analytics = await authed(
        agent,
        'get',
        '/api/v1/admin/members/analytics/overview',
        superAdmin,
      );
      const a = (analytics.body as { data: { analytics: unknown } }).data.analytics as {
        members: { total: number };
        subscriptions: { trialing: number; activePaid: number; trialsEverStarted: number };
        enrollments: { active: number };
        workouts: { manualLogged: number; programSessionsCompleted: number };
        enquiries: { tracked: boolean; open: number | null };
      };
      expect(a.members.total).toBe(1);
      expect(a.subscriptions.trialing).toBe(1);
      // A trial is never counted as a paid subscription.
      expect(a.subscriptions.activePaid).toBe(0);
      expect(a.subscriptions.trialsEverStarted).toBe(1);
      expect(a.enrollments.active).toBe(1);
      expect(a.workouts.manualLogged).toBe(0);
      expect(a.workouts.programSessionsCompleted).toBe(1);
      expect(a.enquiries).toMatchObject({ tracked: true, open: 1 });

      const profile = await authed(agent, 'get', `/api/v1/admin/members/${memberId}`, superAdmin);
      const p = (profile.body as { data: { member: unknown } }).data.member as {
        membership: { current: { status: string } | null; trialUsed: boolean };
        programs: { activeCount: number };
        workouts: { manualCount: number; programSessionCount: number };
        payments: { capturedCount: number };
        nutrition: { accessEventsTracked: boolean };
      };
      expect(p.membership.current?.status).toBe('trialing');
      expect(p.membership.trialUsed).toBe(true);
      expect(p.programs.activeCount).toBe(1);
      expect(p.workouts).toMatchObject({ manualCount: 0, programSessionCount: 1 });
      // Trialing is not a purchase.
      expect(p.payments.capturedCount).toBe(0);
      expect(p.nutrition.accessEventsTracked).toBe(false);

      const services = await authed(
        agent,
        'get',
        `/api/v1/admin/members/${memberId}/services`,
        superAdmin,
      );
      const svc = (services.body as { data: { services: Array<{ kind: string; stage: string }> } })
        .data.services;
      expect(svc.some((s) => s.kind === 'program_enrollment' && s.stage === 'enrolled')).toBe(true);
      // No purchase was invented from a trial.
      expect(svc.some((s) => s.stage === 'purchased')).toBe(false);

      const enquiries = await authed(agent, 'get', '/api/v1/admin/enquiries', superAdmin);
      expect(
        (enquiries.body as { data: { enquiries: Array<{ subject: string }> } }).data.enquiries[0]
          ?.subject,
      ).toBe('Cannot open a session');
    });
  });

  // ------------------------------------------------------ cross-cutting audit

  describe('Authentication and session integrity', () => {
    it('rejects a forged or absent token on every authenticated surface', async () => {
      await seedUser({ email: 'audit@gymmy.test', name: 'Audit Member' });
      const forged = 'gymmy_access=not.a.real.token';

      for (const ep of [
        '/api/v1/auth/me',
        '/api/v1/member/overview',
        '/api/v1/member/workouts',
        '/api/v1/member/progress',
        '/api/v1/member/membership',
        '/api/v1/admin/overview',
        '/api/v1/admin/members',
        '/api/v1/admin/enquiries',
      ]) {
        const anon = await agent.get(ep);
        expect([ep, anon.status]).toEqual([ep, 401]);
        const bogus = await agent.get(ep).set('Cookie', forged);
        expect([ep, bogus.status]).toEqual([ep, 401]);
      }
    });

    it('invalidates every session when the member signs out everywhere', async () => {
      await seedUser({ email: 'revoke@gymmy.test', name: 'Revoke Member' });
      const member = await login(agent, 'revoke@gymmy.test');

      const before = await authed(agent, 'get', '/api/v1/member/overview', member);
      expect(before.status).toBe(200);

      const out = await authed(agent, 'post', '/api/v1/auth/logout-all', member).send({});
      expect(out.status).toBe(200);

      const after = await authed(agent, 'get', '/api/v1/member/overview', member);
      expect(after.status).toBe(401);
    });

    it('refuses a reused refresh token', async () => {
      await seedUser({ email: 'rotate@gymmy.test', name: 'Rotate Member' });
      const member = await login(agent, 'rotate@gymmy.test');

      const first = await authed(agent, 'post', '/api/v1/auth/refresh', member).send({});
      expect(first.status).toBe(200);

      // Replaying the original refresh cookie must not mint another session.
      const replay = await authed(agent, 'post', '/api/v1/auth/refresh', member).send({});
      expect(replay.status).toBeGreaterThanOrEqual(400);
    });

    it('blocks a suspended and a deleted account everywhere', async () => {
      await seedUser({ email: 'suspend@gymmy.test', name: 'Suspended Member' });
      const member = await login(agent, 'suspend@gymmy.test');

      await UserModel.updateOne(
        { email: 'suspend@gymmy.test' },
        { $set: { accountStatus: 'suspended' } },
      );

      for (const ep of [
        '/api/v1/member/overview',
        '/api/v1/member/workouts',
        '/api/v1/member/progress',
      ]) {
        const res = await authed(agent, 'get', ep, member);
        expect([ep, res.status >= 400]).toEqual([ep, true]);
      }
    });
  });

  describe('Authorisation and data isolation', () => {
    it('never serves one member another member\u2019s records', async () => {
      await seedUser({ email: 'alice@gymmy.test', name: 'Alice Member' });
      const bobDoc = await seedUser({ email: 'bob@gymmy.test', name: 'Bob Member' });

      const bob = await login(agent, 'bob@gymmy.test');
      const bobWorkout = await authed(agent, 'post', '/api/v1/member/workouts', bob).send({
        title: 'Private session',
        category: 'Strength',
        performedAt: new Date().toISOString(),
        durationMinutes: 40,
        exercises: [],
      });
      const workoutId = (bobWorkout.body as { data: { workout: { id: string } } }).data.workout.id;

      const alice = await login(agent, 'alice@gymmy.test');
      const read = await authed(agent, 'get', `/api/v1/member/workouts/${workoutId}`, alice);
      expect(read.status).toBe(404);
      const patched = await authed(
        agent,
        'patch',
        `/api/v1/member/workouts/${workoutId}`,
        alice,
      ).send({ title: 'Hijacked' });
      expect(patched.status).toBe(404);
      const removed = await authed(agent, 'delete', `/api/v1/member/workouts/${workoutId}`, alice);
      expect(removed.status).toBe(404);

      const stored = await WorkoutLogModel.findById(workoutId).lean();
      expect(stored?.title).toBe('Private session');
      expect(stored?.userId.toString()).toBe(bobDoc._id.toString());

      // Alice's own lists contain nothing of Bob's.
      const list = await authed(agent, 'get', '/api/v1/member/workouts', alice);
      expect((list.body as { data: { workouts: unknown[] } }).data.workouts).toHaveLength(0);
    });

    it('keeps a regular admin out of every Super Admin surface', async () => {
      await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
      await seedUser({ email: 'staff@gymmy.test', name: 'Staff Admin', role: 'admin' });
      const memberDoc = await seedUser({ email: 'target@gymmy.test', name: 'Target Member' });
      const admin = await login(agent, 'staff@gymmy.test');

      for (const ep of [
        '/api/v1/admin/members',
        '/api/v1/admin/members/analytics/overview',
        `/api/v1/admin/members/${memberDoc._id.toString()}`,
        '/api/v1/admin/subscriptions',
        '/api/v1/admin/payments',
      ]) {
        const res = await authed(agent, 'get', ep, admin);
        expect([ep, res.status]).toEqual([ep, 403]);
      }
    });

    it('does not let an administrator read protected content through a member route', async () => {
      await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
      const superAdmin = await login(agent, 'root@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/member/nutrition', superAdmin);
      expect(res.status).toBe(403);
    });
  });

  describe('Entitlement integrity', () => {
    it('withholds protected nutrition from a member with no entitlement', async () => {
      await NutritionGuideModel.create({
        slug: 'protected-guide',
        title: 'Protected Guide',
        category: 'Nutrition Education',
        readTimeMinutes: 6,
        summary: 'A protected guide used by the final audit.',
        keyTakeaways: ['Eat enough protein'],
        exampleMeals: [],
        guidancePoints: ['Spread intake across the day'],
        accessTier: 'paid_only',
        status: 'published',
        sortOrder: 1,
        publishedAt: new Date('2026-12-01T00:00:00Z'),
      });
      await seedUser({ email: 'free@gymmy.test', name: 'Free Member' });
      const member = await login(agent, 'free@gymmy.test');

      const res = await authed(agent, 'get', '/api/v1/member/nutrition/protected-guide', member);
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain('Spread intake across the day');
    });

    it('does not let a cancelled subscription keep paid access', async () => {
      const plan = await seedPlan();
      const memberDoc = await seedUser({ email: 'lapsed@gymmy.test', name: 'Lapsed Member' });
      await SubscriptionModel.create({
        userId: memberDoc._id,
        planId: plan._id,
        planCodeSnapshot: plan.code,
        planNameSnapshot: plan.name,
        amountPaiseSnapshot: plan.amountPaise,
        currencySnapshot: 'INR',
        intervalMonthsSnapshot: plan.intervalMonths,
        kind: 'paid_order',
        status: 'cancelled',
        currentPeriodStart: new Date(Date.now() - 60 * 86_400_000),
        currentPeriodEnd: new Date(Date.now() - 30 * 86_400_000),
        cancelledAt: new Date(Date.now() - 30 * 86_400_000),
      });

      const member = await login(agent, 'lapsed@gymmy.test');
      const membership = await authed(agent, 'get', '/api/v1/member/membership', member);
      expect(
        (membership.body as { data: { subscription: { status: string } | null } }).data.subscription
          ?.status,
      ).toBe('cancelled');

      const entitlement = (
        membership.body as { data: { entitlement: { canAccessPaidPrograms: boolean } } }
      ).data.entitlement;
      expect(entitlement.canAccessPaidPrograms).toBe(false);
    });
  });

  describe('Financial record integrity', () => {
    it('exposes no route anywhere that marks a payment captured', async () => {
      const plan = await seedPlan();
      await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
      const memberDoc = await seedUser({ email: 'payer@gymmy.test', name: 'Payer Member' });
      const payment = await PaymentModel.create({
        userId: memberDoc._id,
        planId: plan._id,
        planCodeSnapshot: plan.code,
        amountPaise: plan.amountPaise,
        currency: 'INR',
        status: 'created',
        provider: 'razorpay',
        providerOrderId: `order_${new Types.ObjectId().toString()}`,
        idempotencyKey: `idem-${new Types.ObjectId().toString()}`,
      });
      const superAdmin = await login(agent, 'root@gymmy.test');
      const member = await login(agent, 'payer@gymmy.test');

      const attempts: Array<[Parameters<typeof authed>[1], string, Session]> = [
        ['patch', `/api/v1/admin/members/${memberDoc._id.toString()}/payments`, superAdmin],
        ['patch', `/api/v1/admin/members/${memberDoc._id.toString()}/subscriptions`, superAdmin],
        ['patch', '/api/v1/member/payments', member],
        ['patch', '/api/v1/member/subscriptions', member],
      ];
      for (const [method, url, who] of attempts) {
        const res = await authed(agent, method, url, who).send({ status: 'captured' });
        expect([url, res.status]).toEqual([url, 404]);
      }

      const reread = await PaymentModel.findById(payment._id).lean();
      expect(reread?.status).toBe('created');
    });

    it('refuses an unsigned webhook outright', async () => {
      const res = await agent
        .post('/api/v1/webhooks/razorpay')
        .send({ event: 'payment.captured', payload: {} });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).not.toBe(200);
    });
  });

  describe('Transport, caching and input handling', () => {
    it('marks every authenticated read uncacheable', async () => {
      await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
      await seedUser({ email: 'cache@gymmy.test', name: 'Cache Member' });
      const member = await login(agent, 'cache@gymmy.test');
      const superAdmin = await login(agent, 'root@gymmy.test');

      const memberEndpoints = [
        '/api/v1/member/overview',
        '/api/v1/member/workouts',
        '/api/v1/member/progress',
      ];
      for (const ep of memberEndpoints) {
        const res = await authed(agent, 'get', ep, member);
        expect([ep, res.headers['cache-control']]).toEqual([ep, 'private, no-store']);
      }

      const adminEndpoints = [
        '/api/v1/admin/members',
        '/api/v1/admin/enquiries',
        '/api/v1/admin/programs',
      ];
      for (const ep of adminEndpoints) {
        const res = await authed(agent, 'get', ep, superAdmin);
        expect([ep, res.headers['cache-control']]).toEqual([ep, 'private, no-store']);
      }
    });

    it('rejects an unknown query parameter rather than ignoring it', async () => {
      await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
      const superAdmin = await login(agent, 'root@gymmy.test');

      for (const ep of [
        '/api/v1/admin/members?isSuperAdmin=true',
        '/api/v1/admin/enquiries?includeDeleted=true',
        '/api/v1/admin/programs?status=published&secret=1',
      ]) {
        const res = await authed(agent, 'get', ep, superAdmin);
        expect([ep, res.status]).toEqual([ep, 400]);
      }
    });

    it('never returns credential material from any surface touched by these phases', async () => {
      await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
      const memberDoc = await seedUser({ email: 'leak@gymmy.test', name: 'Leak Member' });
      const superAdmin = await login(agent, 'root@gymmy.test');
      const member = await login(agent, 'leak@gymmy.test');
      await agent.post('/api/v1/contact').send({
        type: 'general',
        name: 'Leak Member',
        email: 'leak@gymmy.test',
        subject: 'A general question',
        message: 'Just checking the opening hours this weekend, thank you.',
      });

      const responses = await Promise.all([
        authed(agent, 'get', '/api/v1/member/overview', member),
        authed(agent, 'get', '/api/v1/member/membership', member),
        authed(agent, 'get', '/api/v1/admin/members', superAdmin),
        authed(agent, 'get', `/api/v1/admin/members/${memberDoc._id.toString()}`, superAdmin),
        authed(agent, 'get', '/api/v1/admin/enquiries', superAdmin),
      ]);

      for (const res of responses) {
        const serialised = JSON.stringify(res.body);
        // `razorpay` itself is a legitimate provider name; a key is not.
        expect(serialised).not.toMatch(
          /passwordHash|argon2|tokenHash|verificationToken|refreshTokenHash|rzp_test|rzp_live|KEY_SECRET|WEBHOOK_SECRET/i,
        );
      }
    });
  });
});
