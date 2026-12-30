import { createHmac, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { PaymentModel } from '@/models/payment.model';
import { PaymentWebhookEventModel } from '@/models/payment-webhook-event.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import {
  DEFAULT_TEST_PASSWORD,
  resetTestDatabase,
  seedUser,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { createAgent, type RouteAgent } from './helpers/routeAgent';
import { createTestEnv } from './helpers/testEnv';

const KEY_ID = 'rzp_test_abcdef123456';
const KEY_SECRET = 'test_key_secret_000000000000001';
const WEBHOOK_SECRET = 'test_webhook_secret_00000000002';

interface MemberSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

async function loginMember(agent: RouteAgent, email: string): Promise<MemberSession> {
  const csrfRes = await agent.get('/api/v1/auth/csrf');
  const csrfCookie = csrfRes.cookies.gymmy_csrf ?? '';
  const loginRes = await agent
    .post('/api/v1/auth/login')
    .set('Cookie', `gymmy_csrf=${csrfCookie}`)
    .set('X-CSRF-Token', csrfCookie)
    .send({ email, password: DEFAULT_TEST_PASSWORD });
  expect(loginRes.status).toBe(200);
  const updatedCsrf = loginRes.cookies.gymmy_csrf ?? csrfCookie;
  return {
    cookieHeader: `gymmy_access=${loginRes.cookies.gymmy_access}; gymmy_refresh=${loginRes.cookies.gymmy_refresh}; gymmy_csrf=${updatedCsrf}`,
    csrfToken: updatedCsrf,
    userId: (loginRes.body as { data: { user: { id: string } } }).data.user.id,
  };
}

function authed(
  agent: RouteAgent,
  method: 'get' | 'post' | 'patch' | 'delete',
  url: string,
  s: MemberSession,
) {
  return agent[method](url).set('Cookie', s.cookieHeader).set('X-CSRF-Token', s.csrfToken);
}

async function seedPlans(): Promise<void> {
  await MembershipPlanModel.create([
    {
      code: 'monthly',
      name: 'Monthly',
      description: 'Monthly access.',
      amountPaise: 39_900,
      intervalMonths: 1,
      trialDays: 7,
      sortOrder: 1,
    },
    {
      code: 'annual',
      name: 'Annual',
      description: 'Annual access.',
      amountPaise: 399_900,
      intervalMonths: 12,
      trialDays: 7,
      sortOrder: 3,
    },
    {
      code: 'quarterly',
      name: 'Quarterly (retired)',
      description: 'Archived plan.',
      amountPaise: 99_900,
      intervalMonths: 3,
      trialDays: 7,
      status: 'archived',
      sortOrder: 2,
    },
  ]);
}

function webhookSignature(body: string, secret = WEBHOOK_SECRET): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

function checkoutSignature(orderId: string, paymentId: string, secret = KEY_SECRET): string {
  return createHmac('sha256', secret).update(`${orderId}|${paymentId}`, 'utf8').digest('hex');
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Phase 5.6 — Razorpay, Memberships, Trials & Payments Security', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let mongoUri: string;

  beforeAll(async () => {
    const ctx = await setupTestDatabase({
      RAZORPAY_KEY_ID: KEY_ID,
      RAZORPAY_KEY_SECRET: KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    });
    env = ctx.env;
    mongoUri = ctx.uri;
  }, 120_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
    agent = createAgent({ env });
    await seedPlans();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Plan catalogue and secret containment', () => {
    it('serves only active plans and never leaks a provider secret', async () => {
      const res = await agent.get('/api/v1/membership/plans');
      expect(res.status).toBe(200);
      const plans = (res.body as { data: { plans: Array<{ code: string; amountPaise: number }> } })
        .data.plans;
      expect(plans.map((p) => p.code).sort()).toEqual(['annual', 'monthly']);
      expect(plans.find((p) => p.code === 'monthly')?.amountPaise).toBe(39_900);

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain(KEY_SECRET);
      expect(serialized).not.toContain(WEBHOOK_SECRET);
      expect(serialized).not.toContain(env.JWT_ACCESS_SECRET);
    });

    it('returns integer paise, never a rupee float', async () => {
      const res = await agent.get('/api/v1/membership/plans');
      const plans = (res.body as { data: { plans: Array<{ amountPaise: number }> } }).data.plans;
      for (const plan of plans) {
        expect(Number.isInteger(plan.amountPaise)).toBe(true);
      }
    });

    it('rejects a plan amount below the provider minimum at the schema level', async () => {
      await expect(
        MembershipPlanModel.create({
          code: 'monthly',
          name: 'Too cheap',
          description: 'Invalid',
          amountPaise: 50,
          intervalMonths: 1,
        }),
      ).rejects.toThrow();
    });
  });

  describe('Trial activation', () => {
    it('activates one cardless trial and refuses a second', async () => {
      await seedUser({ email: 'trial@gymmy.test', name: 'Trial User', role: 'member' });
      const session = await loginMember(agent, 'trial@gymmy.test');

      const first = await authed(agent, 'post', '/api/v1/member/membership/trial', session).send(
        {},
      );
      expect(first.status).toBe(201);
      const sub = (first.body as { data: { subscription: { status: string; kind: string } } }).data
        .subscription;
      expect(sub.status).toBe('trialing');
      expect(sub.kind).toBe('trial_internal');

      const second = await authed(agent, 'post', '/api/v1/member/membership/trial', session).send(
        {},
      );
      expect([409]).toContain(second.status);
      expect(await TrialConsumptionModel.countDocuments({})).toBe(1);
    });

    it('awards exactly one trial under a concurrent burst', async () => {
      await seedUser({ email: 'race-trial@gymmy.test', name: 'Race Trial', role: 'member' });
      const session = await loginMember(agent, 'race-trial@gymmy.test');

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          authed(agent, 'post', '/api/v1/member/membership/trial', session).send({}),
        ),
      );
      const created = results.filter((r) => r.status === 'fulfilled' && r.value.status === 201);
      expect(created).toHaveLength(1);
      expect(await TrialConsumptionModel.countDocuments({})).toBe(1);
      expect(
        await SubscriptionModel.countDocuments({ status: { $in: ['trialing', 'active'] } }),
      ).toBe(1);
    });

    it('refuses a trial to an unverified member', async () => {
      await seedUser({
        email: 'unverified-trial@gymmy.test',
        name: 'Unverified',
        role: 'member',
        emailVerified: false,
        accountStatus: 'pending_verification',
      });
      const session = await loginMember(agent, 'unverified-trial@gymmy.test');
      const res = await authed(agent, 'post', '/api/v1/member/membership/trial', session).send({});
      expect(res.status).toBe(403);
      expect((res.body as { error: { code: string } }).error.code).toBe(
        'EMAIL_VERIFICATION_REQUIRED',
      );
      expect(await TrialConsumptionModel.countDocuments({})).toBe(0);
    });

    it('keeps the trial consumed after cancellation so it cannot be re-taken', async () => {
      await seedUser({ email: 'recycle@gymmy.test', name: 'Recycle', role: 'member' });
      const session = await loginMember(agent, 'recycle@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/membership/trial', session).send({});

      const cancelled = await authed(
        agent,
        'post',
        '/api/v1/member/membership/cancel',
        session,
      ).send({});
      expect(cancelled.status).toBe(200);
      // A trial ends immediately: no money was taken, so there is no paid
      // remainder to honour.
      expect(
        (cancelled.body as { data: { subscription: { status: string } } }).data.subscription.status,
      ).toBe('cancelled');

      const retry = await authed(agent, 'post', '/api/v1/member/membership/trial', session).send(
        {},
      );
      expect(retry.status).toBe(409);
      expect((retry.body as { error: { code: string } }).error.code).toBe('TRIAL_ALREADY_USED');
    });
  });

  describe('Checkout: amount integrity and idempotency', () => {
    it('charges the stored plan price and ignores any client-supplied amount', async () => {
      await seedUser({ email: 'checkout@gymmy.test', name: 'Checkout', role: 'member' });
      const session = await loginMember(agent, 'checkout@gymmy.test');

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          jsonResponse({
            id: 'order_TEST123',
            amount: 39_900,
            currency: 'INR',
            receipt: 'r',
            status: 'created',
          }),
        ),
      );

      const tampered = await authed(
        agent,
        'post',
        '/api/v1/member/membership/checkout',
        session,
      ).send({ planCode: 'monthly', idempotencyKey: 'key-tamper-01', amountPaise: 100 });
      // `.strict()` refuses an unknown `amountPaise` field outright.
      expect(tampered.status).toBe(400);

      const ok = await authed(agent, 'post', '/api/v1/member/membership/checkout', session).send({
        planCode: 'monthly',
        idempotencyKey: 'key-tamper-01',
      });
      expect(ok.status).toBe(201);
      const order = (ok.body as { data: { amountPaise: number; razorpayKeyId: string } }).data;
      expect(order.amountPaise).toBe(39_900);
      expect(order.razorpayKeyId).toBe(KEY_ID);
      expect(JSON.stringify(ok.body)).not.toContain(KEY_SECRET);

      const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as {
        amount: number;
        currency: string;
      };
      expect(sentBody.amount).toBe(39_900);
      expect(sentBody.currency).toBe('INR');

      const stored = await PaymentModel.findOne({}).lean();
      expect(stored?.amountPaise).toBe(39_900);
      expect(stored?.status).toBe('created');
      expect(stored?.signatureVerifiedAt).toBeNull();
    });

    it('replaying an idempotency key returns the same order rather than a second one', async () => {
      await seedUser({ email: 'idem@gymmy.test', name: 'Idem', role: 'member' });
      const session = await loginMember(agent, 'idem@gymmy.test');

      vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          jsonResponse({
            id: 'order_IDEM1',
            amount: 39_900,
            currency: 'INR',
            receipt: 'r',
            status: 'created',
          }),
        ),
      );

      const a = await authed(agent, 'post', '/api/v1/member/membership/checkout', session).send({
        planCode: 'monthly',
        idempotencyKey: 'key-replay-01',
      });
      const b = await authed(agent, 'post', '/api/v1/member/membership/checkout', session).send({
        planCode: 'monthly',
        idempotencyKey: 'key-replay-01',
      });
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect((b.body as { data: { paymentId: string } }).data.paymentId).toBe(
        (a.body as { data: { paymentId: string } }).data.paymentId,
      );
      expect(await PaymentModel.countDocuments({})).toBe(1);
    });

    it('discards the order when the provider echoes a different amount', async () => {
      await seedUser({ email: 'mismatch@gymmy.test', name: 'Mismatch', role: 'member' });
      const session = await loginMember(agent, 'mismatch@gymmy.test');

      vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          jsonResponse({
            id: 'order_BAD',
            amount: 100,
            currency: 'INR',
            receipt: 'r',
            status: 'created',
          }),
        ),
      );

      const res = await authed(agent, 'post', '/api/v1/member/membership/checkout', session).send({
        planCode: 'monthly',
        idempotencyKey: 'key-mismatch-1',
      });
      expect(res.status).toBe(502);
      expect(await PaymentModel.countDocuments({})).toBe(0);
    });

    it('refuses checkout for an unverified member and an archived plan', async () => {
      await seedUser({
        email: 'unverified-co@gymmy.test',
        name: 'Unverified CO',
        role: 'member',
        emailVerified: false,
        accountStatus: 'pending_verification',
      });
      const unverified = await loginMember(agent, 'unverified-co@gymmy.test');
      const blocked = await authed(
        agent,
        'post',
        '/api/v1/member/membership/checkout',
        unverified,
      ).send({ planCode: 'monthly', idempotencyKey: 'key-unverified-1' });
      expect(blocked.status).toBe(403);

      await seedUser({ email: 'verified-co@gymmy.test', name: 'Verified CO', role: 'member' });
      const verified = await loginMember(agent, 'verified-co@gymmy.test');
      const archived = await authed(
        agent,
        'post',
        '/api/v1/member/membership/checkout',
        verified,
      ).send({ planCode: 'quarterly', idempotencyKey: 'key-archived-1' });
      expect(archived.status).toBe(404);
      expect(await PaymentModel.countDocuments({})).toBe(0);
    });
  });

  describe('Checkout verification', () => {
    async function createOrder(session: MemberSession, orderId: string, key: string) {
      vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          jsonResponse({
            id: orderId,
            amount: 39_900,
            currency: 'INR',
            receipt: 'r',
            status: 'created',
          }),
        ),
      );
      const res = await authed(agent, 'post', '/api/v1/member/membership/checkout', session).send({
        planCode: 'monthly',
        idempotencyKey: key,
      });
      expect(res.status).toBe(201);
      vi.restoreAllMocks();
      return res;
    }

    it('rejects a forged signature and never captures the payment', async () => {
      await seedUser({ email: 'forge@gymmy.test', name: 'Forge', role: 'member' });
      const session = await loginMember(agent, 'forge@gymmy.test');
      await createOrder(session, 'order_FORGE', 'key-forge-1');

      const res = await authed(agent, 'post', '/api/v1/member/membership/verify', session).send({
        razorpayOrderId: 'order_FORGE',
        razorpayPaymentId: 'pay_FORGE',
        razorpaySignature: 'a'.repeat(64),
      });
      expect(res.status).toBe(400);
      expect((res.body as { error: { code: string } }).error.code).toBe(
        'PAYMENT_SIGNATURE_INVALID',
      );

      const payment = await PaymentModel.findOne({ providerOrderId: 'order_FORGE' }).lean();
      expect(payment?.status).toBe('created');
      expect(payment?.capturedAt).toBeNull();
      expect(await SubscriptionModel.countDocuments({ status: 'active' })).toBe(0);
    });

    it('refuses to capture when the provider says the payment is not captured', async () => {
      await seedUser({ email: 'uncaptured@gymmy.test', name: 'Uncaptured', role: 'member' });
      const session = await loginMember(agent, 'uncaptured@gymmy.test');
      await createOrder(session, 'order_UNCAP', 'key-uncap-1');

      vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          jsonResponse({
            id: 'pay_UNCAP',
            order_id: 'order_UNCAP',
            amount: 39_900,
            currency: 'INR',
            status: 'authorized',
            method: 'card',
            captured: false,
          }),
        ),
      );

      const res = await authed(agent, 'post', '/api/v1/member/membership/verify', session).send({
        razorpayOrderId: 'order_UNCAP',
        razorpayPaymentId: 'pay_UNCAP',
        razorpaySignature: checkoutSignature('order_UNCAP', 'pay_UNCAP'),
      });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('PAYMENT_NOT_CAPTURED');
      expect(await SubscriptionModel.countDocuments({ status: 'active' })).toBe(0);
    });

    it('refuses to capture when the provider reports a smaller amount', async () => {
      await seedUser({ email: 'shortpay@gymmy.test', name: 'Shortpay', role: 'member' });
      const session = await loginMember(agent, 'shortpay@gymmy.test');
      await createOrder(session, 'order_SHORT', 'key-short-1');

      vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          jsonResponse({
            id: 'pay_SHORT',
            order_id: 'order_SHORT',
            amount: 100,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
            captured: true,
          }),
        ),
      );

      const res = await authed(agent, 'post', '/api/v1/member/membership/verify', session).send({
        razorpayOrderId: 'order_SHORT',
        razorpayPaymentId: 'pay_SHORT',
        razorpaySignature: checkoutSignature('order_SHORT', 'pay_SHORT'),
      });
      expect(res.status).toBe(400);
      expect((res.body as { error: { code: string } }).error.code).toBe(
        'PAYMENT_VERIFICATION_MISMATCH',
      );
      expect(await SubscriptionModel.countDocuments({ status: 'active' })).toBe(0);
    });

    it('activates the membership on a verified, captured payment', async () => {
      await seedUser({ email: 'good@gymmy.test', name: 'Good', role: 'member' });
      const session = await loginMember(agent, 'good@gymmy.test');
      await createOrder(session, 'order_GOOD', 'key-good-1');

      vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(
          jsonResponse({
            id: 'pay_GOOD',
            order_id: 'order_GOOD',
            amount: 39_900,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
            captured: true,
          }),
        ),
      );

      const res = await authed(agent, 'post', '/api/v1/member/membership/verify', session).send({
        razorpayOrderId: 'order_GOOD',
        razorpayPaymentId: 'pay_GOOD',
        razorpaySignature: checkoutSignature('order_GOOD', 'pay_GOOD'),
      });
      expect(res.status).toBe(200);
      const data = res.body as {
        data: {
          payment: { status: string; signatureVerified: boolean };
          subscription: { status: string; planCode: string };
        };
      };
      expect(data.data.payment.status).toBe('captured');
      expect(data.data.payment.signatureVerified).toBe(true);
      expect(data.data.subscription.status).toBe('active');
      expect(data.data.subscription.planCode).toBe('monthly');

      const membership = await authed(agent, 'get', '/api/v1/member/membership', session);
      expect(
        (membership.body as { data: { entitlement: { canAccessPaidPrograms: boolean } } }).data
          .entitlement.canAccessPaidPrograms,
      ).toBe(true);
    });

    it("rejects verification against another member's order", async () => {
      await seedUser({ email: 'owner-pay@gymmy.test', name: 'Owner Pay', role: 'member' });
      await seedUser({ email: 'thief-pay@gymmy.test', name: 'Thief Pay', role: 'member' });
      const owner = await loginMember(agent, 'owner-pay@gymmy.test');
      await createOrder(owner, 'order_OWNED', 'key-owned-1');

      const thief = await loginMember(agent, 'thief-pay@gymmy.test');
      const res = await authed(agent, 'post', '/api/v1/member/membership/verify', thief).send({
        razorpayOrderId: 'order_OWNED',
        razorpayPaymentId: 'pay_OWNED',
        razorpaySignature: checkoutSignature('order_OWNED', 'pay_OWNED'),
      });
      expect(res.status).toBe(404);

      const payment = await PaymentModel.findOne({ providerOrderId: 'order_OWNED' }).lean();
      expect(payment?.status).toBe('created');
    });
  });

  describe('Webhook authenticity, replay and idempotency', () => {
    async function seedCreatedPayment(userId: string, orderId: string) {
      const plan = await MembershipPlanModel.findOne({ code: 'monthly' }).lean();
      return PaymentModel.create({
        userId: new Types.ObjectId(userId),
        planId: plan?._id ?? null,
        planCodeSnapshot: 'monthly',
        planNameSnapshot: 'Monthly',
        amountPaise: 39_900,
        status: 'created',
        provider: 'razorpay',
        providerOrderId: orderId,
        idempotencyKey: `wh-${orderId}`,
      });
    }

    function capturedEvent(orderId: string, paymentId: string, amount = 39_900) {
      return JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: orderId,
              amount,
              currency: 'INR',
              status: 'captured',
              method: 'upi',
            },
          },
        },
      });
    }

    it('rejects an unsigned, wrongly-signed or tampered webhook', async () => {
      const user = await seedUser({ email: 'wh1@gymmy.test', name: 'Webhook One', role: 'member' });
      await seedCreatedPayment(user._id.toString(), 'order_WH1');
      const body = capturedEvent('order_WH1', 'pay_WH1');

      const unsigned = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Event-Id', 'evt_unsigned')
        .send(body);
      expect(unsigned.status).toBe(401);

      const wrongSecret = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(body, 'not-the-real-secret-000000'))
        .set('X-Razorpay-Event-Id', 'evt_wrong')
        .send(body);
      expect(wrongSecret.status).toBe(401);

      // Signature computed over the original body, then the body is changed.
      const tampered = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(body))
        .set('X-Razorpay-Event-Id', 'evt_tampered')
        .send(capturedEvent('order_WH1', 'pay_WH1', 1));
      expect(tampered.status).toBe(401);

      const payment = await PaymentModel.findOne({ providerOrderId: 'order_WH1' }).lean();
      expect(payment?.status).toBe('created');
      // A rejected delivery must not consume a legitimate event id.
      expect(await PaymentWebhookEventModel.countDocuments({})).toBe(0);
    });

    it('captures on a valid webhook and ignores a replay of the same event id', async () => {
      const user = await seedUser({ email: 'wh2@gymmy.test', name: 'Webhook Two', role: 'member' });
      await seedCreatedPayment(user._id.toString(), 'order_WH2');
      const body = capturedEvent('order_WH2', 'pay_WH2');
      const signature = webhookSignature(body);

      const first = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', signature)
        .set('X-Razorpay-Event-Id', 'evt_wh2')
        .send(body);
      expect(first.status).toBe(200);
      expect((first.body as { data: { duplicate: boolean; action: string } }).data.action).toBe(
        'payment_captured',
      );

      const replay = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', signature)
        .set('X-Razorpay-Event-Id', 'evt_wh2')
        .send(body);
      // 200 so Razorpay stops retrying, but nothing is processed again.
      expect(replay.status).toBe(200);
      expect((replay.body as { data: { duplicate: boolean } }).data.duplicate).toBe(true);

      expect(await PaymentWebhookEventModel.countDocuments({ eventId: 'evt_wh2' })).toBe(1);
      expect(await SubscriptionModel.countDocuments({ status: 'active' })).toBe(1);
      const payment = await PaymentModel.findOne({ providerOrderId: 'order_WH2' }).lean();
      expect(payment?.status).toBe('captured');
      expect(payment?.verifiedBy).toBe('webhook');
    });

    it('activates exactly one subscription under a concurrent webhook burst', async () => {
      const user = await seedUser({
        email: 'wh3@gymmy.test',
        name: 'Webhook Three',
        role: 'member',
      });
      await seedCreatedPayment(user._id.toString(), 'order_WH3');
      const body = capturedEvent('order_WH3', 'pay_WH3');
      const signature = webhookSignature(body);

      await Promise.allSettled(
        Array.from({ length: 6 }, (_unused, index) =>
          agent
            .post('/api/v1/webhooks/razorpay')
            .set('X-Razorpay-Signature', signature)
            .set('X-Razorpay-Event-Id', `evt_wh3_${index}`)
            .send(body),
        ),
      );

      expect(await SubscriptionModel.countDocuments({ userId: user._id })).toBe(1);
      expect(await PaymentModel.countDocuments({ status: 'captured' })).toBe(1);
    });

    it('records but does not act on an unknown order or a mismatched amount', async () => {
      const user = await seedUser({
        email: 'wh4@gymmy.test',
        name: 'Webhook Four',
        role: 'member',
      });
      await seedCreatedPayment(user._id.toString(), 'order_WH4');

      const unknownBody = capturedEvent('order_DOES_NOT_EXIST', 'pay_X');
      const unknown = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(unknownBody))
        .set('X-Razorpay-Event-Id', 'evt_unknown_order')
        .send(unknownBody);
      expect(unknown.status).toBe(200);
      expect((unknown.body as { data: { action: string } }).data.action).toBe('unknown_order');

      const wrongAmountBody = capturedEvent('order_WH4', 'pay_WH4', 1);
      const wrongAmount = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(wrongAmountBody))
        .set('X-Razorpay-Event-Id', 'evt_amount_mismatch')
        .send(wrongAmountBody);
      expect(wrongAmount.status).toBe(200);
      expect((wrongAmount.body as { data: { action: string } }).data.action).toBe(
        'amount_mismatch',
      );

      const payment = await PaymentModel.findOne({ providerOrderId: 'order_WH4' }).lean();
      expect(payment?.status).toBe('created');
      expect(await SubscriptionModel.countDocuments({ status: 'active' })).toBe(0);
    });

    it('never downgrades a captured payment on a later failure event', async () => {
      const user = await seedUser({
        email: 'wh5@gymmy.test',
        name: 'Webhook Five',
        role: 'member',
      });
      await seedCreatedPayment(user._id.toString(), 'order_WH5');

      const captureBody = capturedEvent('order_WH5', 'pay_WH5');
      await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(captureBody))
        .set('X-Razorpay-Event-Id', 'evt_wh5_capture')
        .send(captureBody);

      const failBody = JSON.stringify({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_WH5',
              order_id: 'order_WH5',
              amount: 39_900,
              currency: 'INR',
              status: 'failed',
              error_code: 'BAD_REQUEST_ERROR',
              error_source: 'customer',
            },
          },
        },
      });
      const failed = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(failBody))
        .set('X-Razorpay-Event-Id', 'evt_wh5_failed')
        .send(failBody);
      expect(failed.status).toBe(200);

      const payment = await PaymentModel.findOne({ providerOrderId: 'order_WH5' }).lean();
      expect(payment?.status).toBe('captured');
    });

    it('records a refund once and keeps a second delivery from double-counting', async () => {
      const user = await seedUser({ email: 'wh6@gymmy.test', name: 'Webhook Six', role: 'member' });
      await seedCreatedPayment(user._id.toString(), 'order_WH6');
      const captureBody = capturedEvent('order_WH6', 'pay_WH6');
      await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(captureBody))
        .set('X-Razorpay-Event-Id', 'evt_wh6_capture')
        .send(captureBody);

      const refundBody = JSON.stringify({
        event: 'refund.processed',
        payload: {
          refund: {
            entity: {
              id: 'rfnd_WH6',
              payment_id: 'pay_WH6',
              amount: 39_900,
              status: 'processed',
            },
          },
        },
      });
      const signature = webhookSignature(refundBody);

      const first = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', signature)
        .set('X-Razorpay-Event-Id', 'evt_wh6_refund_a')
        .send(refundBody);
      expect((first.body as { data: { action: string } }).data.action).toBe('refund_recorded');

      // Same refund, different event id: deduped on the refund id itself.
      const second = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', signature)
        .set('X-Razorpay-Event-Id', 'evt_wh6_refund_b')
        .send(refundBody);
      expect((second.body as { data: { action: string } }).data.action).toBe(
        'refund_already_recorded',
      );

      const payment = await PaymentModel.findOne({ providerOrderId: 'order_WH6' }).lean();
      expect(payment?.refunds).toHaveLength(1);
      expect(payment?.refundedAmountPaise).toBe(39_900);
      expect(payment?.status).toBe('refunded');
    });

    it('rejects an oversized webhook body before processing', async () => {
      const oversized = JSON.stringify({ event: 'payment.captured', pad: 'x'.repeat(200_000) });
      const res = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(oversized))
        .set('X-Razorpay-Event-Id', 'evt_oversized')
        .send(oversized);
      expect(res.status).toBe(413);
      expect(await PaymentWebhookEventModel.countDocuments({})).toBe(0);
    });

    it('requires no CSRF token or browser Origin, but rejects a bad signature all the same', async () => {
      const body = JSON.stringify({ event: 'payment.captured', payload: {} });
      const accepted = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', webhookSignature(body))
        .set('X-Razorpay-Event-Id', 'evt_no_csrf')
        .send(body);
      expect(accepted.status).toBe(200);

      const rejected = await agent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', 'b'.repeat(64))
        .set('X-Razorpay-Event-Id', 'evt_no_csrf_bad')
        .send(body);
      expect(rejected.status).toBe(401);
    });
  });

  describe('Entitlement integration', () => {
    it('grants protected content while trialing and withdraws it once expired', async () => {
      await seedUser({ email: 'ent@gymmy.test', name: 'Entitled', role: 'member' });
      const session = await loginMember(agent, 'ent@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/membership/trial', session).send({});

      const during = await authed(agent, 'get', '/api/v1/member/membership', session);
      const duringSnapshot = (
        during.body as {
          data: { entitlement: { state: string; canAccessProtectedNutrition: boolean } };
        }
      ).data.entitlement;
      expect(duringSnapshot.state).toBe('trialing');
      expect(duringSnapshot.canAccessProtectedNutrition).toBe(true);

      // Move the window into the past; nothing else changes.
      await SubscriptionModel.updateOne(
        { status: 'trialing' },
        { $set: { trialEndsAt: new Date(Date.now() - 1000) } },
      );

      const after = await authed(agent, 'get', '/api/v1/member/membership', session);
      const afterSnapshot = (
        after.body as {
          data: { entitlement: { state: string; canAccessProtectedNutrition: boolean } };
        }
      ).data.entitlement;
      expect(afterSnapshot.state).toBe('expired');
      expect(afterSnapshot.canAccessProtectedNutrition).toBe(false);
    });

    it('treats a pending checkout as conferring nothing', async () => {
      const user = await seedUser({ email: 'pending@gymmy.test', name: 'Pending', role: 'member' });
      await SubscriptionModel.create({
        userId: user._id,
        kind: 'paid_order',
        status: 'pending',
        planCodeSnapshot: 'monthly',
        amountPaiseSnapshot: 39_900,
        intervalMonthsSnapshot: 1,
      });
      const session = await loginMember(agent, 'pending@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/member/membership', session);
      const snapshot = (
        res.body as { data: { entitlement: { state: string; canAccessPaidPrograms: boolean } } }
      ).data.entitlement;
      expect(snapshot.state).toBe('free');
      expect(snapshot.canAccessPaidPrograms).toBe(false);
    });
  });

  describe('Access control and data isolation', () => {
    it('requires authentication on every member billing endpoint', async () => {
      const endpoints: Array<['get' | 'post', string]> = [
        ['get', '/api/v1/member/membership'],
        ['post', '/api/v1/member/membership/trial'],
        ['post', '/api/v1/member/membership/checkout'],
        ['post', '/api/v1/member/membership/verify'],
        ['post', '/api/v1/member/membership/cancel'],
        ['get', '/api/v1/member/payments'],
        ['get', '/api/v1/member/subscriptions'],
      ];
      for (const [method, url] of endpoints) {
        const res = await agent[method](url).send({});
        expect(res.status, `${method.toUpperCase()} ${url}`).toBe(401);
      }
    });

    it('denies administrators the member billing surface', async () => {
      await seedUser({ email: 'admin-bill@gymmy.test', name: 'Admin Bill', role: 'admin' });
      const admin = await loginMember(agent, 'admin-bill@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/member/membership', admin);
      expect(res.status).toBe(403);
    });

    it("never returns another member's payment history", async () => {
      const alice = await seedUser({
        email: 'a-pay@gymmy.test',
        name: 'Alice Pay',
        role: 'member',
      });
      await seedUser({ email: 'b-pay@gymmy.test', name: 'Bob Pay', role: 'member' });
      await PaymentModel.create({
        userId: alice._id,
        amountPaise: 39_900,
        status: 'captured',
        provider: 'razorpay',
        providerOrderId: 'order_ALICE_ONLY',
        idempotencyKey: 'alice-key-1',
      });

      const bob = await loginMember(agent, 'b-pay@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/member/payments', bob);
      expect(res.status).toBe(200);
      expect((res.body as { data: { payments: unknown[] } }).data.payments).toHaveLength(0);
      expect(JSON.stringify(res.body)).not.toContain('order_ALICE_ONLY');
    });

    it('rejects a billing write with no CSRF token', async () => {
      await seedUser({ email: 'csrf-bill@gymmy.test', name: 'Csrf Bill', role: 'member' });
      const session = await loginMember(agent, 'csrf-bill@gymmy.test');
      const res = await agent
        .post('/api/v1/member/membership/trial')
        .set('Cookie', session.cookieHeader)
        .send({});
      expect(res.status).toBe(403);
    });

    it('rejects malformed idempotency keys and provider identifiers', async () => {
      await seedUser({ email: 'malformed@gymmy.test', name: 'Malformed', role: 'member' });
      const session = await loginMember(agent, 'malformed@gymmy.test');

      const shortKey = await authed(
        agent,
        'post',
        '/api/v1/member/membership/checkout',
        session,
      ).send({ planCode: 'monthly', idempotencyKey: 'ab' });
      expect(shortKey.status).toBe(400);

      const unsafeKey = await authed(
        agent,
        'post',
        '/api/v1/member/membership/checkout',
        session,
      ).send({ planCode: 'monthly', idempotencyKey: '../../etc/passwd' });
      expect(unsafeKey.status).toBe(400);

      const badSignature = await authed(
        agent,
        'post',
        '/api/v1/member/membership/verify',
        session,
      ).send({
        razorpayOrderId: 'order_x',
        razorpayPaymentId: 'pay_x',
        razorpaySignature: 'not-hex',
      });
      expect(badSignature.status).toBe(400);
    });
  });

  describe('Financial record protection', () => {
    it('refuses to change an immutable payment field after creation', async () => {
      const user = await seedUser({ email: 'immut@gymmy.test', name: 'Immutable', role: 'member' });
      const payment = await PaymentModel.create({
        userId: user._id,
        amountPaise: 39_900,
        status: 'created',
        provider: 'razorpay',
        providerOrderId: 'order_IMMUT',
        idempotencyKey: 'immut-key-1',
      });

      await PaymentModel.updateOne(
        { _id: payment._id },
        { $set: { idempotencyKey: 'rewritten', userId: new Types.ObjectId() } },
      );
      const after = await PaymentModel.findById(payment._id).lean();
      expect(after?.idempotencyKey).toBe('immut-key-1');
      expect(after?.userId.toString()).toBe(user._id.toString());
    });

    it('rejects a second entitling subscription for the same member', async () => {
      const user = await seedUser({ email: 'dual@gymmy.test', name: 'Dual', role: 'member' });
      await SubscriptionModel.create({
        userId: user._id,
        kind: 'paid_order',
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 86_400_000),
      });
      await expect(
        SubscriptionModel.create({
          userId: user._id,
          kind: 'trial_internal',
          status: 'trialing',
          trialEndsAt: new Date(Date.now() + 86_400_000),
        }),
      ).rejects.toThrow();
    });

    it('rejects a duplicate provider payment id', async () => {
      const user = await seedUser({ email: 'dupid@gymmy.test', name: 'Dup Id', role: 'member' });
      await PaymentModel.create({
        userId: user._id,
        amountPaise: 39_900,
        status: 'captured',
        provider: 'razorpay',
        providerOrderId: 'order_D1',
        providerPaymentId: 'pay_SHARED',
        idempotencyKey: 'dupid-1',
      });
      await expect(
        PaymentModel.create({
          userId: user._id,
          amountPaise: 39_900,
          status: 'captured',
          provider: 'razorpay',
          providerOrderId: 'order_D2',
          providerPaymentId: 'pay_SHARED',
          idempotencyKey: 'dupid-2',
        }),
      ).rejects.toThrow();
    });

    it('never writes a provider secret into an audit log', async () => {
      const probe = randomBytes(8).toString('hex');
      expect(probe).toBeTruthy();
      await seedUser({ email: 'audit-bill@gymmy.test', name: 'Audit Bill', role: 'member' });
      const session = await loginMember(agent, 'audit-bill@gymmy.test');
      await authed(agent, 'post', '/api/v1/member/membership/trial', session).send({});

      const { AuditLogModel } = await import('@/models/audit-log.model');
      const logs = await AuditLogModel.find({}).lean();
      const serialized = JSON.stringify(logs);
      expect(serialized).not.toContain(KEY_SECRET);
      expect(serialized).not.toContain(WEBHOOK_SECRET);
      expect(logs.some((l) => l.action === 'MEMBER_TRIAL_ACTIVATED')).toBe(true);
    });
  });

  describe('Unconfigured provider', () => {
    it('fails closed when Razorpay credentials are absent', async () => {
      // Same isolated database, but an environment with no provider credentials.
      const unconfiguredEnv = createTestEnv({ MONGODB_URI: mongoUri });
      const unconfiguredAgent = createAgent({ env: unconfiguredEnv });
      await seedUser({ email: 'noconf@gymmy.test', name: 'No Config', role: 'member' });
      const session = await loginMember(unconfiguredAgent, 'noconf@gymmy.test');

      const checkout = await authed(
        unconfiguredAgent,
        'post',
        '/api/v1/member/membership/checkout',
        session,
      ).send({ planCode: 'monthly', idempotencyKey: 'noconf-key-1' });
      expect(checkout.status).toBe(503);
      expect((checkout.body as { error: { code: string } }).error.code).toBe(
        'PAYMENTS_NOT_CONFIGURED',
      );

      const membership = await authed(
        unconfiguredAgent,
        'get',
        '/api/v1/member/membership',
        session,
      );
      expect(
        (membership.body as { data: { billing: { available: boolean } } }).data.billing.available,
      ).toBe(false);

      const body = JSON.stringify({ event: 'payment.captured', payload: {} });
      const webhook = await unconfiguredAgent
        .post('/api/v1/webhooks/razorpay')
        .set('X-Razorpay-Signature', 'c'.repeat(64))
        .set('X-Razorpay-Event-Id', 'evt_noconf')
        .send(body);
      expect(webhook.status).toBe(503);
    });
  });
});
