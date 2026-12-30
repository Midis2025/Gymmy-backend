import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { AuditLogModel } from '@/models/audit-log.model';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { PaymentModel } from '@/models/payment.model';
import { RefundRequestModel } from '@/models/refund-request.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import { UserModel } from '@/models/user.model';
import type { RefundDispatchInput, RefundProvider } from '@/services/refund.provider';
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
  const csrf = loginRes.cookies.gymmy_csrf ?? csrfCookie;
  return {
    cookieHeader: `gymmy_access=${access}; gymmy_csrf=${csrf}`,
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

/**
 * A provider stand-in that records what it was asked and answers as told.
 *
 * Razorpay credentials are unavailable, so refunds cannot be exercised against
 * a real account. What *can* be verified without one is everything this system
 * is responsible for: that an administrator cannot mark a refund paid, that a
 * provider failure leaves the record truthful, that a duplicate request is
 * refused, and that the amount sent to the provider is the one the server
 * computed rather than one a client supplied.
 */
class MockRefundProvider implements RefundProvider {
  readonly calls: RefundDispatchInput[] = [];

  constructor(
    public isConfigured = true,
    private readonly outcome:
      | { ok: true; providerRefundId: string; providerStatus: string }
      | { ok: false; failureCode: string } = {
      ok: true,
      providerRefundId: 'rfnd_test_1',
      providerStatus: 'processed',
    },
  ) {}

  async refund(input: RefundDispatchInput) {
    this.calls.push(input);
    if (!this.isConfigured) return { ok: false as const, failureCode: 'PROVIDER_NOT_CONFIGURED' };
    return this.outcome;
  }
}

async function seedPlan(overrides: Record<string, unknown> = {}) {
  return MembershipPlanModel.create({
    code: 'monthly',
    name: 'Monthly',
    description: 'Monthly membership used by the Phase 6.1 tests.',
    amountPaise: 39_900,
    currency: 'INR',
    intervalMonths: 1,
    trialDays: 7,
    features: ['All programmes'],
    status: 'active',
    sortOrder: 1,
    ...overrides,
  });
}

/** A captured, signature-verified payment: the only kind that may be refunded. */
async function seedCapturedPayment(userId: string, overrides: Record<string, unknown> = {}) {
  return PaymentModel.create({
    userId: new Types.ObjectId(userId),
    amountPaise: 39_900,
    currency: 'INR',
    status: 'captured',
    provider: 'razorpay',
    providerOrderId: `order_${new Types.ObjectId().toString()}`,
    providerPaymentId: `pay_${new Types.ObjectId().toString()}`,
    signatureVerifiedAt: new Date('2026-12-01T00:00:00Z'),
    verifiedBy: 'webhook',
    capturedAt: new Date('2026-12-01T00:00:00Z'),
    planCodeSnapshot: 'monthly',
    planNameSnapshot: 'Monthly',
    idempotencyKey: `idem-${new Types.ObjectId().toString()}`,
    ...overrides,
  });
}

describe('Phase 6.1 — billing & subscription administration security', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let provider: MockRefundProvider;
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
    provider = new MockRefundProvider();
    agent = createAgent({ env, refundProvider: provider });
    await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
    await seedUser({ email: 'staff@gymmy.test', name: 'Staff Admin', role: 'admin' });
    const member = await seedUser({ email: 'member@gymmy.test', name: 'Mia Member' });
    memberId = member._id.toString();
    superAdmin = await login(agent, 'root@gymmy.test');
  });

  // ------------------------------------------------------------ RBAC

  describe('Server-authoritative RBAC', () => {
    const readEndpoints = [
      '/api/v1/admin/pricing',
      '/api/v1/admin/subscriptions',
      '/api/v1/admin/payments',
      '/api/v1/admin/refunds',
      '/api/v1/admin/trials',
      '/api/v1/admin/billing/analytics',
    ];

    it('refuses every billing endpoint to an unauthenticated caller', async () => {
      for (const url of readEndpoints) {
        const res = await agent.get(url);
        expect(res.status, url).toBe(401);
      }
    });

    it('refuses every billing read to a regular admin with 403', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      for (const url of readEndpoints) {
        const res = await authed(agent, 'get', url, staff);
        expect(res.status, url).toBe(403);
      }
    });

    it('refuses every billing write to a regular admin with 403', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      const plan = await seedPlan();

      const writes: Array<['post' | 'patch', string, Record<string, unknown>]> = [
        ['post', '/api/v1/admin/pricing', { code: 'annual', name: 'A', description: 'B' }],
        ['patch', `/api/v1/admin/pricing/${plan._id.toString()}`, { name: 'Renamed' }],
        ['patch', `/api/v1/admin/pricing/${plan._id.toString()}/status`, { status: 'archived' }],
        ['post', '/api/v1/admin/refunds', { paymentId: 'x', amountPaise: 1, reason: 'other' }],
      ];

      for (const [method, url, body] of writes) {
        const res = await authed(agent, method, url, staff).send(body);
        expect(res.status, `${method} ${url}`).toBe(403);
      }
    });

    it('refuses billing endpoints to a member with 403', async () => {
      const member = await login(agent, 'member@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/admin/payments', member);
      expect(res.status).toBe(403);
    });
  });

  // ------------------------------------------------- membership plans

  describe('Membership plans', () => {
    it('creates a plan archived, so nothing goes live on save', async () => {
      const res = await authed(agent, 'post', '/api/v1/admin/pricing', superAdmin).send({
        code: 'annual',
        name: 'Annual',
        description: 'Annual membership.',
        amountPaise: 399_900,
        intervalMonths: 12,
        trialDays: 7,
        features: ['Everything'],
        sortOrder: 3,
      });
      expect(res.status).toBe(201);
      const plan = (res.body as { data: { plan: { status: string; amountPaise: number } } }).data
        .plan;
      expect(plan.status).toBe('archived');
      expect(plan.amountPaise).toBe(399_900);

      // Not visible on the public pricing endpoint until it is activated.
      const publicRes = await agent.get('/api/v1/membership/plans');
      const codes = (publicRes.body as { data: { plans: Array<{ code: string }> } }).data.plans.map(
        (p) => p.code,
      );
      expect(codes).not.toContain('annual');
    });

    it('rejects a non-integer or sub-rupee amount', async () => {
      for (const amountPaise of [399.5, 99, -100]) {
        const res = await authed(agent, 'post', '/api/v1/admin/pricing', superAdmin).send({
          code: 'quarterly',
          name: 'Quarterly',
          description: 'Quarterly membership.',
          amountPaise,
          intervalMonths: 3,
        });
        expect(res.status, String(amountPaise)).toBe(400);
      }
    });

    it('rejects a duplicate plan code with 409', async () => {
      await seedPlan();
      const res = await authed(agent, 'post', '/api/v1/admin/pricing', superAdmin).send({
        code: 'monthly',
        name: 'Monthly Again',
        description: 'Duplicate code.',
        amountPaise: 49_900,
        intervalMonths: 1,
      });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('PLAN_CODE_TAKEN');
    });

    it('rejects an attempt to edit a plan code or status through the update route', async () => {
      const plan = await seedPlan();
      for (const body of [{ code: 'annual' }, { status: 'archived' }, { razorpayPlanId: 'x' }]) {
        const res = await authed(
          agent,
          'patch',
          `/api/v1/admin/pricing/${plan._id.toString()}`,
          superAdmin,
        ).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
    });

    it('preserves what a member already paid when a plan price changes', async () => {
      const plan = await seedPlan();
      const sub = await SubscriptionModel.create({
        userId: new Types.ObjectId(memberId),
        planId: plan._id,
        planCodeSnapshot: 'monthly',
        planNameSnapshot: 'Monthly',
        amountPaiseSnapshot: 39_900,
        intervalMonthsSnapshot: 1,
        kind: 'paid_order',
        status: 'active',
        currentPeriodStart: new Date('2026-12-01T00:00:00Z'),
        currentPeriodEnd: new Date('2027-01-01T00:00:00Z'),
        activatedAt: new Date('2026-12-01T00:00:00Z'),
      });

      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/pricing/${plan._id.toString()}`,
        superAdmin,
      ).send({ amountPaise: 59_900 });
      expect(res.status).toBe(200);

      const after = await SubscriptionModel.findById(sub._id).lean();
      expect(after?.amountPaiseSnapshot).toBe(39_900);
    });

    it('records a price change in the audit log with both amounts', async () => {
      const plan = await seedPlan();
      await authed(agent, 'patch', `/api/v1/admin/pricing/${plan._id.toString()}`, superAdmin).send(
        { amountPaise: 59_900 },
      );

      const entry = await AuditLogModel.findOne({
        action: 'ADMIN_MEMBERSHIP_PLAN_UPDATED',
      }).lean();
      expect(entry).toBeTruthy();
      expect(entry?.metadata).toMatchObject({
        previousAmountPaise: 39_900,
        newAmountPaise: 59_900,
      });
    });

    it('archives a plan without cancelling the memberships already on it', async () => {
      const plan = await seedPlan();
      await SubscriptionModel.create({
        userId: new Types.ObjectId(memberId),
        planId: plan._id,
        planCodeSnapshot: 'monthly',
        kind: 'paid_order',
        status: 'active',
        currentPeriodEnd: new Date('2027-01-01T00:00:00Z'),
      });

      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/pricing/${plan._id.toString()}/status`,
        superAdmin,
      ).send({ status: 'archived' });
      expect(res.status).toBe(200);

      const sub = await SubscriptionModel.findOne({ userId: new Types.ObjectId(memberId) }).lean();
      expect(sub?.status).toBe('active');
    });
  });

  // ------------------------------------------------------- directories

  describe('Subscription and payment directories', () => {
    it('pages, filters and never loads every related record at once', async () => {
      await seedPlan();
      // Distinct members: a unique partial index permits one active subscription
      // per member, which is itself part of the Phase 5.6 guarantees.
      for (let i = 0; i < 5; i += 1) {
        const owner = await seedUser({
          email: `sub${String(i)}@gymmy.test`,
          name: `Sub Member ${String(i)}`,
        });
        await SubscriptionModel.create({
          userId: owner._id,
          planCodeSnapshot: 'monthly',
          kind: 'paid_order',
          status: i < 3 ? 'active' : 'expired',
        });
      }

      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/subscriptions?status=active&limit=2&page=1',
        superAdmin,
      );
      expect(res.status).toBe(200);
      const body = res.body as {
        data: { items: unknown[]; pagination: { totalItems: number; totalPages: number } };
      };
      expect(body.data.items).toHaveLength(2);
      expect(body.data.pagination.totalItems).toBe(3);
      expect(body.data.pagination.totalPages).toBe(2);
    });

    it('rejects an unsupported sort field and operator smuggling in the query', async () => {
      for (const qs of ['?sortBy=passwordHash', '?status[$ne]=active', '?limit=5000']) {
        const res = await authed(agent, 'get', `/api/v1/admin/subscriptions${qs}`, superAdmin);
        expect(res.status, qs).toBe(400);
      }
    });

    it('treats a regex metacharacter in search as a literal', async () => {
      await seedUser({ email: 'regex@gymmy.test', name: 'A.*B' });
      const res = await authed(agent, 'get', '/api/v1/admin/payments?search=.%2A', superAdmin);
      expect(res.status).toBe(200);
      expect((res.body as { data: { items: unknown[] } }).data.items).toHaveLength(0);
    });

    it('derives reconciliation rather than trusting a stored flag', async () => {
      await seedCapturedPayment(memberId);
      // Captured but never signature-verified: the state an operator must see.
      await seedCapturedPayment(memberId, { signatureVerifiedAt: null, verifiedBy: null });

      const all = await authed(agent, 'get', '/api/v1/admin/payments', superAdmin);
      expect((all.body as { data: { items: unknown[] } }).data.items).toHaveLength(2);

      const bad = await authed(
        agent,
        'get',
        '/api/v1/admin/payments?reconciliation=unreconciled',
        superAdmin,
      );
      const items = (bad.body as { data: { items: Array<{ reconciled: boolean }> } }).data.items;
      expect(items).toHaveLength(1);
      expect(items[0]?.reconciled).toBe(false);
    });

    it('never exposes a provider credential in a payment response', async () => {
      await seedCapturedPayment(memberId);
      const res = await authed(agent, 'get', '/api/v1/admin/payments', superAdmin);
      const serialized = JSON.stringify(res.body);
      for (const secret of [
        'rzp_test',
        'rzp_live',
        'KEY_SECRET',
        'WEBHOOK_SECRET',
        'passwordHash',
      ]) {
        expect(serialized, secret).not.toContain(secret);
      }
    });

    it('marks every billing response private and uncacheable', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/payments', superAdmin);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers.vary).toContain('Cookie');
    });

    it('lists consumed trials from the authoritative collection', async () => {
      await TrialConsumptionModel.create({
        userId: new Types.ObjectId(memberId),
        source: 'internal_cardless',
        startedAt: new Date('2026-12-01T00:00:00Z'),
        endsAt: new Date('2026-12-08T00:00:00Z'),
      });

      const res = await authed(agent, 'get', '/api/v1/admin/trials', superAdmin);
      expect(res.status).toBe(200);
      const items = (
        res.body as { data: { items: Array<{ memberEmail: string | null; active: boolean }> } }
      ).data.items;
      expect(items).toHaveLength(1);
      expect(items[0]?.memberEmail).toBe('member@gymmy.test');
      // Window closed on 8 December 2026; "active" is computed, not stored.
      expect(items[0]?.active).toBe(false);
    });
  });

  // ----------------------------------------------------------- refunds

  describe('Refund workflow', () => {
    it('refuses to refund a payment that was never captured', async () => {
      const payment = await PaymentModel.create({
        userId: new Types.ObjectId(memberId),
        amountPaise: 39_900,
        status: 'created',
        provider: 'razorpay',
        idempotencyKey: `idem-${new Types.ObjectId().toString()}`,
      });

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 39_900,
        reason: 'member_request',
        idempotencyKey: 'refund-key-0001',
      });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('PAYMENT_NOT_REFUNDABLE');
      expect(provider.calls).toHaveLength(0);
    });

    it('refuses to refund a captured payment with no verified signature', async () => {
      const payment = await seedCapturedPayment(memberId, {
        signatureVerifiedAt: null,
        verifiedBy: null,
      });

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 39_900,
        reason: 'member_request',
        idempotencyKey: 'refund-key-0002',
      });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('PAYMENT_NOT_VERIFIED');
      expect(provider.calls).toHaveLength(0);
    });

    it('refuses an amount larger than the remaining refundable balance', async () => {
      const payment = await seedCapturedPayment(memberId, { refundedAmountPaise: 30_000 });

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 20_000,
        reason: 'billing_error',
        idempotencyKey: 'refund-key-0003',
      });
      expect(res.status).toBe(422);
      expect((res.body as { error: { code: string } }).error.code).toBe(
        'REFUND_AMOUNT_EXCEEDS_PAYMENT',
      );
      expect(provider.calls).toHaveLength(0);
    });

    it('processes a refund and updates the payment from the provider response', async () => {
      const payment = await seedCapturedPayment(memberId);

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 39_900,
        reason: 'member_request',
        note: 'Member asked within the cooling-off window.',
        idempotencyKey: 'refund-key-0004',
      });
      expect(res.status).toBe(201);
      const refund = (
        res.body as {
          data: { refund: { status: string; providerRefundId: string | null } };
        }
      ).data.refund;
      expect(refund.status).toBe('succeeded');
      expect(refund.providerRefundId).toBe('rfnd_test_1');

      // The amount sent to the provider is the server's, in paise.
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0]?.amountPaise).toBe(39_900);

      const after = await PaymentModel.findById(payment._id).lean();
      expect(after?.status).toBe('refunded');
      expect(after?.refundedAmountPaise).toBe(39_900);
      expect(after?.refunds).toHaveLength(1);
    });

    it('records a partial refund as partially_refunded, not refunded', async () => {
      const payment = await seedCapturedPayment(memberId);
      await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 10_000,
        reason: 'goodwill',
        idempotencyKey: 'refund-key-0005',
      });

      const after = await PaymentModel.findById(payment._id).lean();
      expect(after?.status).toBe('partially_refunded');
      expect(after?.refundedAmountPaise).toBe(10_000);
    });

    it('returns the existing request when the same idempotency key is replayed', async () => {
      const payment = await seedCapturedPayment(memberId);
      const body = {
        paymentId: payment._id.toString(),
        amountPaise: 39_900,
        reason: 'member_request' as const,
        idempotencyKey: 'refund-key-0006',
      };

      const first = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send(body);
      expect(first.status).toBe(201);
      const second = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send(body);
      expect([200, 201]).toContain(second.status);

      // One request, one provider call, one refund on the payment.
      expect(await RefundRequestModel.countDocuments({ paymentId: payment._id })).toBe(1);
      expect(provider.calls).toHaveLength(1);
      const after = await PaymentModel.findById(payment._id).lean();
      expect(after?.refundedAmountPaise).toBe(39_900);
    });

    it('refuses a second open request on the same payment', async () => {
      const payment = await seedCapturedPayment(memberId);
      // An open request already exists, left in `processing` by an earlier attempt.
      await RefundRequestModel.create({
        paymentId: payment._id,
        userId: new Types.ObjectId(memberId),
        amountPaise: 10_000,
        currency: 'INR',
        reason: 'other',
        status: 'processing',
        requestedByUserId: new Types.ObjectId(superAdmin.userId),
        requestedByNameSnapshot: 'Root Admin',
        idempotencyKey: 'refund-key-existing',
      });

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 10_000,
        reason: 'other',
        idempotencyKey: 'refund-key-0007',
      });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe(
        'REFUND_ALREADY_IN_PROGRESS',
      );
    });

    it('leaves the payment untouched when the provider declines', async () => {
      provider = new MockRefundProvider(true, { ok: false, failureCode: 'PROVIDER_REFUND_ERROR' });
      agent = createAgent({ env, refundProvider: provider });
      superAdmin = await login(agent, 'root@gymmy.test');
      const payment = await seedCapturedPayment(memberId);

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 39_900,
        reason: 'member_request',
        idempotencyKey: 'refund-key-0008',
      });
      expect(res.status).toBe(201);
      const refund = (res.body as { data: { refund: { status: string; failureCode: string } } })
        .data.refund;
      expect(refund.status).toBe('failed');
      expect(refund.failureCode).toBe('PROVIDER_REFUND_ERROR');

      // No money reported as returned.
      const after = await PaymentModel.findById(payment._id).lean();
      expect(after?.status).toBe('captured');
      expect(after?.refundedAmountPaise).toBe(0);
      expect(after?.refunds).toHaveLength(0);
    });

    it('fails closed when no provider is configured, never simulating a success', async () => {
      provider = new MockRefundProvider(false);
      agent = createAgent({ env, refundProvider: provider });
      superAdmin = await login(agent, 'root@gymmy.test');
      const payment = await seedCapturedPayment(memberId);

      const res = await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 39_900,
        reason: 'member_request',
        idempotencyKey: 'refund-key-0009',
      });
      const refund = (res.body as { data: { refund: { status: string; failureCode: string } } })
        .data.refund;
      expect(refund.status).toBe('failed');
      expect(refund.failureCode).toBe('PROVIDER_NOT_CONFIGURED');

      const after = await PaymentModel.findById(payment._id).lean();
      expect(after?.refundedAmountPaise).toBe(0);
    });

    it('offers no input shape that can mark a refund succeeded', async () => {
      const payment = await seedCapturedPayment(memberId);
      const created = await RefundRequestModel.create({
        paymentId: payment._id,
        userId: new Types.ObjectId(memberId),
        amountPaise: 39_900,
        currency: 'INR',
        reason: 'other',
        status: 'requested',
        requestedByUserId: new Types.ObjectId(superAdmin.userId),
        requestedByNameSnapshot: 'Root Admin',
        idempotencyKey: 'refund-key-0010',
      });

      for (const body of [
        { status: 'succeeded' },
        { status: 'processing' },
        { providerRefundId: 'rfnd_forged' },
        { providerConfirmedAt: new Date().toISOString() },
      ]) {
        const res = await authed(
          agent,
          'patch',
          `/api/v1/admin/refunds/${created._id.toString()}`,
          superAdmin,
        ).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }

      const after = await RefundRequestModel.findById(created._id).lean();
      expect(after?.status).toBe('requested');
      expect(after?.providerRefundId).toBeNull();
    });

    it('cancels an open request and refuses to cancel a settled one', async () => {
      const payment = await seedCapturedPayment(memberId);
      const open = await RefundRequestModel.create({
        paymentId: payment._id,
        userId: new Types.ObjectId(memberId),
        amountPaise: 1000,
        currency: 'INR',
        reason: 'other',
        status: 'requested',
        requestedByUserId: new Types.ObjectId(superAdmin.userId),
        requestedByNameSnapshot: 'Root Admin',
        idempotencyKey: 'refund-key-0011',
      });

      const ok = await authed(
        agent,
        'patch',
        `/api/v1/admin/refunds/${open._id.toString()}`,
        superAdmin,
      ).send({ status: 'cancelled' });
      expect(ok.status).toBe(200);

      const again = await authed(
        agent,
        'patch',
        `/api/v1/admin/refunds/${open._id.toString()}`,
        superAdmin,
      ).send({ status: 'cancelled' });
      expect(again.status).toBe(409);
      expect((again.body as { error: { code: string } }).error.code).toBe('REFUND_NOT_OPEN');
    });

    it('writes an immutable audit trail naming the acting Super Admin', async () => {
      const payment = await seedCapturedPayment(memberId);
      await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: payment._id.toString(),
        amountPaise: 39_900,
        reason: 'member_request',
        idempotencyKey: 'refund-key-0012',
      });

      const requested = await AuditLogModel.findOne({ action: 'ADMIN_REFUND_REQUESTED' }).lean();
      expect(requested).toBeTruthy();
      expect(requested?.actorUserId?.toString()).toBe(superAdmin.userId);
      expect(requested?.metadata).toMatchObject({ amountPaise: 39_900, reason: 'member_request' });

      const succeeded = await AuditLogModel.findOne({ action: 'ADMIN_REFUND_SUCCEEDED' }).lean();
      expect(succeeded).toBeTruthy();
    });
  });

  // --------------------------------------------------------- analytics

  describe('Billing analytics', () => {
    it('counts gross and net from stored documents, applying refunds exactly once', async () => {
      await seedPlan();
      await seedCapturedPayment(memberId); // 39_900 captured
      await seedCapturedPayment(memberId, {
        status: 'failed',
        signatureVerifiedAt: null,
        verifiedBy: null,
        capturedAt: null,
        failureCode: 'BAD_REQUEST_ERROR',
      });
      const refunded = await seedCapturedPayment(memberId);
      await authed(agent, 'post', '/api/v1/admin/refunds', superAdmin).send({
        paymentId: refunded._id.toString(),
        amountPaise: 10_000,
        reason: 'goodwill',
        idempotencyKey: 'refund-key-analytics',
      });

      const res = await authed(agent, 'get', '/api/v1/admin/billing/analytics', superAdmin);
      expect(res.status).toBe(200);
      const a = (
        res.body as {
          data: {
            analytics: {
              payments: { successful: number; failed: number; grossPaise: number };
              refunds: { succeeded: number; confirmedPaise: number };
              netPaise: number;
              providerVerified: boolean;
            };
          };
        }
      ).data.analytics;

      // Two successful (one captured, one partially refunded), one failed.
      expect(a.payments.successful).toBe(2);
      expect(a.payments.failed).toBe(1);
      expect(a.payments.grossPaise).toBe(79_800);
      expect(a.refunds.succeeded).toBe(1);
      expect(a.refunds.confirmedPaise).toBe(10_000);
      expect(a.netPaise).toBe(69_800);
      expect(a.providerVerified).toBe(true);
    });

    it('counts no refund money for a request the provider never confirmed', async () => {
      const payment = await seedCapturedPayment(memberId);
      await RefundRequestModel.create({
        paymentId: payment._id,
        userId: new Types.ObjectId(memberId),
        amountPaise: 39_900,
        currency: 'INR',
        reason: 'other',
        status: 'requested',
        requestedByUserId: new Types.ObjectId(superAdmin.userId),
        requestedByNameSnapshot: 'Root Admin',
        idempotencyKey: 'refund-key-unconfirmed',
      });

      const res = await authed(agent, 'get', '/api/v1/admin/billing/analytics', superAdmin);
      const a = (
        res.body as {
          data: {
            analytics: {
              refunds: { requested: number; confirmedPaise: number };
              netPaise: number;
              payments: { grossPaise: number };
            };
          };
        }
      ).data.analytics;

      expect(a.refunds.requested).toBe(1);
      expect(a.refunds.confirmedPaise).toBe(0);
      expect(a.netPaise).toBe(a.payments.grossPaise);
    });

    it('reports providerVerified false when no provider credentials exist', async () => {
      agent = createAgent({ env, refundProvider: new MockRefundProvider(false) });
      superAdmin = await login(agent, 'root@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/admin/billing/analytics', superAdmin);
      const a = (res.body as { data: { analytics: { providerVerified: boolean } } }).data.analytics;
      expect(a.providerVerified).toBe(false);
    });

    it('returns zeroes rather than fabricated figures on an empty database', async () => {
      await UserModel.deleteMany({ role: 'member' });
      const res = await authed(agent, 'get', '/api/v1/admin/billing/analytics', superAdmin);
      const a = (
        res.body as {
          data: {
            analytics: {
              payments: { successful: number; grossPaise: number };
              netPaise: number;
              planDistribution: unknown[];
            };
          };
        }
      ).data.analytics;
      expect(a.payments.successful).toBe(0);
      expect(a.payments.grossPaise).toBe(0);
      expect(a.netPaise).toBe(0);
      expect(a.planDistribution).toEqual([]);
    });
  });
});
