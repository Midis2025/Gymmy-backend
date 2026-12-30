import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramModel } from '@/models/program.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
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

async function seedPlan() {
  return MembershipPlanModel.create({
    code: 'monthly',
    name: 'Monthly',
    description: 'Monthly membership for testing.',
    amountPaise: 39_900,
    currency: 'INR',
    intervalMonths: 1,
    trialDays: 7,
    features: ['All programmes'],
    status: 'active',
    sortOrder: 1,
  });
}

/** A published programme, so the CMS archive/publish rules have something real to act on. */
async function seedProgram(overrides: Record<string, unknown> = {}) {
  return ProgramModel.create({
    slug: `prog-${new Types.ObjectId().toString()}`,
    title: 'Baseline Strength',
    summary: 'A structured strength programme used by the Phase 5.7 tests.',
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

describe('Phase 5.7 â Super Admin member management, analytics & CMS security', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let superAdmin: Session;
  let memberId: string;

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
    await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
    await seedUser({ email: 'staff@gymmy.test', name: 'Staff Admin', role: 'admin' });
    const member = await seedUser({ email: 'member@gymmy.test', name: 'Mia Member' });
    memberId = member._id.toString();
    superAdmin = await login(agent, 'root@gymmy.test');
  });

  // ---------------------------------------------------------------- RBAC

  describe('Server-authoritative RBAC', () => {
    const memberEndpoints = (id: string) => [
      '/api/v1/admin/members',
      '/api/v1/admin/members/analytics/overview',
      `/api/v1/admin/members/${id}`,
      `/api/v1/admin/members/${id}/enrollments`,
      `/api/v1/admin/members/${id}/subscriptions`,
      `/api/v1/admin/members/${id}/payments`,
      `/api/v1/admin/members/${id}/workouts`,
      `/api/v1/admin/members/${id}/services`,
      `/api/v1/admin/members/${id}/activity`,
      `/api/v1/admin/members/${id}/audit-logs`,
      `/api/v1/admin/members/${id}/notes`,
    ];

    it('rejects a regular admin with 403 on every member-management endpoint', async () => {
      const admin = await login(agent, 'staff@gymmy.test');
      for (const ep of memberEndpoints(memberId)) {
        const res = await authed(agent, 'get', ep, admin);
        expect([ep, res.status]).toEqual([ep, 403]);
        expect((res.body as { error: { code: string } }).error.code).toBe('FORBIDDEN');
      }
    });

    it('rejects a member with 403 and an unauthenticated caller with 401', async () => {
      const member = await login(agent, 'member@gymmy.test');
      const asMember = await authed(agent, 'get', '/api/v1/admin/members', member);
      expect(asMember.status).toBe(403);

      const anon = await agent.get('/api/v1/admin/members');
      expect(anon.status).toBe(401);
    });

    it('refuses a regular admin every member write, including notes', async () => {
      const admin = await login(agent, 'staff@gymmy.test');
      const patch = await authed(agent, 'patch', `/api/v1/admin/members/${memberId}`, admin).send({
        name: 'Renamed By Admin',
      });
      expect(patch.status).toBe(403);

      const note = await authed(
        agent,
        'post',
        `/api/v1/admin/members/${memberId}/notes`,
        admin,
      ).send({ body: 'Should not be stored.' });
      expect(note.status).toBe(403);

      const stored = await UserModel.findById(memberId).lean();
      expect(stored?.name).toBe('Mia Member');
    });

    it('does not expose administrator records through the member surface', async () => {
      const staff = await UserModel.findOne({ email: 'staff@gymmy.test' }).lean();
      const res = await authed(
        agent,
        'get',
        `/api/v1/admin/members/${staff?._id.toString() ?? ''}`,
        superAdmin,
      );
      // 404, not 200: an administrator is not a member record.
      expect(res.status).toBe(404);
      expect((res.body as { error: { code: string } }).error.code).toBe('MEMBER_NOT_FOUND');

      const list = await authed(agent, 'get', '/api/v1/admin/members', superAdmin);
      const emails = (
        list.body as { data: { members: Array<{ email: string }> } }
      ).data.members.map((m) => m.email);
      expect(emails).toEqual(['member@gymmy.test']);
    });
  });

  // ------------------------------------------------------------- analytics

  describe('Analytics are database-backed', () => {
    it('counts real records and changes when the data changes', async () => {
      const before = await authed(
        agent,
        'get',
        '/api/v1/admin/members/analytics/overview',
        superAdmin,
      );
      expect(before.status).toBe(200);
      const a0 = (before.body as { data: { analytics: unknown } }).data.analytics as {
        members: { total: number; active: number; suspended: number };
        subscriptions: { activePaid: number; trialsEverStarted: number };
        payments: { capturedCount: number; capturedAmountPaise: number };
        workouts: { manualLogged: number; programSessionsCompleted: number };
        enquiries: { tracked: boolean; total: number | null };
      };
      expect(a0.members.total).toBe(1);
      expect(a0.payments.capturedCount).toBe(0);
      // Phase 5.8 shipped the enquiry collection, so this is now a real read.
      // A zero here means "none recorded", not "not tracked".
      expect(a0.enquiries.tracked).toBe(true);
      expect(a0.enquiries.total).toBe(0);

      const plan = await seedPlan();
      await seedUser({ email: 'second@gymmy.test', name: 'Second Member' });
      await SubscriptionModel.create({
        userId: new Types.ObjectId(memberId),
        planId: plan._id,
        planCodeSnapshot: plan.code,
        planNameSnapshot: plan.name,
        amountPaiseSnapshot: plan.amountPaise,
        currencySnapshot: 'INR',
        intervalMonthsSnapshot: plan.intervalMonths,
        kind: 'paid_order',
        status: 'active',
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      });
      await TrialConsumptionModel.create({
        userId: new Types.ObjectId(memberId),
        source: 'internal_cardless',
        startedAt: new Date(),
        endsAt: new Date(Date.now() + 7 * 86_400_000),
      });
      await PaymentModel.create({
        userId: new Types.ObjectId(memberId),
        planId: plan._id,
        planCodeSnapshot: plan.code,
        amountPaise: plan.amountPaise,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        providerOrderId: `order_${new Types.ObjectId().toString()}`,
        providerPaymentId: `pay_${new Types.ObjectId().toString()}`,
        idempotencyKey: `idem-${new Types.ObjectId().toString()}`,
      });
      await WorkoutLogModel.create({
        userId: new Types.ObjectId(memberId),
        source: 'manual',
        title: 'Manual session',
        category: 'Strength',
        performedAt: new Date(),
        durationMinutes: 40,
        exercises: [{ name: 'Row', sets: [{ reps: 10, weightKg: 40 }] }],
      });

      const after = await authed(
        agent,
        'get',
        '/api/v1/admin/members/analytics/overview',
        superAdmin,
      );
      const a1 = (after.body as { data: { analytics: unknown } }).data.analytics as {
        members: { total: number };
        subscriptions: { activePaid: number; trialsEverStarted: number };
        payments: { capturedCount: number; capturedAmountPaise: number };
        workouts: { manualLogged: number; programSessionsCompleted: number };
      };
      expect(a1.members.total).toBe(2);
      expect(a1.subscriptions.activePaid).toBe(1);
      expect(a1.subscriptions.trialsEverStarted).toBe(1);
      expect(a1.payments.capturedCount).toBe(1);
      expect(a1.payments.capturedAmountPaise).toBe(39_900);
      expect(a1.workouts.manualLogged).toBe(1);
      expect(a1.workouts.programSessionsCompleted).toBe(0);
    });
  });

  // --------------------------------------------------------- directory & detail

  describe('Directory and member detail', () => {
    it('pages and filters server-side and never returns credential material', async () => {
      for (let i = 0; i < 3; i += 1) {
        await seedUser({ email: `bulk${i}@gymmy.test`, name: `Bulk Member ${i}` });
      }
      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/members?page=1&limit=2&sortBy=createdAt&sortOrder=asc',
        superAdmin,
      );
      expect(res.status).toBe(200);
      const body = res.body as {
        data: { members: unknown[]; pagination: { totalItems: number; totalPages: number } };
      };
      expect(body.data.members).toHaveLength(2);
      expect(body.data.pagination.totalItems).toBe(4);
      expect(body.data.pagination.totalPages).toBe(2);
      expect(JSON.stringify(body)).not.toMatch(/passwordHash|argon2|tokenHash|verificationToken/i);
    });

    it('rejects an unknown query parameter instead of silently ignoring it', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/members?role=super_admin', superAdmin);
      expect(res.status).toBe(400);
    });

    it('returns a tabbed profile that separates entitlement from consumption', async () => {
      const res = await authed(agent, 'get', `/api/v1/admin/members/${memberId}`, superAdmin);
      expect(res.status).toBe(200);
      const member = (res.body as { data: { member: unknown } }).data.member as {
        verification: { registrationSourceTracked: boolean; registrationSource: null };
        nutrition: { accessEventsTracked: boolean; canAccessProtected: boolean };
        membership: { current: unknown; trialUsed: boolean };
        workouts: { manualCount: number; programSessionCount: number };
        security: { lastLoginTracked: boolean; tokenVersion: number };
      };
      // Untracked facts are labelled, not guessed.
      expect(member.verification.registrationSourceTracked).toBe(false);
      expect(member.verification.registrationSource).toBeNull();
      expect(member.nutrition.accessEventsTracked).toBe(false);
      // Manual and programme figures stay in separate fields.
      expect(member.workouts).toMatchObject({ manualCount: 0, programSessionCount: 0 });
      expect(member.membership.current).toBeNull();
      expect(member.membership.trialUsed).toBe(false);
      expect(JSON.stringify(res.body)).not.toMatch(
        /passwordHash|argon2|refreshTokenHash|verificationTokenHash/i,
      );
    });

    it('returns 400 for a malformed member id and 404 for an unknown one', async () => {
      const bad = await authed(agent, 'get', '/api/v1/admin/members/not-an-id', superAdmin);
      expect(bad.status).toBe(400);
      const missing = await authed(
        agent,
        'get',
        `/api/v1/admin/members/${new Types.ObjectId().toString()}`,
        superAdmin,
      );
      expect(missing.status).toBe(404);
    });
  });

  // ------------------------------------------------------- write restrictions

  describe('Administrative writes cannot fabricate authoritative state', () => {
    it('refuses privileged fields on a member update', async () => {
      for (const payload of [
        { role: 'super_admin' },
        { accountStatus: 'active' },
        { emailVerified: true },
        { email: 'hijack@gymmy.test' },
        { passwordHash: 'x'.repeat(40) },
        { tokenVersion: 99 },
      ]) {
        const res = await authed(
          agent,
          'patch',
          `/api/v1/admin/members/${memberId}`,
          superAdmin,
        ).send(payload);
        expect([Object.keys(payload)[0], res.status]).toEqual([Object.keys(payload)[0], 400]);
      }
      const stored = await UserModel.findById(memberId).lean();
      expect(stored?.role).toBe('member');
      expect(stored?.email).toBe('member@gymmy.test');
    });

    it('applies an allowed profile edit and writes an audit record', async () => {
      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${memberId}`,
        superAdmin,
      ).send({ name: 'Mia Renamed', weeklyGoalSessions: 4 });
      expect(res.status).toBe(200);
      const stored = await UserModel.findById(memberId).lean();
      expect(stored?.name).toBe('Mia Renamed');

      const audit = await authed(
        agent,
        'get',
        `/api/v1/admin/members/${memberId}/audit-logs`,
        superAdmin,
      );
      const actions = (
        audit.body as { data: { auditLogs: Array<{ action: string }> } }
      ).data.auditLogs.map((l) => l.action);
      expect(actions).toContain('ADMIN_MEMBER_PROFILE_UPDATED');
    });

    it('offers no administrative route that marks a payment captured', async () => {
      const plan = await seedPlan();
      const payment = await PaymentModel.create({
        userId: new Types.ObjectId(memberId),
        planId: plan._id,
        planCodeSnapshot: plan.code,
        amountPaise: plan.amountPaise,
        currency: 'INR',
        status: 'created',
        provider: 'razorpay',
        providerOrderId: `order_${new Types.ObjectId().toString()}`,
        idempotencyKey: `idem-${new Types.ObjectId().toString()}`,
      });

      for (const [method, url] of [
        ['patch', `/api/v1/admin/members/${memberId}/payments`],
        ['patch', `/api/v1/admin/members/${memberId}/subscriptions`],
      ] as const) {
        const res = await authed(agent, method, url, superAdmin).send({ status: 'captured' });
        // No such route exists at all — these surfaces are read-only.
        expect(res.status).toBe(404);
      }

      const stillCreated = await PaymentModel.findById(payment._id).lean();
      expect(stillCreated?.status).toBe('created');
    });
  });

  // ------------------------------------------------------------------ notes

  describe('Administrative notes', () => {
    it('stores a note, archives it instead of deleting, and hides it from members', async () => {
      const created = await authed(
        agent,
        'post',
        `/api/v1/admin/members/${memberId}/notes`,
        superAdmin,
      ).send({ body: 'Requested a billing callback.', category: 'billing' });
      expect(created.status).toBe(201);
      const noteId = (created.body as { data: { note: { id: string } } }).data.note.id;

      const archived = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${memberId}/notes/${noteId}`,
        superAdmin,
      ).send({ status: 'archived' });
      expect(archived.status).toBe(200);
      expect(
        (archived.body as { data: { note: { status: string; archivedAt: string | null } } }).data
          .note,
      ).toMatchObject({ status: 'archived' });

      const list = await authed(
        agent,
        'get',
        `/api/v1/admin/members/${memberId}/notes`,
        superAdmin,
      );
      expect(
        (list.body as { data: { notes: Array<{ id: string }> } }).data.notes.map((n) => n.id),
      ).toContain(noteId);

      // The member's own surfaces never carry administrative notes.
      const member = await login(agent, 'member@gymmy.test');
      const dash = await authed(agent, 'get', '/api/v1/member/overview', member);
      expect(dash.status).toBe(200);
      expect(JSON.stringify(dash.body)).not.toContain('billing callback');

      const asMember = await authed(
        agent,
        'get',
        `/api/v1/admin/members/${memberId}/notes`,
        member,
      );
      expect(asMember.status).toBe(403);
    });

    it('does not copy the note body into the audit trail', async () => {
      await authed(agent, 'post', `/api/v1/admin/members/${memberId}/notes`, superAdmin).send({
        body: 'Sensitive internal remark about the member.',
      });
      const audit = await authed(
        agent,
        'get',
        `/api/v1/admin/members/${memberId}/audit-logs`,
        superAdmin,
      );
      expect(JSON.stringify(audit.body)).not.toContain('Sensitive internal remark');
    });
  });

  // -------------------------------------------------------------------- CMS

  describe('Admin CMS', () => {
    it('creates programmes as drafts invisible to the public catalogue until published', async () => {
      const created = await authed(agent, 'post', '/api/v1/admin/programs', superAdmin).send({
        slug: 'cms-draft-programme',
        title: 'CMS Draft Programme',
        summary: 'Created through the CMS during the Phase 5.7 security tests.',
        category: 'Strength',
        tags: ['strength'],
        level: 'Beginner',
        environment: 'Gym',
        durationWeeks: 4,
        sessionsPerWeek: 3,
        sessionLengthMinutes: 45,
        equipment: ['Barbell'],
        whoItIsFor: ['Testers'],
        highlights: ['Structured progression'],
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
            exercises: [
              { name: 'Squat', sets: '3', reps: '8', restSeconds: 90, coachingCue: 'Brace' },
            ],
          },
        ],
        accessTier: 'free',
        sortOrder: 10,
        status: 'published',
      });
      // `status` is not an accepted input: publishing is a separate decision.
      expect(created.status).toBe(400);
    });

    it('publishes through the status endpoint and the public catalogue reflects it at once', async () => {
      const draft = await seedProgram({
        status: 'draft',
        publishedAt: null,
        slug: 'cms-publish-me',
      });

      const beforePublic = await agent.get('/api/v1/programs/cms-publish-me');
      expect(beforePublic.status).toBe(404);

      const published = await authed(
        agent,
        'patch',
        `/api/v1/admin/programs/${draft._id.toString()}/status`,
        superAdmin,
      ).send({ status: 'published' });
      expect(published.status).toBe(200);

      const afterPublic = await agent.get('/api/v1/programs/cms-publish-me');
      expect(afterPublic.status).toBe(200);
    });

    it('reuses the existing catalogue collection rather than creating a parallel one', async () => {
      const program = await seedProgram({ slug: 'cms-reuse-check' });
      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/programs/${program._id.toString()}`,
        superAdmin,
      ).send({ title: 'Renamed Through CMS' });
      expect(res.status).toBe(200);

      const stored = await ProgramModel.findById(program._id).lean();
      expect(stored?.title).toBe('Renamed Through CMS');
      expect(await ProgramModel.countDocuments({})).toBe(1);
    });

    it('rejects a duplicate slug with 409 rather than a 500', async () => {
      await seedProgram({ slug: 'taken-slug' });
      const res = await authed(agent, 'post', '/api/v1/admin/programs', superAdmin).send({
        slug: 'taken-slug',
        title: 'Duplicate Slug Programme',
        summary: 'A second programme deliberately reusing an existing slug.',
        category: 'Strength',
        tags: ['strength'],
        level: 'Beginner',
        environment: 'Gym',
        durationWeeks: 4,
        sessionsPerWeek: 3,
        sessionLengthMinutes: 45,
        equipment: ['Barbell'],
        whoItIsFor: ['Testers'],
        highlights: ['Structured progression'],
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
            exercises: [
              { name: 'Squat', sets: '3', reps: '8', restSeconds: 90, coachingCue: 'Brace' },
            ],
          },
        ],
        accessTier: 'free',
        sortOrder: 11,
      });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('PROGRAM_SLUG_TAKEN');
    });

    it('lets a regular admin read the CMS but never write to it', async () => {
      const program = await seedProgram({ slug: 'cms-rbac-check' });
      const admin = await login(agent, 'staff@gymmy.test');

      const read = await authed(agent, 'get', '/api/v1/admin/programs', admin);
      expect(read.status).toBe(200);

      const write = await authed(
        agent,
        'patch',
        `/api/v1/admin/programs/${program._id.toString()}`,
        admin,
      ).send({ title: 'Admin Should Not Rename' });
      expect(write.status).toBe(403);

      const archive = await authed(
        agent,
        'patch',
        `/api/v1/admin/programs/${program._id.toString()}/status`,
        admin,
      ).send({ status: 'archived' });
      expect(archive.status).toBe(403);

      const stored = await ProgramModel.findById(program._id).lean();
      expect(stored?.title).toBe('Baseline Strength');
      expect(stored?.status).toBe('published');
    });

    it('sets no-store caching on every administrative response', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/members', superAdmin);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers.vary).toContain('Cookie');
    });
  });
});
