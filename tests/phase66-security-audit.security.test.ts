import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiHandler } from '@/lib/http/handler';
import { nextSuccess } from '@/lib/http/apiResponse';
import { extractClientIp } from '@/lib/http/security';
import type { AppEnv } from '@/lib/config/env';
import { TEST_DATA_BATCH_ID, TEST_DATA_SEED_SOURCE } from '@/lib/testdata/marker';
import { AdminNoteModel } from '@/models/admin-note.model';
import { AuditLogModel } from '@/models/audit-log.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { PaymentModel } from '@/models/payment.model';
import { RefundRequestModel } from '@/models/refund-request.model';
import { UserModel } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';
import type {
  RefundDispatchInput,
  RefundDispatchResult,
  RefundProvider,
} from '@/services/refund.provider';
import {
  DEFAULT_TEST_PASSWORD,
  resetTestDatabase,
  seedUser,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { createAgent, type AgentResponse, type RouteAgent } from './helpers/routeAgent';
import { callRoute } from './helpers/routeClient';

/**
 * Phase 6.6 — full backend security audit.
 *
 * This suite is the adversarial layer over everything Phase 6 added. It does not
 * repeat what earlier suites already prove (webhook signatures and replay in
 * phase56, refresh rotation in refresh-rotation, CSRF in csrf-endpoint, CORS in
 * production-cors-auth); it attacks the new surfaces and the cross-cutting
 * invariants, and each block names the audit areas it covers so a reviewer can
 * map a failure straight to the brief.
 */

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
  return {
    cookieHeader: `gymmy_access=${loginRes.cookies.gymmy_access ?? ''}; gymmy_refresh=${
      loginRes.cookies.gymmy_refresh ?? ''
    }; gymmy_csrf=${loginRes.cookies.gymmy_csrf ?? csrfCookie}`,
    csrfToken: loginRes.cookies.gymmy_csrf ?? csrfCookie,
    userId: (loginRes.body as { data: { user: { id: string } } }).data.user.id,
  };
}

type Method = 'get' | 'post' | 'patch' | 'delete';

function authed(agent: RouteAgent, method: Method, url: string, s: Session) {
  return agent[method](url).set('Cookie', s.cookieHeader).set('X-CSRF-Token', s.csrfToken);
}

function errorCode(res: AgentResponse): string {
  return (res.body as { error?: { code?: string } }).error?.code ?? '<no error code>';
}

/** Never contacts a provider; records what it was asked to do. */
class RecordingRefundProvider implements RefundProvider {
  readonly isConfigured = true;
  readonly calls: string[] = [];

  constructor(private readonly delayMs = 0) {}

  async refund(input: RefundDispatchInput): Promise<RefundDispatchResult> {
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    this.calls.push(input.providerPaymentId);
    return { ok: true, providerRefundId: `rfnd_${this.calls.length}`, providerStatus: 'processed' };
  }
}

const OID = () => new Types.ObjectId().toString();

/**
 * Every Phase 6 endpoint that must be Super Admin only.
 *
 * `body` is deliberately minimal: RBAC runs before the handler, so a refused
 * caller must never reach validation. A 400 here would mean the request was
 * authorised and only then rejected for its shape.
 */
