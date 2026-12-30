import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { AdminInvitationModel } from '@/models/admin-invitation.model';
import { AuditLogModel } from '@/models/audit-log.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { JobRunModel, JOB_NAMES } from '@/models/job-run.model';
import { PaymentModel } from '@/models/payment.model';
import { SessionModel } from '@/models/session.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { UserModel } from '@/models/user.model';
import type { RenewalNotifier, RenewalReminderResult } from '@/services/jobs/renewal-reminder.job';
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

interface RunBody {
  data: {
    run: {
      status: string;
      examined: number;
      changed: number;
      skipped: number;
      failureCode: string | null;
      notes: string[];
    };
  };
}

/** Records what it was asked to send; never sends. */
class RecordingRenewalNotifier implements RenewalNotifier {
  readonly isConfigured = true;
  readonly calls: string[] = [];

  constructor(private readonly result: RenewalReminderResult = { delivered: true, reason: null }) {}

  async notify(input: { subscriptionId: Types.ObjectId }): Promise<RenewalReminderResult> {
    this.calls.push(input.subscriptionId.toString());
    return this.result;
  }
}

/** Fails every time, to exercise the lock-release path. */
class ThrowingRenewalNotifier implements RenewalNotifier {
  readonly isConfigured = true;

  async notify(): Promise<RenewalReminderResult> {
    throw new TypeError('notifier exploded');
  }
}

async function runJob(agent: RouteAgent, s: Session, name: string) {
  return authed(agent, 'post', `/api/v1/admin/jobs/${name}`, s).send({});
}

