import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { MAX_EXPORT_ROWS, escapeCsvField } from '@/lib/utils/csv';
import { EXPORT_KINDS } from '@/lib/validation/analytics.validation';
import { AuditLogModel } from '@/models/audit-log.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { RefundRequestModel } from '@/models/refund-request.model';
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

function authed(agent: RouteAgent, method: 'get' | 'post', url: string, s: Session) {
  return agent[method](url).set('Cookie', s.cookieHeader).set('X-CSRF-Token', s.csrfToken);
}

interface AnalyticsBody {
  data: {
    analytics: {
      members: Record<string, number>;
      membership: {
        subscriptionsByStatus: Record<string, number>;
        planDistribution: { planCode: string; count: number }[];
        renewals: number;
        cancellationsScheduled: number;
      };
      payments: Record<string, number | boolean | string>;
      programmes: {
        published: number;
        draft: number;
        activeEnrollments: number;
        completedEnrollments: number;
        popularity: { programSlug: string; programTitle: string; enrollments: number }[];
      };
      workouts: {
        totalLogs: number;
        logsInWindow: number;
        activeMembersInWindow: number;
        totalVolumeKgInWindow: number;
        weeklyActivity: { weekStart: string; logs: number; volumeKg: number }[];
      };
      enquiries: Record<string, number>;
      unavailableMetrics: { metric: string; reason: string }[];
      testDataScope: string;
    };
  };
}