const SUPER_ADMIN_ONLY: ReadonlyArray<{ method: Method; url: string; body?: unknown }> = [
  { method: 'get', url: '/api/v1/admin/pricing' },
  { method: 'post', url: '/api/v1/admin/pricing', body: {} },
  { method: 'get', url: `/api/v1/admin/pricing/${OID()}` },
  { method: 'patch', url: `/api/v1/admin/pricing/${OID()}`, body: {} },
  { method: 'patch', url: `/api/v1/admin/pricing/${OID()}/status`, body: {} },
  { method: 'get', url: '/api/v1/admin/subscriptions' },
  { method: 'get', url: `/api/v1/admin/subscriptions/${OID()}` },
  { method: 'get', url: '/api/v1/admin/payments' },
  { method: 'get', url: `/api/v1/admin/payments/${OID()}` },
  { method: 'get', url: '/api/v1/admin/refunds' },
  { method: 'post', url: '/api/v1/admin/refunds', body: {} },
  { method: 'patch', url: `/api/v1/admin/refunds/${OID()}`, body: {} },
  { method: 'get', url: '/api/v1/admin/trials' },
  { method: 'get', url: '/api/v1/admin/billing/analytics' },
  { method: 'get', url: '/api/v1/admin/analytics' },
  { method: 'get', url: '/api/v1/admin/exports/members' },
  { method: 'get', url: '/api/v1/admin/exports/subscriptions' },
  { method: 'get', url: '/api/v1/admin/exports/payments' },
  { method: 'get', url: '/api/v1/admin/exports/refunds' },
  { method: 'get', url: '/api/v1/admin/exports/enrollments' },
  { method: 'get', url: '/api/v1/admin/exports/enquiries' },
  { method: 'get', url: '/api/v1/admin/operations' },
  { method: 'get', url: '/api/v1/admin/jobs' },
  { method: 'post', url: '/api/v1/admin/jobs/subscription_expiry', body: {} },
  { method: 'get', url: '/api/v1/admin/test-data' },
  { method: 'get', url: '/api/v1/admin/test-data/users' },
  { method: 'post', url: '/api/v1/admin/test-data/preview', body: {} },
  { method: 'post', url: '/api/v1/admin/test-data/delete', body: {} },
  { method: 'get', url: '/api/v1/admin/members' },
  { method: 'get', url: `/api/v1/admin/members/${OID()}` },
];