describe('Phase 6.5 — operational hardening', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let superAdmin: Session;
  let memberId: Types.ObjectId;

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
    superAdmin = await login(agent, 'root@gymmy.test');
  });

  // ------------------------------------------------------------ authorization

  describe('Job authorization', () => {
    it('refuses an unauthenticated job run', async () => {
      const res = await agent.post('/api/v1/admin/jobs/subscription_expiry').send({});
      expect([401, 403]).toContain(res.status);
      expect(await JobRunModel.countDocuments({})).toBe(0);
    });

    it('refuses a regular administrator on every job', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      for (const name of JOB_NAMES) {
        const res = await runJob(agent, staff, name);
        expect(res.status, `job ${name} must refuse a regular admin`).toBe(403);
      }
      // Nothing ran, so nothing was recorded.
      expect(await JobRunModel.countDocuments({})).toBe(0);
    });

    it('refuses a job run without a CSRF token', async () => {
      const res = await agent
        .post('/api/v1/admin/jobs/subscription_expiry')
        .set('Cookie', superAdmin.cookieHeader)
        .send({});
      expect(res.status).toBe(403);
      expect(await JobRunModel.countDocuments({})).toBe(0);
    });

    it('refuses an unknown job name with 404', async () => {
      const res = await runJob(agent, superAdmin, 'drop_everything');
      expect(res.status).toBe(404);
      expect((res.body as { error: { code: string } }).error.code).toBe('JOB_NOT_FOUND');
    });

    it('refuses a job body that tries to set anything but the batch limit', async () => {
      const res = await authed(
        agent,
        'post',
        '/api/v1/admin/jobs/subscription_expiry',
        superAdmin,
      ).send({ jobName: 'temporary_record_cleanup' });
      expect(res.status).toBe(400);
    });

    it('refuses a regular administrator on operational diagnostics', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      expect((await authed(agent, 'get', '/api/v1/admin/operations', staff)).status).toBe(403);
      expect((await authed(agent, 'get', '/api/v1/admin/jobs', staff)).status).toBe(403);
    });
  });

  // ------------------------------------------------------------ idempotency

  describe('Subscription expiry', () => {
    it('expires a subscription whose period has ended, and is a no-op on a second run', async () => {
      const sub = await SubscriptionModel.create({
        userId: memberId,
        kind: 'paid_order',
        status: 'active',
        currentPeriodEnd: new Date(Date.now() - 86_400_000),
      });

      const first = await runJob(agent, superAdmin, 'subscription_expiry');
      expect(first.status).toBe(200);
      expect((first.body as unknown as RunBody).data.run.changed).toBe(1);

      const after = await SubscriptionModel.findById(sub._id).lean<{
        status: string;
        expiredAt: Date | null;
      }>();
      expect(after?.status).toBe('expired');
      expect(after?.expiredAt).toBeTruthy();

      const second = await runJob(agent, superAdmin, 'subscription_expiry');
      expect((second.body as unknown as RunBody).data.run.changed).toBe(0);
      expect((second.body as unknown as RunBody).data.run.examined).toBe(0);
    });

    it('leaves a subscription whose period has not ended alone', async () => {
      await SubscriptionModel.create({
        userId: memberId,
        kind: 'paid_order',
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 86_400_000),
      });
      const res = await runJob(agent, superAdmin, 'subscription_expiry');
      expect((res.body as unknown as RunBody).data.run.examined).toBe(0);
    });

    it('expires a trial once its trial end has passed', async () => {
      await SubscriptionModel.create({
        userId: memberId,
        kind: 'trial_internal',
        status: 'trialing',
        trialEndsAt: new Date(Date.now() - 3_600_000),
      });
      const res = await runJob(agent, superAdmin, 'subscription_expiry');
      expect((res.body as unknown as RunBody).data.run.changed).toBe(1);
    });
  });

  // ------------------------------------------------------------ renewals

  describe('Renewal reminders', () => {
    async function seedDueRenewal(): Promise<Types.ObjectId> {
      const sub = await SubscriptionModel.create({
        userId: memberId,
        kind: 'paid_order',
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 3 * 86_400_000),
      });
      return sub._id;
    }

    it('reports due renewals without claiming to have sent anything when no channel exists', async () => {
      await seedDueRenewal();
      const res = await runJob(agent, superAdmin, 'renewal_reminder');
      const run = (res.body as unknown as RunBody).data.run;

      expect(run.examined).toBe(1);
      expect(run.changed).toBe(0);
      expect(run.skipped).toBe(1);
      expect(run.notes).toContain('RENEWAL_CHANNEL_NOT_CONFIGURED');

      const sub = await SubscriptionModel.findOne({ userId: memberId }).lean<{
        renewalReminderSentAt: Date | null;
      }>();
      expect(sub?.renewalReminderSentAt).toBeNull();
    });

    it('stamps the reminder only once when a channel accepts it', async () => {
      const notifier = new RecordingRenewalNotifier();
      agent = createAgent({ env, renewalNotifier: notifier });
      superAdmin = await login(agent, 'root@gymmy.test');
      const subId = await seedDueRenewal();

      const first = await runJob(agent, superAdmin, 'renewal_reminder');
      expect((first.body as unknown as RunBody).data.run.changed).toBe(1);
      expect(notifier.calls).toEqual([subId.toString()]);

      const second = await runJob(agent, superAdmin, 'renewal_reminder');
      expect((second.body as unknown as RunBody).data.run.examined).toBe(0);
      expect(notifier.calls.length).toBe(1);
    });

    it('does not stamp a reminder the channel refused', async () => {
      const notifier = new RecordingRenewalNotifier({
        delivered: false,
        reason: 'RECIPIENT_UNREACHABLE',
      });
      agent = createAgent({ env, renewalNotifier: notifier });
      superAdmin = await login(agent, 'root@gymmy.test');
      await seedDueRenewal();

      const res = await runJob(agent, superAdmin, 'renewal_reminder');
      const run = (res.body as unknown as RunBody).data.run;
      expect(run.changed).toBe(0);
      expect(run.notes).toContain('RECIPIENT_UNREACHABLE');

      const sub = await SubscriptionModel.findOne({ userId: memberId }).lean<{
        renewalReminderSentAt: Date | null;
      }>();
      expect(sub?.renewalReminderSentAt).toBeNull();
    });
  });

  // ------------------------------------------------------------ reconciliation

  describe('Payment reconciliation', () => {
    const old = () => new Date(Date.now() - 48 * 3_600_000);

    it('closes an order the provider was never told about', async () => {
      const payment = await PaymentModel.create({
        userId: memberId,
        amountPaise: 39900,
        status: 'created',
        idempotencyKey: 'abandoned-1',
      });
      await PaymentModel.collection.updateOne({ _id: payment._id }, { $set: { createdAt: old() } });

      const res = await runJob(agent, superAdmin, 'payment_reconciliation');
      expect((res.body as unknown as RunBody).data.run.changed).toBe(1);

      const after = await PaymentModel.findById(payment._id).lean<{
        status: string;
        failureCode: string | null;
      }>();
      expect(after?.status).toBe('failed');
      expect(after?.failureCode).toBe('ABANDONED_BEFORE_PROVIDER_ORDER');
    });

    it('never touches an order the provider does know about', async () => {
      const payment = await PaymentModel.create({
        userId: memberId,
        amountPaise: 39900,
        status: 'created',
        providerOrderId: 'order_known_to_provider',
        idempotencyKey: 'known-1',
      });
      await PaymentModel.collection.updateOne({ _id: payment._id }, { $set: { createdAt: old() } });

      const res = await runJob(agent, superAdmin, 'payment_reconciliation');
      const run = (res.body as unknown as RunBody).data.run;
      expect(run.changed).toBe(0);
      expect(run.skipped).toBe(1);
      expect(run.notes).toContain('AWAITING_PROVIDER_CONFIRMATION:1');
      expect(run.notes).toContain('PROVIDER_NOT_CONFIGURED');

      const after = await PaymentModel.findById(payment._id).lean<{ status: string }>();
      expect(after?.status).toBe('created');
    });

    it('never marks a payment captured and never deletes one', async () => {
      await PaymentModel.create({
        userId: memberId,
        amountPaise: 39900,
        status: 'authorized',
        providerOrderId: 'order_auth',
        providerPaymentId: 'pay_auth',
        idempotencyKey: 'auth-1',
      });
      await PaymentModel.collection.updateMany({}, { $set: { createdAt: old() } });

      await runJob(agent, superAdmin, 'payment_reconciliation');

      expect(await PaymentModel.countDocuments({})).toBe(1);
      expect(await PaymentModel.countDocuments({ status: 'captured' })).toBe(0);
    });
  });

  // ------------------------------------------------------------ follow-ups

  describe('Enquiry follow-ups', () => {
    it('reminds once and does not remind again', async () => {
      const enquiry = await EnquiryModel.create({
        type: 'general',
        name: 'Nadia Overdue',
        email: 'nadia@example.com',
        subject: 'Needs following up',
        message: 'A question that was scheduled for a follow-up.',
        status: 'open',
        followUpAt: new Date(Date.now() - 3_600_000),
      });

      const first = await runJob(agent, superAdmin, 'enquiry_followup');
      const run = (first.body as unknown as RunBody).data.run;
      expect(run.examined).toBe(1);
      expect(run.changed).toBe(1);
      // No provider is configured, so the delivery log records a suppression.
      expect(run.notes).toContain('EMAIL_NOT_CONFIGURED');

      const after = await EnquiryModel.findById(enquiry._id).lean<{
        followUpRemindedAt: Date | null;
      }>();
      expect(after?.followUpRemindedAt).toBeTruthy();

      const second = await runJob(agent, superAdmin, 'enquiry_followup');
      expect((second.body as unknown as RunBody).data.run.examined).toBe(0);
    });

    it('ignores a follow-up on an enquiry that is already resolved', async () => {
      await EnquiryModel.create({
        type: 'general',
        name: 'Dealt With',
        email: 'done@example.com',
        subject: 'Already handled',
        message: 'A question that has already been answered in full.',
        status: 'resolved',
        resolvedAt: new Date(),
        followUpAt: new Date(Date.now() - 3_600_000),
      });
      const res = await runJob(agent, superAdmin, 'enquiry_followup');
      expect((res.body as unknown as RunBody).data.run.examined).toBe(0);
    });

    it('ignores a follow-up that is not due yet', async () => {
      await EnquiryModel.create({
        type: 'general',
        name: 'Later',
        email: 'later@example.com',
        subject: 'Scheduled for next week',
        message: 'A question with a follow-up that has not come round yet.',
        status: 'open',
        followUpAt: new Date(Date.now() + 7 * 86_400_000),
      });
      const res = await runJob(agent, superAdmin, 'enquiry_followup');
      expect((res.body as unknown as RunBody).data.run.examined).toBe(0);
    });
  });

  // ------------------------------------------------------------ cleanup

  describe('Temporary record cleanup', () => {
    it('removes dead sessions past the retention window', async () => {
      const long = new Date(Date.now() - 60 * 86_400_000);
      await SessionModel.create({
        userId: memberId,
        refreshTokenHash: 'a'.repeat(64),
        familyId: new Types.ObjectId().toString(),
        expiresAt: long,
      });
      const liveSessions = await SessionModel.countDocuments({});
      expect(liveSessions).toBeGreaterThan(1); // the Super Admin's own login

      const res = await runJob(agent, superAdmin, 'temporary_record_cleanup');
      expect((res.body as unknown as RunBody).data.run.notes).toContain('SESSIONS_REMOVED:1');

      // The acting administrator's own session survives: it is not dead.
      const mine = await SessionModel.countDocuments({ revokedAt: null });
      expect(mine).toBeGreaterThan(0);
    });

    it('clears an expired verification token hash', async () => {
      await UserModel.updateOne(
        { _id: memberId },
        {
          $set: {
            emailVerificationTokenHash: 'b'.repeat(64),
            emailVerificationExpiresAt: new Date(Date.now() - 86_400_000),
          },
        },
      );

      const res = await runJob(agent, superAdmin, 'temporary_record_cleanup');
      expect((res.body as unknown as RunBody).data.run.notes).toEqual(
        expect.arrayContaining([expect.stringContaining('EXPIRED_TOKEN_HASHES_CLEARED')]),
      );

      const after = await UserModel.findById(memberId)
        .select('+emailVerificationTokenHash')
        .lean<{ emailVerificationTokenHash: string | null }>();
      expect(after?.emailVerificationTokenHash).toBeNull();
    });

    it('keeps an unexpired token hash', async () => {
      await UserModel.updateOne(
        { _id: memberId },
        {
          $set: {
            emailVerificationTokenHash: 'c'.repeat(64),
            emailVerificationExpiresAt: new Date(Date.now() + 86_400_000),
          },
        },
      );
      await runJob(agent, superAdmin, 'temporary_record_cleanup');
      const after = await UserModel.findById(memberId)
        .select('+emailVerificationTokenHash')
        .lean<{ emailVerificationTokenHash: string | null }>();
      expect(after?.emailVerificationTokenHash).toBe('c'.repeat(64));
    });

    it('revokes an expired invitation rather than deleting it', async () => {
      const invite = await AdminInvitationModel.create({
        name: 'Lapsed Invitee',
        email: 'lapsed@gymmy.test',
        role: 'admin',
        tokenHash: 'd'.repeat(64),
        invitedByUserId: new Types.ObjectId(superAdmin.userId),
        expiresAt: new Date(Date.now() - 86_400_000),
        lastSentAt: new Date(Date.now() - 2 * 86_400_000),
      });

      await runJob(agent, superAdmin, 'temporary_record_cleanup');

      const after = await AdminInvitationModel.findById(invite._id).lean<{ status: string }>();
      expect(after?.status).toBe('revoked');
      expect(await AdminInvitationModel.countDocuments({})).toBe(1);
    });

    it('never deletes a financial record', async () => {
      await PaymentModel.create({
        userId: memberId,
        amountPaise: 39900,
        status: 'captured',
        capturedAt: new Date(Date.now() - 400 * 86_400_000),
        idempotencyKey: 'ancient-1',
      });
      await PaymentModel.collection.updateMany({}, { $set: { createdAt: new Date('2020-01-01') } });
      await SubscriptionModel.create({
        userId: memberId,
        kind: 'paid_order',
        status: 'expired',
        expiredAt: new Date('2020-02-01'),
      });

      await runJob(agent, superAdmin, 'temporary_record_cleanup');

      expect(await PaymentModel.countDocuments({})).toBe(1);
      expect(await SubscriptionModel.countDocuments({})).toBe(1);
      expect(await AuditLogModel.countDocuments({})).toBeGreaterThan(0);
    });
  });

  // ------------------------------------------------------------ concurrency

  describe('Concurrency and recovery', () => {
    it('refuses a second run while one is in flight', async () => {
      // A claim row with status `running` is exactly what an in-flight run
      // leaves behind, and the partial unique index is what refuses the next.
      await JobRunModel.create({
        jobName: 'subscription_expiry',
        status: 'running',
        trigger: 'scheduler',
        startedAt: new Date(),
      });

      const res = await runJob(agent, superAdmin, 'subscription_expiry');
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('JOB_ALREADY_RUNNING');
    });

    it('allows a different job while one is running', async () => {
      await JobRunModel.create({
        jobName: 'subscription_expiry',
        status: 'running',
        trigger: 'scheduler',
        startedAt: new Date(),
      });
      const res = await runJob(agent, superAdmin, 'temporary_record_cleanup');
      expect(res.status).toBe(200);
    });

    it('releases the lock when a job throws, and records only the error class', async () => {
      agent = createAgent({ env, renewalNotifier: new ThrowingRenewalNotifier() });
      superAdmin = await login(agent, 'root@gymmy.test');
      await SubscriptionModel.create({
        userId: memberId,
        kind: 'paid_order',
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 3 * 86_400_000),
      });

      const first = await runJob(agent, superAdmin, 'renewal_reminder');
      expect(first.status).toBe(200);
      const run = (first.body as unknown as RunBody).data.run;
      expect(run.status).toBe('failed');
      expect(run.failureCode).toBe('TypeError');
      // The message and stack stay in the logs.
      expect(first.text).not.toContain('notifier exploded');

      expect(await JobRunModel.countDocuments({ status: 'running' })).toBe(0);

      // The lock is free, so the job can be run again.
      const second = await runJob(agent, superAdmin, 'renewal_reminder');
      expect(second.status).toBe(200);
    });

    it('records every run in the audit log with the acting Super Admin', async () => {
      await runJob(agent, superAdmin, 'subscription_expiry');
      const entry = await AuditLogModel.findOne({ action: 'ADMIN_JOB_EXECUTED' }).lean<{
        actorUserId: Types.ObjectId;
        targetId: string;
        metadata: Record<string, unknown>;
      }>();
      expect(entry?.actorUserId.toString()).toBe(superAdmin.userId);
      expect(entry?.targetId).toBe('subscription_expiry');
      expect(entry?.metadata.status).toBe('succeeded');
    });
  });

  // ------------------------------------------------------------ monitoring

  describe('Operational diagnostics', () => {
    it('reports dependency status without revealing any configured value', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/operations', superAdmin);
      expect(res.status).toBe(200);
      const ops = (
        res.body as {
          data: {
            operations: {
              runtime: { nodeEnv: string; version: string };
              database: { connection: string; registeredModels: number; indexesPresent: number };
              dependencies: {
                email: { configured: boolean; effectiveChannel: string };
                paymentProvider: { configured: boolean; verified: boolean };
              };
              jobs: { jobName: string; lastStatus: string }[];
            };
          };
        }
      ).data.operations;

      expect(ops.database.connection).toBe('connected');
      expect(ops.database.registeredModels).toBeGreaterThanOrEqual(20);
      expect(ops.database.indexesPresent).toBeGreaterThan(0);
      expect(ops.dependencies.paymentProvider.verified).toBe(false);
      expect(ops.jobs.length).toBe(JOB_NAMES.length);

      // Nothing secret leaves through this endpoint.
      for (const secret of [env.JWT_ACCESS_SECRET, env.REFRESH_TOKEN_SECRET, env.MONGODB_URI]) {
        if (secret) expect(res.text).not.toContain(secret);
      }
      expect(res.text).not.toContain('mongodb://');
      expect(res.text).not.toContain('mongodb+srv://');
      expect(res.headers['cache-control']).toBe('private, no-store');
    });

    it('lists every job with its last outcome', async () => {
      await runJob(agent, superAdmin, 'subscription_expiry');
      const res = await authed(agent, 'get', '/api/v1/admin/jobs', superAdmin);
      expect(res.status).toBe(200);
      const jobs = (res.body as { data: { jobs: { jobName: string; lastStatus: string }[] } }).data
        .jobs;
      expect(jobs.length).toBe(JOB_NAMES.length);
      expect(jobs.find((j) => j.jobName === 'subscription_expiry')?.lastStatus).toBe('succeeded');
      expect(jobs.find((j) => j.jobName === 'enquiry_followup')?.lastStatus).toBe('never_run');
    });

    it('keeps the public health endpoint thin', async () => {
      const res = await agent.get('/api/v1/health');
      expect(res.status).toBe(200);
      // Operational detail is behind Super Admin authorization, not here.
      expect(res.text).not.toContain('registeredModels');
      expect(res.text).not.toContain('paymentProvider');
      expect(res.text).not.toContain('RESEND');
    });
  });
});