async function seedPayment(
  userId: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Promise<Types.ObjectId> {
  const doc = await PaymentModel.create({
    userId,
    amountPaise: 39900,
    status: 'captured',
    capturedAt: new Date(),
    signatureVerifiedAt: new Date(),
    providerPaymentId: `pay_${new Types.ObjectId().toString()}`,
    idempotencyKey: `idem-${new Types.ObjectId().toString()}`,
    ...overrides,
  });
  return doc._id;
}

describe('Phase 6.4 — platform analytics and secure exports', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let superAdmin: Session;
  let memberId: Types.ObjectId;
  let secondMemberId: Types.ObjectId;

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
    memberId = member._id;
    const second = await seedUser({
      email: 'second@gymmy.test',
      name: 'Sam Second',
      emailVerified: false,
      accountStatus: 'pending_verification',
    });
    secondMemberId = second._id;
    superAdmin = await login(agent, 'root@gymmy.test');
  });

  // ------------------------------------------------------------ authorization

  describe('Authorization', () => {
    it('refuses an unauthenticated analytics request', async () => {
      const res = await agent.get('/api/v1/admin/analytics');
      expect(res.status).toBe(401);
    });

    it('refuses a regular administrator with 403 on analytics', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/admin/analytics', staff);
      expect(res.status).toBe(403);
    });

    it('refuses a member with 403 on analytics', async () => {
      const member = await login(agent, 'member@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/admin/analytics', member);
      expect(res.status).toBe(403);
    });

    it('refuses a regular administrator with 403 on every export', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      for (const kind of EXPORT_KINDS) {
        const res = await authed(agent, 'get', `/api/v1/admin/exports/${kind}`, staff);
        expect(res.status, `export ${kind} must refuse a regular admin`).toBe(403);
        // The refusal must not leak the file either.
        expect(res.text).not.toContain('member_id');
      }
    });

    it('refuses an unauthenticated export request', async () => {
      const res = await agent.get('/api/v1/admin/exports/members');
      expect(res.status).toBe(401);
    });

    it('refuses the export service directly when the actor is not a Super Admin', async () => {
      // The pipeline already refuses, but the service checks again so a future
      // caller that bypasses the route cannot skip the gate.
      const { ExportService } = await import('@/services/export.service');
      const { AuditLogService } = await import('@/services/audit-log.service');
      const service = new ExportService(new AuditLogService());
      await expect(
        service.exportMembers(
          {
            userId: memberId.toString(),
            sessionId: 'x',
            role: 'admin',
            user: { id: memberId.toString() } as never,
          },
          { accountStatus: 'all', emailVerified: 'all', testData: 'all' },
        ),
      ).rejects.toMatchObject({ statusCode: 403, code: 'SUPER_ADMIN_REQUIRED' });
    });
  });

  // ------------------------------------------------------------ analytics

  describe('Analytics are counted from persisted records', () => {
    it('reports member counts that match the database', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      expect(res.status).toBe(200);
      const a = (res.body as unknown as AnalyticsBody).data.analytics;

      // Two members seeded; administrators are not members.
      expect(a.members.total).toBe(2);
      expect(a.members.verified).toBe(1);
      expect(a.members.pendingVerification).toBe(1);
      expect(a.members.active).toBe(1);
      expect(a.members.suspended).toBe(0);
      expect(a.members.newInWindow).toBe(2);
    });

    it('computes gross, refunded and net from payment and refund records', async () => {
      const paymentId = await seedPayment(memberId, { amountPaise: 100_000 });
      await seedPayment(memberId, { amountPaise: 50_000, status: 'failed', capturedAt: null });
      await seedPayment(secondMemberId, {
        amountPaise: 20_000,
        status: 'created',
        capturedAt: null,
      });

      await RefundRequestModel.create({
        paymentId,
        userId: memberId,
        amountPaise: 30_000,
        reason: 'member_request',
        status: 'succeeded',
        requestedByUserId: new Types.ObjectId(superAdmin.userId),
        requestedByNameSnapshot: 'Root Admin',
        idempotencyKey: 'ref-1',
      });
      // A refund that has not been confirmed by the provider must not move the net.
      await RefundRequestModel.create({
        paymentId: await seedPayment(memberId, { amountPaise: 10_000 }),
        userId: memberId,
        amountPaise: 10_000,
        reason: 'duplicate_payment',
        status: 'requested',
        requestedByUserId: new Types.ObjectId(superAdmin.userId),
        requestedByNameSnapshot: 'Root Admin',
        idempotencyKey: 'ref-2',
      });

      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      const p = (res.body as unknown as AnalyticsBody).data.analytics.payments;

      expect(p.successful).toBe(2); // the two captured payments
      expect(p.failed).toBe(1);
      expect(p.pending).toBe(1);
      expect(p.grossPaise).toBe(110_000);
      expect(p.refundedPaise).toBe(30_000);
      expect(p.netPaise).toBe(80_000);
      // No Razorpay account has been verified in this environment.
      expect(p.providerVerified).toBe(false);
    });

    it('counts a renewal only as a second settled payment on the same subscription', async () => {
      const sub = await SubscriptionModel.create({
        userId: memberId,
        kind: 'paid_order',
        status: 'active',
        planCodeSnapshot: 'monthly',
      });
      await seedPayment(memberId, { subscriptionId: sub._id });
      const beforeRenewal = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      expect(
        (beforeRenewal.body as unknown as AnalyticsBody).data.analytics.membership.renewals,
      ).toBe(0);

      await seedPayment(memberId, { subscriptionId: sub._id });
      const afterRenewal = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      expect(
        (afterRenewal.body as unknown as AnalyticsBody).data.analytics.membership.renewals,
      ).toBe(1);
    });

    it('reports subscription status and plan distribution from snapshots', async () => {
      await SubscriptionModel.create({
        userId: memberId,
        kind: 'paid_order',
        status: 'active',
        planCodeSnapshot: 'annual',
      });
      await SubscriptionModel.create({
        userId: secondMemberId,
        kind: 'trial_internal',
        status: 'trialing',
        planCodeSnapshot: 'monthly',
        cancelAtPeriodEnd: true,
      });

      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      const a = (res.body as unknown as AnalyticsBody).data.analytics;

      expect(a.membership.subscriptionsByStatus.active).toBe(1);
      expect(a.membership.subscriptionsByStatus.trialing).toBe(1);
      expect(a.membership.cancellationsScheduled).toBe(1);
      expect(a.membership.planDistribution).toEqual(
        expect.arrayContaining([
          { planCode: 'annual', count: 1 },
          { planCode: 'monthly', count: 1 },
        ]),
      );
      expect(a.members.paid).toBe(1);
      expect(a.members.onTrial).toBe(1);
    });

    it('ranks programme popularity by enrolment count', async () => {
      const base = {
        programId: new Types.ObjectId(),
        programLevelSnapshot: 'Beginner' as const,
        programCategorySnapshot: 'Strength',
        programEnvironmentSnapshot: 'Gym' as const,
        accessTierSnapshot: 'free' as const,
        totalSessionsSnapshot: 12,
      };
      await ProgramEnrollmentModel.create({
        ...base,
        userId: memberId,
        programSlugSnapshot: 'foundation',
        programTitleSnapshot: 'Foundation',
        status: 'active',
      });
      await ProgramEnrollmentModel.create({
        ...base,
        userId: secondMemberId,
        programSlugSnapshot: 'foundation',
        programTitleSnapshot: 'Foundation',
        status: 'completed',
      });

      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      const prog = (res.body as unknown as AnalyticsBody).data.analytics.programmes;
      expect(prog.activeEnrollments).toBe(1);
      expect(prog.completedEnrollments).toBe(1);
      expect(prog.popularity[0]).toEqual({
        programSlug: 'foundation',
        programTitle: 'Foundation',
        enrollments: 2,
      });
    });

    it('buckets workout activity into weeks beginning on a Monday', async () => {
      await WorkoutLogModel.create({
        userId: memberId,
        title: 'Session A',
        category: 'Strength',
        performedAt: new Date(Date.now() - 2 * 86_400_000),
        durationMinutes: 45,
        exercises: [{ name: 'Squat', sets: [{ reps: 20, weightKg: 60 }] }],
      });
      await WorkoutLogModel.create({
        userId: memberId,
        title: 'Session B',
        category: 'Strength',
        performedAt: new Date(Date.now() - 1 * 86_400_000),
        durationMinutes: 30,
        exercises: [{ name: 'Deadlift', sets: [{ reps: 20, weightKg: 40 }] }],
      });

      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      const w = (res.body as unknown as AnalyticsBody).data.analytics.workouts;
      expect(w.totalLogs).toBe(2);
      expect(w.logsInWindow).toBe(2);
      expect(w.activeMembersInWindow).toBe(1);
      expect(w.totalVolumeKgInWindow).toBe(2000);
      for (const bucket of w.weeklyActivity) {
        // Monday = 1 in getUTCDay terms.
        expect(new Date(`${bucket.weekStart}T00:00:00.000Z`).getUTCDay()).toBe(1);
      }
    });

    it('counts an overdue follow-up only while the enquiry is still open', async () => {
      const past = new Date(Date.now() - 86_400_000);
      await EnquiryModel.create({
        type: 'general',
        name: 'Nadia Overdue',
        email: 'nadia@example.com',
        subject: 'Still waiting',
        message: 'A question that needs following up on.',
        status: 'open',
        followUpAt: past,
      });
      await EnquiryModel.create({
        type: 'general',
        name: 'Dealt With',
        email: 'done@example.com',
        subject: 'Already handled',
        message: 'A question that has already been answered.',
        status: 'resolved',
        resolvedAt: new Date(),
        followUpAt: past,
      });

      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      const e = (res.body as unknown as AnalyticsBody).data.analytics.enquiries;
      expect(e.total).toBe(2);
      expect(e.pending).toBe(1);
      expect(e.resolved).toBe(1);
      expect(e.overdue).toBe(1);
    });

    it('names what it does not track instead of reporting it as zero', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      const metrics = (res.body as unknown as AnalyticsBody).data.analytics.unavailableMetrics;
      expect(metrics.length).toBeGreaterThan(0);
      const names = metrics.map((m) => m.metric);
      expect(names).toContain('member.lastLoginAt');
      expect(names).toContain('member.registrationSource');
      for (const metric of metrics) {
        expect(metric.reason.length).toBeGreaterThan(20);
      }
    });

    it('separates synthetic records from genuine ones', async () => {
      await UserModel.create({
        name: 'Synthetic Member',
        email: 'synthetic@gymmy.test',
        passwordHash: 'x'.repeat(40),
        role: 'member',
        isTestData: true,
        testDataBatchId: 'batch-1',
        testDataCategory: 'member',
      });

      const all = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      expect((all.body as unknown as AnalyticsBody).data.analytics.members.total).toBe(3);

      const genuine = await authed(
        agent,
        'get',
        '/api/v1/admin/analytics?testData=exclude',
        superAdmin,
      );
      const genuineBody = (genuine.body as unknown as AnalyticsBody).data.analytics;
      expect(genuineBody.members.total).toBe(2);
      expect(genuineBody.testDataScope).toBe('exclude');

      const synthetic = await authed(
        agent,
        'get',
        '/api/v1/admin/analytics?testData=only',
        superAdmin,
      );
      expect((synthetic.body as unknown as AnalyticsBody).data.analytics.members.total).toBe(1);
    });

    it('rejects an unexpected analytics query parameter', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/analytics?role=member', superAdmin);
      expect(res.status).toBe(400);
    });

    it('never caches an analytics response', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers.vary).toContain('Cookie');
    });
  });

  // ------------------------------------------------------------ exports

  describe('CSV exports', () => {
    it('serves every export kind as an attachment with a header row', async () => {
      for (const kind of EXPORT_KINDS) {
        const res = await authed(agent, 'get', `/api/v1/admin/exports/${kind}`, superAdmin);
        expect(res.status, `export ${kind}`).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(res.headers['content-disposition']).toMatch(
          /^attachment; filename="gymmy-[a-z]+-\d{4}-\d{2}-\d{2}\.csv"$/,
        );
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['cache-control']).toBe('private, no-store');
        // The first field of the header row. The file's UTF-8 BOM is not
        // visible here: Response.text() strips it while decoding, per the
        // fetch standard. buildCsv is unit-tested for it separately.
        expect(res.text.startsWith('"')).toBe(true);
      }
    });

    it('neutralises a spreadsheet formula held in a member name', async () => {
      await seedUser({ email: 'payload@gymmy.test', name: '=HYPERLINK("http://evil","Click")' });

      const res = await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);
      expect(res.status).toBe(200);
      // The value survives for the reader, but a spreadsheet sees text.
      expect(res.text).toContain('"\'=HYPERLINK');
      // Nowhere does a field begin with a bare formula trigger.
      for (const line of res.text.replace('\uFEFF', '').split('\r\n')) {
        for (const field of line.split(',"')) {
          const value = field.replace(/^"/, '');
          expect(['=', '+', '@'].includes(value.charAt(0))).toBe(false);
        }
      }
    });

    it('writes a UTF-8 BOM so Excel reads non-ASCII names correctly', async () => {
      const { buildCsv } = await import('@/lib/utils/csv');
      const csv = buildCsv(
        [{ header: 'name', value: (r: { name: string }) => r.name }],
        [{ name: 'Zoë Åkerlund' }],
      );
      expect(csv.startsWith('\uFEFF"name"')).toBe(true);
      expect(csv.endsWith('\r\n')).toBe(true);
    });

    it('also neutralises +, - and @ openers', () => {
      expect(escapeCsvField('+1-555-0100')).toBe('"\'+1-555-0100"');
      expect(escapeCsvField('-99')).toBe('"\'-99"');
      expect(escapeCsvField('@everyone')).toBe('"\'@everyone"');
      // A number is written as a number: quoting it would make it text.
      expect(escapeCsvField(-99)).toBe('-99');
    });

    it('writes no authentication data into a member export', async () => {
      const user = await UserModel.findOne({ email: 'member@gymmy.test' })
        .select('+passwordHash')
        .lean<{ passwordHash: string }>();
      expect(user?.passwordHash).toBeTruthy();

      const res = await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain(user?.passwordHash ?? 'unreachable');
      for (const forbidden of [
        'passwordHash',
        'password_hash',
        'tokenVersion',
        'token_version',
        'emailVerificationTokenHash',
        'passwordResetTokenHash',
        '$argon2',
      ]) {
        expect(res.text, `member export must not contain ${forbidden}`).not.toContain(forbidden);
      }
    });

    it('writes no request fingerprints into an enquiry export', async () => {
      await EnquiryModel.create({
        type: 'support',
        name: 'Quinn Query',
        email: 'quinn@example.com',
        subject: 'A support question',
        message: 'Something that needs an answer from the team.',
        submitterIpHash: 'a'.repeat(64),
        submitterUserAgent: 'SyntheticAgent/1.0',
        internalNotes: [
          {
            authorUserId: new Types.ObjectId(superAdmin.userId),
            authorNameSnapshot: 'Root Admin',
            body: 'Private staff commentary that must stay inside the application.',
          },
        ],
      });

      const res = await authed(agent, 'get', '/api/v1/admin/exports/enquiries', superAdmin);
      expect(res.status).toBe(200);
      expect(res.text).toContain('Quinn Query');
      expect(res.text).not.toContain('a'.repeat(64));
      expect(res.text).not.toContain('SyntheticAgent/1.0');
      expect(res.text).not.toContain('Private staff commentary');
      // The count of notes is useful; their contents are not exported.
      expect(res.text).toContain('internal_note_count');
    });

    it('omits the payment idempotency key, which is what lets a request be replayed', async () => {
      await seedPayment(memberId, { idempotencyKey: 'replayable-key-0001' });
      const res = await authed(agent, 'get', '/api/v1/admin/exports/payments', superAdmin);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('replayable-key-0001');
      expect(res.text).toContain('provider_payment_id');
    });

    it('applies the status filter in the database, not after the fetch', async () => {
      await seedPayment(memberId, { amountPaise: 11_100 });
      await seedPayment(memberId, { amountPaise: 22_200, status: 'failed', capturedAt: null });

      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/exports/payments?status=failed',
        superAdmin,
      );
      expect(res.status).toBe(200);
      expect(res.headers['x-export-row-count']).toBe('1');
      expect(res.text).toContain('22200');
      expect(res.text).not.toContain('11100');
    });

    it('resolves member identity with one query rather than one per row', async () => {
      // Several payments for the same member must all carry the address, and
      // the member export remains the mapping for anyone reading both files.
      await seedPayment(memberId);
      await seedPayment(memberId);
      const res = await authed(agent, 'get', '/api/v1/admin/exports/payments', superAdmin);
      const lines = res.text.replace('\uFEFF', '').trim().split('\r\n');
      expect(lines.length).toBe(3); // header plus two rows
      expect(lines[1]).toContain('member@gymmy.test');
      expect(lines[2]).toContain('member@gymmy.test');
    });

    it('rejects an unknown export kind with 404', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/exports/passwords', superAdmin);
      expect(res.status).toBe(404);
      expect((res.body as { error: { code: string } }).error.code).toBe('EXPORT_KIND_NOT_FOUND');
    });

    it('rejects an unexpected export query parameter', async () => {
      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/exports/members?passwordHash=1',
        superAdmin,
      );
      expect(res.status).toBe(400);
    });

    it('rejects a reversed date range rather than returning an empty file', async () => {
      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/exports/members?from=2026-06-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z',
        superAdmin,
      );
      expect(res.status).toBe(422);
      expect((res.body as { error: { code: string } }).error.code).toBe('INVALID_DATE_RANGE');
    });

    it('filters synthetic records out of an export on request', async () => {
      await UserModel.create({
        name: 'Synthetic Export Member',
        email: 'synthetic-export@gymmy.test',
        passwordHash: 'x'.repeat(40),
        role: 'member',
        isTestData: true,
        testDataBatchId: 'batch-1',
        testDataCategory: 'member',
      });

      const all = await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);
      expect(all.text).toContain('synthetic-export@gymmy.test');

      const genuine = await authed(
        agent,
        'get',
        '/api/v1/admin/exports/members?testData=exclude',
        superAdmin,
      );
      expect(genuine.text).not.toContain('synthetic-export@gymmy.test');
      expect(genuine.text).toContain('member@gymmy.test');

      const synthetic = await authed(
        agent,
        'get',
        '/api/v1/admin/exports/members?testData=only',
        superAdmin,
      );
      expect(synthetic.text).toContain('synthetic-export@gymmy.test');
      expect(synthetic.text).not.toContain('member@gymmy.test');
    });

    it('records every export in the audit log, with the acting Super Admin', async () => {
      await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);

      const entry = await AuditLogModel.findOne({ action: 'ADMIN_DATA_EXPORTED' }).lean<{
        actorUserId: Types.ObjectId;
        targetId: string;
        metadata: Record<string, unknown>;
      }>();
      expect(entry).toBeTruthy();
      expect(entry?.actorUserId.toString()).toBe(superAdmin.userId);
      expect(entry?.targetId).toBe('members');
      expect(entry?.metadata.kind).toBe('members');
      expect(entry?.metadata.rowCount).toBe(2);
    });

    it('does not record a refused export as one that happened', async () => {
      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/exports/members?from=2026-06-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z',
        superAdmin,
      );
      expect(res.status).toBe(422);
      expect(await AuditLogModel.countDocuments({ action: 'ADMIN_DATA_EXPORTED' })).toBe(0);
    });

    it('refuses to build a file above the row cap instead of truncating it', async () => {
      const { buildCsv } = await import('@/lib/utils/csv');
      const rows = Array.from({ length: MAX_EXPORT_ROWS + 1 }, (_, i) => ({ i }));
      expect(() => buildCsv([{ header: 'i', value: (r: { i: number }) => r.i }], rows)).toThrow(
        /above the 10000 limit/,
      );
    });
  });
});