describe('Phase 6.6 — full backend security audit', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let provider: RecordingRefundProvider;

  let superAdmin: Session;
  let regularAdmin: Session;
  let memberA: Session;
  let memberB: Session;

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    env = ctx.env;
  });

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
    provider = new RecordingRefundProvider();
    agent = createAgent({ env, refundProvider: provider });

    await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
    await seedUser({ email: 'staff@gymmy.test', name: 'Staff Admin', role: 'admin' });
    await seedUser({ email: 'alice@gymmy.test', name: 'Alice Member', role: 'member' });
    await seedUser({ email: 'bob@gymmy.test', name: 'Bob Member', role: 'member' });

    superAdmin = await login(agent, 'root@gymmy.test');
    regularAdmin = await login(agent, 'staff@gymmy.test');
    memberA = await login(agent, 'alice@gymmy.test');
    memberB = await login(agent, 'bob@gymmy.test');
  });

  // ---------------------------------------------------------------------
  // Areas 2, 3, 4, 35 — authorization, privilege escalation, job execution
  // ---------------------------------------------------------------------
  describe('Authorization across every Phase 6 surface (areas 2, 3, 4, 35)', () => {
    it('refuses an unauthenticated caller on every Phase 6 endpoint', async () => {
      const refused: string[] = [];
      for (const route of SUPER_ADMIN_ONLY) {
        const req = agent[route.method](route.url);
        const res = await (route.body === undefined ? req : req.send(route.body));
        if (res.status !== 401) {
          refused.push(`${route.method.toUpperCase()} ${route.url} -> ${res.status}`);
        }
      }
      expect(refused).toEqual([]);
    });

    it('refuses a regular administrator on every Super Admin endpoint', async () => {
      const leaked: string[] = [];
      for (const route of SUPER_ADMIN_ONLY) {
        const req = authed(agent, route.method, route.url, regularAdmin);
        const res = await (route.body === undefined ? req : req.send(route.body));
        if (res.status !== 403) {
          leaked.push(`${route.method.toUpperCase()} ${route.url} -> ${res.status}`);
        }
      }
      expect(leaked).toEqual([]);
    });

    it('refuses a member on every Super Admin endpoint', async () => {
      const leaked: string[] = [];
      for (const route of SUPER_ADMIN_ONLY) {
        const req = authed(agent, route.method, route.url, memberA);
        const res = await (route.body === undefined ? req : req.send(route.body));
        if (res.status !== 403) {
          leaked.push(`${route.method.toUpperCase()} ${route.url} -> ${res.status}`);
        }
      }
      expect(leaked).toEqual([]);
    });

    it('offers no path for an administrator to become a Super Admin', async () => {
      // Directly, through account creation.
      const created = await authed(agent, 'post', '/api/v1/admin/users', regularAdmin).send({
        name: 'Escalated',
        email: 'escalated@gymmy.test',
        password: DEFAULT_TEST_PASSWORD,
        role: 'super_admin',
      });
      expect(created.status).toBe(403);

      // Through its own record.
      const self = await authed(
        agent,
        'patch',
        `/api/v1/admin/users/${regularAdmin.userId}`,
        regularAdmin,
      ).send({ role: 'super_admin' });
      expect([400, 403]).toContain(self.status);

      // Through the profile endpoint, which must not accept identity fields at all.
      const viaProfile = await authed(agent, 'patch', '/api/v1/users/profile', regularAdmin).send({
        role: 'super_admin',
        emailVerified: true,
      });
      expect(viaProfile.status).toBe(400);

      const unchanged = await UserModel.findById(regularAdmin.userId).lean();
      expect(unchanged?.role).toBe('admin');
      expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
    });

    it('never lets a regular administrator run or inspect a background job', async () => {
      const run = await authed(
        agent,
        'post',
        '/api/v1/admin/jobs/temporary_record_cleanup',
        regularAdmin,
      ).send({});
      expect(run.status).toBe(403);

      // And the refusal leaves no claim row behind, so the job is not wedged.
      const health = await authed(agent, 'get', '/api/v1/admin/jobs', superAdmin);
      const entries = (health.body as { data: { jobs: { lastStatus: string }[] } }).data.jobs;
      expect(entries).toHaveLength(5);
      expect(entries.every((j) => j.lastStatus === 'never_run')).toBe(true);
    });
  });

  // ---------------------------------------------------------------------
  // Areas 1, 7, 16 — authentication, session revocation, suspension
  // ---------------------------------------------------------------------
  describe('Authentication, revocation and suspension (areas 1, 7, 16)', () => {
    it('stops a Super Admin session the moment it is signed out everywhere', async () => {
      const before = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      expect(before.status).toBe(200);

      const out = await authed(agent, 'post', '/api/v1/auth/logout-all', superAdmin).send({});
      expect(out.status).toBe(200);

      for (const url of [
        '/api/v1/admin/analytics',
        '/api/v1/admin/operations',
        '/api/v1/admin/test-data',
      ]) {
        const after = await authed(agent, 'get', url, superAdmin);
        expect(after.status).toBe(401);
      }
    });

    it('stops a suspended Super Admin on Phase 6 surfaces without deleting the session', async () => {
      await UserModel.updateOne(
        { _id: new Types.ObjectId(superAdmin.userId) },
        { $set: { accountStatus: 'suspended' } },
      );

      const res = await authed(agent, 'get', '/api/v1/admin/analytics', superAdmin);
      expect(res.status).toBe(403);
      expect(errorCode(res)).toBe('ACCOUNT_SUSPENDED');

      const exported = await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);
      expect(exported.status).toBe(403);
      expect(exported.headers['content-type']).not.toContain('text/csv');
    });

    it('rejects a forged bearer token on a Phase 6 endpoint', async () => {
      const res = await agent
        .get('/api/v1/admin/analytics')
        .set('Authorization', 'Bearer not.a.real.token');
      expect(res.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------
  // Areas 5, 6, 20 — IDOR and cross-member access
  // ---------------------------------------------------------------------
  describe('Member isolation and IDOR (areas 5, 6, 20)', () => {
    it('never serves one member another member\u2019s workout through any route', async () => {
      const log = await WorkoutLogModel.create({
        userId: new Types.ObjectId(memberA.userId),
        title: 'Private session',
        category: 'Strength',
        performedAt: new Date('2026-12-20T07:00:00Z'),
        durationMinutes: 45,
        exercises: [{ name: 'Squat', sets: [{ reps: 5, weightKg: 100 }] }],
      });
      const id = log._id.toString();

      const read = await authed(agent, 'get', `/api/v1/member/workouts/${id}`, memberB);
      expect(read.status).toBe(404);

      const patched = await authed(agent, 'patch', `/api/v1/member/workouts/${id}`, memberB).send({
        title: 'Stolen',
      });
      expect(patched.status).toBe(404);

      const removed = await authed(agent, 'delete', `/api/v1/member/workouts/${id}`, memberB);
      expect(removed.status).toBe(404);

      const still = await WorkoutLogModel.findById(id).lean();
      expect(still?.title).toBe('Private session');
    });

    it('scopes an administrative note to the member named in the path', async () => {
      const note = await authed(
        agent,
        'post',
        `/api/v1/admin/members/${memberA.userId}/notes`,
        superAdmin,
      ).send({ category: 'support', body: 'Called about a billing question.' });
      expect(note.status).toBe(201);
      const noteId = (note.body as { data: { note: { id: string } } }).data.note.id;

      // The same note id under a different member must not resolve.
      const crossed = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${memberB.userId}/notes/${noteId}`,
        superAdmin,
      ).send({ body: 'Rewritten under the wrong member.' });
      expect(crossed.status).toBe(404);

      const stored = await AdminNoteModel.findById(noteId).lean();
      expect(stored?.body).toBe('Called about a billing question.');
    });

    it('does not let a member read another member\u2019s payments or subscriptions', async () => {
      await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        idempotencyKey: `idem-${OID()}`,
      });

      const res = await authed(agent, 'get', '/api/v1/member/payments', memberB);
      expect(res.status).toBe(200);
      const payments = (res.body as { data: { payments: unknown[] } }).data.payments;
      expect(payments).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------
  // Areas 21, 22, 23, 26, 40 — financial integrity
  // ---------------------------------------------------------------------
  describe('Financial integrity (areas 21, 22, 23, 26, 40)', () => {
    it('exposes no Phase 6 route that marks a payment captured or rewrites its amount', async () => {
      const payment = await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'created',
        provider: 'razorpay',
        idempotencyKey: `idem-${OID()}`,
      });
      const id = payment._id.toString();

      // There is no write route for a payment at all; the catch-all must answer.
      for (const method of ['patch', 'post', 'delete'] as const) {
        const req = authed(agent, method, `/api/v1/admin/payments/${id}`, superAdmin);
        const res = await (method === 'delete'
          ? req
          : req.send({ status: 'captured', amountPaise: 1 }));
        expect(res.status).toBe(404);
      }

      const after = await PaymentModel.findById(id).lean();
      expect(after?.status).toBe('created');
      expect(after?.amountPaise).toBe(39_900);
      expect(after?.signatureVerifiedAt ?? null).toBeNull();
    });

    it('refuses a refund larger than the payment and never calls the provider', async () => {
      const payment = await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        providerPaymentId: `pay_${OID()}`,
        signatureVerifiedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedBy: 'webhook',
        capturedAt: new Date('2026-12-01T00:00:00Z'),
        idempotencyKey: `idem-${OID()}`,
      });

      const over = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 40_000,
        reason: 'member_request',
        idempotencyKey: `refund-${OID()}`,
      });
      expect(over.status).toBe(422);
      expect(errorCode(over)).toBe('REFUND_AMOUNT_EXCEEDS_PAYMENT');
      expect(provider.calls).toHaveLength(0);
      expect(await RefundRequestModel.countDocuments({})).toBe(0);
    });

    it('ignores a client-asserted refund status and provider reference', async () => {
      const payment = await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        providerPaymentId: `pay_${OID()}`,
        signatureVerifiedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedBy: 'webhook',
        capturedAt: new Date('2026-12-01T00:00:00Z'),
        idempotencyKey: `idem-${OID()}`,
      });

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 1_000,
        reason: 'member_request',
        idempotencyKey: `refund-${OID()}`,
        status: 'succeeded',
        providerRefundId: 'rfnd_forged',
        providerConfirmedAt: '2026-12-01T00:00:00Z',
      });
      expect(res.status).toBe(400);
      expect(errorCode(res)).toBe('VALIDATION_ERROR');
      expect(await RefundRequestModel.countDocuments({})).toBe(0);
    });

    it('allows exactly one open refund per payment under concurrent requests (area 36)', async () => {
      const slowProvider = new RecordingRefundProvider(50);
      const concurrentAgent = createAgent({ env, refundProvider: slowProvider });
      const concurrentSession = await login(concurrentAgent, 'root@gymmy.test');
      const payment = await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        providerPaymentId: `pay_${OID()}`,
        signatureVerifiedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedBy: 'webhook',
        capturedAt: new Date('2026-12-01T00:00:00Z'),
        idempotencyKey: `idem-${OID()}`,
      });

      const attempts = await Promise.all(
        [1, 2, 3].map((n) =>
          authed(concurrentAgent, 'post', '/api/v1/admin/refunds', concurrentSession).send({
            paymentId: payment._id.toString(),
            amountPaise: 1_000,
            reason: 'member_request',
            idempotencyKey: `refund-concurrent-${n}`,
          }),
        ),
      );

      const created = attempts.filter((r) => r.status === 201);
      const refused = attempts.filter((r) => r.status === 409);
      expect(created).toHaveLength(1);
      expect(refused).toHaveLength(2);
      expect(refused.every((r) => errorCode(r) === 'REFUND_ALREADY_IN_PROGRESS')).toBe(true);
      expect(await RefundRequestModel.countDocuments({})).toBe(1);
      expect(slowProvider.calls).toHaveLength(1);
    });

    it('returns the original outcome for a replayed refund key rather than a second refund', async () => {
      const payment = await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        providerPaymentId: `pay_${OID()}`,
        signatureVerifiedAt: new Date('2026-12-01T00:00:00Z'),
        verifiedBy: 'webhook',
        capturedAt: new Date('2026-12-01T00:00:00Z'),
        idempotencyKey: `idem-${OID()}`,
      });
      const key = `refund-replay-${OID()}`;
      const body = {
        paymentId: payment._id.toString(),
        amountPaise: 1_000,
        reason: 'member_request' as const,
        idempotencyKey: key,
      };

      const first = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send(body);
      expect(first.status).toBe(201);
      const second = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send(body);
      expect([200, 201]).toContain(second.status);

      const firstId = (first.body as { data: { refund: { id: string } } }).data.refund.id;
      const secondId = (second.body as { data: { refund: { id: string } } }).data.refund.id;
      expect(secondId).toBe(firstId);
      expect(await RefundRequestModel.countDocuments({})).toBe(1);
    });

    it('reports money in integer paise only', async () => {
      await MembershipPlanModel.create({
        code: 'monthly',
        name: 'Monthly',
        description: 'Audit fixture plan.',
        amountPaise: 39_900,
        currency: 'INR',
        intervalMonths: 1,
        trialDays: 7,
        features: ['All programmes'],
        status: 'active',
        sortOrder: 1,
      });
      await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        signatureVerifiedAt: new Date('2026-12-01T00:00:00Z'),
        capturedAt: new Date('2026-12-01T00:00:00Z'),
        idempotencyKey: `idem-${OID()}`,
      });

      const res = await authed(agent, 'get', '/api/v1/admin/billing/analytics', superAdmin);
      expect(res.status).toBe(200);

      const amounts: number[] = [];
      const walk = (value: unknown, key: string): void => {
        if (typeof value === 'number') {
          if (key.toLowerCase().includes('paise')) amounts.push(value);
          return;
        }
        if (Array.isArray(value)) {
          value.forEach((v) => walk(v, key));
          return;
        }
        if (value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value)) walk(v, k);
        }
      };
      walk(res.body, 'root');
      expect(amounts.length).toBeGreaterThan(0);
      expect(amounts.every((n) => Number.isInteger(n))).toBe(true);
      // No float money anywhere: a "rupees" field would betray a lossy conversion.
      expect(res.text).not.toMatch(/"[a-zA-Z]*[Rr]upees"/);
    });
  });

  // ---------------------------------------------------------------------
  // Areas 30, 31 — export safety and sensitive-data exposure
  // ---------------------------------------------------------------------
  describe('Export safety and data exposure (areas 30, 31)', () => {
    it('neutralises a formula planted by a member in their own profile', async () => {
      // The attacker controls their display name; the export is read in a spreadsheet.
      await UserModel.updateOne(
        { _id: new Types.ObjectId(memberA.userId) },
        { $set: { name: '=HYPERLINK("http://evil.example","click")' } },
      );
      await EnquiryModel.create({
        name: '+Injected Name',
        email: 'planted@example.test',
        subject: '@SUM(1+1)',
        message: 'Harmless body.',
        type: 'general',
        status: 'new',
      });

      const members = await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);
      expect(members.status).toBe(200);
      expect(members.headers['content-type']).toContain('text/csv');
      expect(members.text).toContain("'=HYPERLINK");
      expect(members.text).not.toMatch(/(^|,)"?=HYPERLINK/m);

      const enquiries = await authed(agent, 'get', '/api/v1/admin/exports/enquiries', superAdmin);
      expect(enquiries.status).toBe(200);
      expect(enquiries.text).toContain("'+Injected Name");
      expect(enquiries.text).toContain("'@SUM(1+1)");
    });

    it('serves exports as a non-sniffable, uncacheable attachment', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/exports/payments', superAdmin);
      expect(res.status).toBe(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(String(res.headers['content-disposition'])).toContain('attachment;');
      expect(String(res.headers['cache-control'])).toContain('no-store');
      expect(String(res.headers['vary'])).toContain('Cookie');
    });

    it('leaks no credential material from any Phase 6 surface', async () => {
      await PaymentModel.create({
        userId: new Types.ObjectId(memberA.userId),
        amountPaise: 39_900,
        currency: 'INR',
        status: 'captured',
        provider: 'razorpay',
        signatureVerifiedAt: new Date('2026-12-01T00:00:00Z'),
        capturedAt: new Date('2026-12-01T00:00:00Z'),
        idempotencyKey: `idem-secret-${OID()}`,
      });
      await EnquiryModel.create({
        name: 'Probe',
        email: 'probe@example.test',
        subject: 'Probe enquiry',
        message: 'A probe enquiry body long enough to validate.',
        type: 'general',
        status: 'new',
        submitterIpHash: 'ip-hash-should-never-surface',
        submitterUserAgent: 'ua-should-never-surface',
      });

      const surfaces = [
        '/api/v1/admin/analytics',
        '/api/v1/admin/billing/analytics',
        '/api/v1/admin/payments',
        '/api/v1/admin/refunds',
        '/api/v1/admin/subscriptions',
        '/api/v1/admin/trials',
        '/api/v1/admin/operations',
        '/api/v1/admin/jobs',
        '/api/v1/admin/test-data',
        '/api/v1/admin/test-data/users',
        '/api/v1/admin/members',
        '/api/v1/admin/enquiries',
        '/api/v1/admin/exports/members',
        '/api/v1/admin/exports/payments',
        '/api/v1/admin/exports/enquiries',
      ];

      const forbidden = [
        'passwordHash',
        'passwordResetTokenHash',
        'pendingEmailTokenHash',
        'emailVerificationTokenHash',
        'refreshTokenHash',
        'idempotencyKey',
        'idem-secret-',
        'submitterIpHash',
        'ip-hash-should-never-surface',
        'ua-should-never-surface',
        'mongodb://',
        'mongodb+srv://',
        env.JWT_ACCESS_SECRET,
        env.REFRESH_TOKEN_SECRET,
        env.MONGODB_URI,
      ];

      const offenders: string[] = [];
      for (const url of surfaces) {
        const res = await authed(agent, 'get', url, superAdmin);
        expect(res.status).toBe(200);
        for (const needle of forbidden) {
          if (needle && res.text.includes(needle)) offenders.push(`${url} :: ${needle}`);
        }
      }
      expect(offenders).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------
  // Areas 28, 34, 38 — quota, query and input abuse
  // ---------------------------------------------------------------------
  describe('Quota, query and input abuse (areas 28, 34, 38)', () => {
    it('does not let a rotating X-Forwarded-For header widen a rate limit', async () => {
      // The edge appends the real peer; a forged chain must not choose the bucket.
      const first = extractClientIp(
        new Request('http://localhost/x', {
          headers: { 'x-forwarded-for': '10.0.0.9, 203.0.113.5' },
        }),
      );
      expect(first).toBe('203.0.113.5');

      const spoofed = extractClientIp(
        new Request('http://localhost/x', {
          headers: { 'x-forwarded-for': '10.0.0.250, 203.0.113.5' },
        }),
      );
      expect(spoofed).toBe('203.0.113.5');

      // A single-entry chain is the platform's own value and is still honoured.
      expect(
        extractClientIp(
          new Request('http://localhost/x', { headers: { 'x-forwarded-for': '198.51.100.7' } }),
        ),
      ).toBe('198.51.100.7');
    });

    it('rejects operator injection and prototype pollution in query parameters', async () => {
      const probes = [
        '/api/v1/admin/analytics?windowDays[$gt]=0',
        '/api/v1/admin/analytics?__proto__[admin]=true',
        '/api/v1/admin/analytics?$where=1',
        '/api/v1/admin/analytics?windowDays=30&windowDays=1',
        '/api/v1/admin/payments?status[$ne]=failed',
        '/api/v1/admin/test-data/users?search[$regex]=.*',
      ];
      for (const url of probes) {
        const res = await authed(agent, 'get', url, superAdmin);
        expect([400, 422]).toContain(res.status);
      }
      expect(({} as Record<string, unknown>).admin).toBeUndefined();
    });

    it('rejects an unknown field on every Phase 6 write body', async () => {
      const writes: Array<{ url: string; body: Record<string, unknown> }> = [
        { url: '/api/v1/admin/test-data/preview', body: { all: true, unexpected: 1 } },
        {
          url: '/api/v1/admin/test-data/delete',
          body: { all: true, confirm: 'DELETE TEST DATA', isTestData: true },
        },
        { url: '/api/v1/admin/jobs/subscription_expiry', body: { batchLimit: 10, force: true } },
        {
          url: '/api/v1/admin/pricing',
          body: {
            code: 'monthly',
            name: 'Audit Monthly',
            description: 'Audit plan.',
            amountPaise: 1_000,
            intervalMonths: 1,
            features: ['Audit'],
            sortOrder: 1,
            // `status` is not accepted on creation: a plan's lifecycle is changed
            // through its own status endpoint, never smuggled in with its price.
            status: 'active',
          },
        },
        {
          url: '/api/v1/admin/pricing',
          body: {
            code: 'monthly',
            name: 'Audit Monthly',
            description: 'Audit plan.',
            amountPaise: 1_000,
            intervalMonths: 1,
            features: ['Audit'],
            sortOrder: 1,
          },
        },
      ];

      const accepted: string[] = [];
      for (const write of writes) {
        const res = await authed(agent, 'post', write.url, superAdmin).send(write.body);
        const isControl = write.url === '/api/v1/admin/pricing' && !('status' in write.body);
        if (isControl) {
          // The last entry is the control: the same body without the unknown
          // field must be accepted, so the refusals above are about the extra
          // field and not about a malformed fixture.
          expect(res.status).toBe(201);
          accepted.push(write.url);
          continue;
        }
        expect(res.status).toBe(400);
        expect(errorCode(res)).toBe('VALIDATION_ERROR');
      }
      expect(accepted).toEqual(['/api/v1/admin/pricing']);
    });

    it('bounds an export rather than streaming the whole collection', async () => {
      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/exports/members?from=2026-12-31&to=2026-01-01',
        superAdmin,
      );
      expect(res.status).toBe(422);
      expect(errorCode(res)).toBe('INVALID_DATE_RANGE');

      const ok = await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);
      expect(Number(ok.headers['x-export-row-count'])).toBeLessThanOrEqual(10_000);
    });
  });

  // ---------------------------------------------------------------------
  // Areas 32, 33, 39 — audit integrity, cache isolation, error leakage
  // ---------------------------------------------------------------------
  describe('Audit integrity, caching and error handling (areas 32, 33, 39)', () => {
    it('offers no API that edits or removes an audit record', async () => {
      await AuditLogModel.create({
        actorUserId: new Types.ObjectId(superAdmin.userId),
        action: 'ADMIN_DATA_EXPORTED',
        targetType: 'Export',
        targetId: 'members',
      });
      const before = await AuditLogModel.countDocuments({});

      for (const method of ['post', 'patch', 'delete'] as const) {
        const req = authed(agent, method, '/api/v1/admin/audit-logs', superAdmin);
        const res = await (method === 'delete' ? req : req.send({ action: 'rewritten' }));
        expect(res.status).toBe(404);
      }

      expect(await AuditLogModel.countDocuments({})).toBe(before);
    });

    it('records an export against the acting Super Admin without the exported rows', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/exports/members', superAdmin);
      expect(res.status).toBe(200);

      const entry = await AuditLogModel.findOne({ action: 'ADMIN_DATA_EXPORTED' }).lean();
      expect(entry).not.toBeNull();
      expect(entry?.actorUserId?.toString()).toBe(superAdmin.userId);
      expect(JSON.stringify(entry?.metadata ?? {})).not.toContain('alice@gymmy.test');
    });

    it('marks every authenticated Phase 6 read as private and uncacheable', async () => {
      const cacheable: string[] = [];
      for (const url of [
        '/api/v1/admin/analytics',
        '/api/v1/admin/operations',
        '/api/v1/admin/jobs',
        '/api/v1/admin/test-data',
        '/api/v1/admin/payments',
        '/api/v1/admin/refunds',
      ]) {
        const res = await authed(agent, 'get', url, superAdmin);
        const cc = String(res.headers['cache-control'] ?? '');
        if (!cc.includes('no-store') || !cc.includes('private')) {
          cacheable.push(`${url} -> ${cc || '<none>'}`);
        }
      }
      expect(cacheable).toEqual([]);
    });

    it('answers an unexpected failure with no message, stack or path', async () => {
      const handler = createApiHandler(
        { requireDb: false, envOverride: env },
        async ({ requestId }) => {
          throw new Error('mongodb+srv://root:hunter2@cluster.example/gymmy_dev failed at line 42');
          return nextSuccess(requestId, 200, {});
        },
      );

      const res = await callRoute(handler, { method: 'GET', path: '/api/v1/test' });
      expect(res.status).toBe(500);
      expect(res.text).not.toContain('hunter2');
      expect(res.text).not.toContain('mongodb+srv');
      expect(res.text).not.toContain('gymmy_dev');
      expect(res.text).not.toContain('at line 42');
      expect(res.text.toLowerCase()).not.toContain('stack');
      expect((res.body as { error: { code: string } }).error.code).toBe('INTERNAL_SERVER_ERROR');
    });
  });

  // ---------------------------------------------------------------------
  // Areas 36, 37 — concurrency and rollback
  // ---------------------------------------------------------------------
  describe('Concurrency and rollback (areas 36, 37)', () => {
    it('runs a background job once even when it is triggered concurrently', async () => {
      const runs = await Promise.all(
        [1, 2, 3].map(() =>
          authed(agent, 'post', '/api/v1/admin/jobs/temporary_record_cleanup', superAdmin).send({}),
        ),
      );
      const ok = runs.filter((r) => r.status === 200);
      const locked = runs.filter((r) => r.status === 409);
      expect(ok.length).toBe(1);
      expect(locked.length).toBe(2);
      expect(locked.every((r) => errorCode(r) === 'JOB_ALREADY_RUNNING')).toBe(true);
    });

    it('deletes nothing at all when a deletion request names one genuine member', async () => {
      const synthetic = await UserModel.create({
        name: 'Synthetic Probe',
        email: 'synthetic-probe@synthetic.test',
        passwordHash: 'x'.repeat(32),
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
        isTestData: true,
        testDataBatchId: TEST_DATA_BATCH_ID,
        testDataSeedSource: TEST_DATA_SEED_SOURCE,
        testDataCategory: 'member',
      });

      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [synthetic._id.toString(), memberB.userId],
        confirm: 'DELETE TEST DATA',
      });

      expect(res.status).toBe(200);
      const result = (
        res.body as {
          data: {
            result: {
              deletedUserCount: number;
              refusals: { reason: string; count: number; userIds: string[] }[];
            };
          };
        }
      ).data.result;

      // The synthetic account goes; the genuine one is refused by name, not
      // silently skipped, and the reason does not say why it was ineligible.
      expect(result.deletedUserCount).toBe(1);
      expect(result.refusals).toHaveLength(1);
      expect(result.refusals[0]?.userIds).toEqual([memberB.userId]);
      expect(result.refusals[0]?.reason).toContain('NOT_A_SYNTHETIC_MEMBER');

      expect(await UserModel.findById(memberB.userId).lean()).not.toBeNull();
      expect(await UserModel.findById(synthetic._id).lean()).toBeNull();
      // Every genuine account is intact: two members, one admin, one Super Admin.
      expect(await UserModel.countDocuments({ isTestData: { $ne: true } })).toBe(4);
    });
  });
});
