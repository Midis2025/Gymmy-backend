import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { EmailDeliveryModel } from '@/models/email-delivery.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { EmailService } from '@/services/email.service';
import { EnquiryMailService } from '@/services/enquiry-mail.service';
import type { EmailDeliveryResult } from '@/types/api';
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
 * A mail transport stand-in.
 *
 * No verified Resend domain exists, so nothing can be sent for real. What is
 * verifiable without one: that each message is attempted exactly once, that the
 * log records the attempt without storing the address or the body, that a
 * provider failure is recorded as a failure rather than a success, and that a
 * flagged submission is never written to at all.
 */
class RecordingEmailService extends EmailService {
  readonly sends: Array<{ type: string; to: string; idempotencyKey: string | undefined }> = [];

  constructor(
    env: AppEnv,
    private readonly outcome: 'accepted' | 'failed' | 'unconfigured' = 'accepted',
  ) {
    super(env);
  }

  private result(): EmailDeliveryResult {
    if (this.outcome === 'unconfigured') {
      return {
        channel: 'unconfigured',
        configured: false,
        accepted: false,
        sent: false,
        attempts: 0,
        reason: 'provider_unconfigured',
      };
    }
    if (this.outcome === 'failed') {
      return {
        channel: 'resend',
        configured: true,
        accepted: false,
        sent: false,
        attempts: 3,
        reason: 'provider_rejected',
      };
    }
    return {
      channel: 'resend',
      configured: true,
      accepted: true,
      sent: true,
      attempts: 1,
      providerMessageId: `msg_${String(this.sends.length)}`,
    };
  }

  private record(type: string, to: string, key: string | undefined): EmailDeliveryResult {
    this.sends.push({ type, to, idempotencyKey: key });
    return this.result();
  }

  override async sendEnquiryAcknowledgement(input: {
    toEmail: string;
    idempotencyKey: string;
  }): Promise<EmailDeliveryResult> {
    return this.record('acknowledgement', input.toEmail, input.idempotencyKey);
  }

  override async sendEnquiryAdminNotification(input: {
    toEmail: string;
    idempotencyKey: string;
  }): Promise<EmailDeliveryResult> {
    return this.record('admin_notification', input.toEmail, input.idempotencyKey);
  }

  override async sendEnquiryAssignment(input: {
    toEmail: string;
    idempotencyKey: string;
  }): Promise<EmailDeliveryResult> {
    return this.record('assignment', input.toEmail, input.idempotencyKey);
  }

  override async sendEnquiryFollowUpReminder(input: {
    toEmail: string;
    idempotencyKey: string;
  }): Promise<EmailDeliveryResult> {
    return this.record('followup', input.toEmail, input.idempotencyKey);
  }

  override async sendEnquiryResolution(input: {
    toEmail: string;
    idempotencyKey: string;
  }): Promise<EmailDeliveryResult> {
    return this.record('resolution', input.toEmail, input.idempotencyKey);
  }
}

const SUBMISSION = {
  type: 'general' as const,
  name: 'Nadia Visitor',
  email: 'nadia@example.com',
  subject: 'Question about the gym programmes',
  message: 'I would like to know which programme suits a complete beginner. Thank you.',
};

describe('Phase 6.3 — enquiry workflow & correspondence security', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let mailer: RecordingEmailService;
  let superAdmin: Session;
  let staffId: string;

  async function buildAgent(outcome: 'accepted' | 'failed' | 'unconfigured' = 'accepted') {
    mailer = new RecordingEmailService(env, outcome);
    agent = createAgent({ env, mailService: new EnquiryMailService(env, undefined, mailer) });
    superAdmin = await login(agent, 'root@gymmy.test');
  }

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    env = ctx.env;
  }, 120_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
    await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
    const staff = await seedUser({ email: 'staff@gymmy.test', name: 'Staff Admin', role: 'admin' });
    staffId = staff._id.toString();
    await buildAgent();
  });

  // --------------------------------------------------- acknowledgement

  describe('Acknowledgement and notification', () => {
    it('acknowledges a clean submission and notifies the team exactly once', async () => {
      const res = await agent.post('/api/v1/contact').send(SUBMISSION);
      expect(res.status).toBe(201);

      const types = mailer.sends.map((s) => s.type);
      expect(types).toContain('acknowledgement');
      expect(types).toContain('admin_notification');
      expect(types.filter((t) => t === 'acknowledgement')).toHaveLength(1);

      // Each attempt is logged.
      const logged = await EmailDeliveryModel.find({}).lean();
      expect(logged.length).toBeGreaterThanOrEqual(2);
      expect(logged.every((d) => d.status === 'sent')).toBe(true);
    });

    it('never sends anything for a submission the spam heuristics flagged', async () => {
      // Honeypot filled: an automated submission.
      const res = await agent
        .post('/api/v1/contact')
        .send({ ...SUBMISSION, website: 'bot.example' });
      expect(res.status).toBe(201);

      expect(mailer.sends).toHaveLength(0);
      expect(await EmailDeliveryModel.countDocuments({})).toBe(0);

      const stored = await EnquiryModel.findOne({}).lean();
      expect(stored?.status).toBe('spam');
    });

    it('stores the recipient as a hash and a mask, never in the clear', async () => {
      await agent.post('/api/v1/contact').send(SUBMISSION);

      const ack = await EmailDeliveryModel.findOne({ kind: 'enquiry_acknowledgement' }).lean();
      expect(ack).toBeTruthy();
      expect(ack?.recipientHash).toMatch(/^[0-9a-f]{64}$/);
      // 'nadia' is five characters: first kept, four masked.
      expect(ack?.recipientRedacted).toBe('n****@example.com');
      // The address itself appears nowhere in the record.
      expect(JSON.stringify(ack)).not.toContain('nadia@example.com');
    });

    it('keeps no message body in the delivery log', async () => {
      await agent.post('/api/v1/contact').send(SUBMISSION);
      const logged = await EmailDeliveryModel.find({}).lean();
      const serialized = JSON.stringify(logged);
      expect(serialized).not.toContain('complete beginner');
      expect(serialized).not.toContain('html');
    });

    it('still accepts the enquiry when the mail provider fails', async () => {
      await buildAgent('failed');
      const res = await agent.post('/api/v1/contact').send(SUBMISSION);
      expect(res.status).toBe(201);

      // The enquiry is stored regardless; losing the acknowledgement is
      // recoverable, losing the enquiry is not.
      expect(await EnquiryModel.countDocuments({ status: 'new' })).toBe(1);

      const logged = await EmailDeliveryModel.find({ kind: 'enquiry_acknowledgement' }).lean();
      expect(logged[0]?.status).toBe('failed');
      expect(logged[0]?.failureCode).toBe('provider_rejected');
      expect(logged[0]?.sentAt).toBeNull();
    });

    it('records an unconfigured provider as suppressed, never as sent', async () => {
      await buildAgent('unconfigured');
      await agent.post('/api/v1/contact').send(SUBMISSION);

      const logged = await EmailDeliveryModel.findOne({
        kind: 'enquiry_acknowledgement',
      }).lean();
      expect(logged?.status).toBe('suppressed_unconfigured');
      expect(logged?.sentAt).toBeNull();
    });

    it('caps how many administrators one submission can notify', async () => {
      // A unique partial index permits exactly one Super Admin, so the fan-out
      // a cap has to contain comes from ordinary administrators.
      for (let i = 0; i < 8; i += 1) {
        await seedUser({
          email: `staff${String(i)}@gymmy.test`,
          name: `Staff ${String(i)}`,
          role: 'admin',
        });
      }
      await buildAgent();
      await agent.post('/api/v1/contact').send(SUBMISSION);

      const notifications = mailer.sends.filter((s) => s.type === 'admin_notification');
      expect(notifications.length).toBeLessThanOrEqual(5);
    });
  });

  // ------------------------------------------------------- idempotency

  describe('Idempotency of outbound mail', () => {
    it('sends one acknowledgement even if the same message is attempted twice', async () => {
      const mail = new EnquiryMailService(env, undefined, mailer);
      const enquiry = await EnquiryModel.create({
        ...SUBMISSION,
        status: 'new',
        priority: 'normal',
      });
      const ctx = {
        enquiryId: enquiry._id,
        reference: enquiry._id.toString().slice(-8).toUpperCase(),
        enquiryType: enquiry.type,
        subject: enquiry.subject,
      };

      const first = await mail.sendAcknowledgement(ctx, {
        email: SUBMISSION.email,
        name: SUBMISSION.name,
      });
      const second = await mail.sendAcknowledgement(ctx, {
        email: SUBMISSION.email,
        name: SUBMISSION.name,
      });

      expect(first.sent).toBe(true);
      expect(second.sent).toBe(false);
      expect(second.suppressed).toBe(true);
      expect(mailer.sends.filter((s) => s.type === 'acknowledgement')).toHaveLength(1);
      expect(await EmailDeliveryModel.countDocuments({ kind: 'enquiry_acknowledgement' })).toBe(1);
    });

    it('sends a fresh reminder when the follow-up date moves, not when it repeats', async () => {
      const mail = new EnquiryMailService(env, undefined, mailer);
      const enquiry = await EnquiryModel.create({
        ...SUBMISSION,
        status: 'open',
        priority: 'normal',
      });
      const ctx = {
        enquiryId: enquiry._id,
        reference: 'REF',
        enquiryType: enquiry.type,
        subject: enquiry.subject,
      };
      const recipient = { email: 'staff@gymmy.test', name: 'Staff Admin' };
      const monday = new Date('2027-01-04T09:00:00Z');
      const tuesday = new Date('2027-01-05T09:00:00Z');

      expect((await mail.sendFollowUpReminder(ctx, recipient, monday)).sent).toBe(true);
      expect((await mail.sendFollowUpReminder(ctx, recipient, monday)).sent).toBe(false);
      expect((await mail.sendFollowUpReminder(ctx, recipient, tuesday)).sent).toBe(true);

      expect(mailer.sends.filter((s) => s.type === 'followup')).toHaveLength(2);
    });
  });

  // ------------------------------------------------ workflow lifecycle

  describe('Assignment, follow-up and resolution', () => {
    async function submitOne(): Promise<string> {
      const res = await agent.post('/api/v1/contact').send(SUBMISSION);
      return (res.body as { data: { enquiry: { id: string } } }).data.enquiry.id;
    }

    it('notifies an administrator when an enquiry is assigned to them', async () => {
      const id = await submitOne();
      mailer.sends.length = 0;

      const res = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
        assignedToUserId: staffId,
      });
      expect(res.status).toBe(200);

      const assignments = mailer.sends.filter((s) => s.type === 'assignment');
      expect(assignments).toHaveLength(1);
      expect(assignments[0]?.to).toBe('staff@gymmy.test');
    });

    it('does not notify again when the same assignment is saved twice', async () => {
      const id = await submitOne();
      mailer.sends.length = 0;

      await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
        assignedToUserId: staffId,
      });
      await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
        assignedToUserId: staffId,
      });

      expect(mailer.sends.filter((s) => s.type === 'assignment')).toHaveLength(1);
    });

    it('schedules a follow-up and reports it as overdue once the date passes', async () => {
      const id = await submitOne();
      const future = new Date(Date.now() + 3 * 86_400_000).toISOString();

      const res = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
        followUpAt: future,
      });
      expect(res.status).toBe(200);
      const enquiry = (
        res.body as { data: { enquiry: { followUpAt: string | null; followUpOverdue: boolean } } }
      ).data.enquiry;
      expect(enquiry.followUpAt).toBeTruthy();
      expect(enquiry.followUpOverdue).toBe(false);

      // Move the date into the past directly; "overdue" is derived at read time.
      await EnquiryModel.updateOne(
        { _id: new Types.ObjectId(id) },
        { $set: { followUpAt: new Date(Date.now() - 86_400_000) } },
      );
      const after = await authed(agent, 'get', `/api/v1/admin/enquiries/${id}`, superAdmin);
      expect(
        (after.body as { data: { enquiry: { followUpOverdue: boolean } } }).data.enquiry
          .followUpOverdue,
      ).toBe(true);
    });

    it('rejects a follow-up date in the past or absurdly far ahead', async () => {
      const id = await submitOne();
      for (const followUpAt of [
        new Date(Date.now() - 86_400_000).toISOString(),
        new Date(Date.now() + 400 * 86_400_000).toISOString(),
        'not-a-date',
      ]) {
        const res = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
          followUpAt,
        });
        expect(res.status, followUpAt).toBe(400);
      }
    });

    it('clears the reminder marker when the follow-up is rescheduled', async () => {
      const id = await submitOne();
      await EnquiryModel.updateOne(
        { _id: new Types.ObjectId(id) },
        { $set: { followUpRemindedAt: new Date() } },
      );

      await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
        followUpAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      });

      const after = await EnquiryModel.findById(id).lean();
      // Otherwise the job, which reads only unreminded rows, would skip it forever.
      expect(after?.followUpRemindedAt).toBeNull();
    });

    it('notifies the submitter on resolution, carrying no internal summary', async () => {
      const id = await submitOne();
      mailer.sends.length = 0;

      const res = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
        status: 'resolved',
        resolutionSummary: 'Member was confused; pointed at the beginner programme. Low effort.',
      });
      expect(res.status).toBe(200);

      const resolutions = mailer.sends.filter((s) => s.type === 'resolution');
      expect(resolutions).toHaveLength(1);
      expect(resolutions[0]?.to).toBe(SUBMISSION.email);

      // The candid internal note is stored but never reaches the submitter:
      // the resolution template carries no summary field at all.
      const stored = await EnquiryModel.findById(id).lean();
      expect(stored?.resolutionSummary).toContain('Low effort');
      const logged = await EmailDeliveryModel.findOne({ kind: 'enquiry_resolution' }).lean();
      expect(JSON.stringify(logged)).not.toContain('Low effort');
    });

    it('never writes to the submitter of a spam-classified enquiry', async () => {
      await agent.post('/api/v1/contact').send({ ...SUBMISSION, website: 'bot.example' });
      const spam = await EnquiryModel.findOne({ status: 'spam' }).lean();
      mailer.sends.length = 0;

      // Reclassify out of spam, then resolve it.
      await authed(
        agent,
        'patch',
        `/api/v1/admin/enquiries/${spam?._id.toString() ?? ''}`,
        superAdmin,
      ).send({ status: 'resolved' });

      // The transition came from `spam`, so no resolution notice is sent: the
      // address was never shown to belong to the person who used it.
      expect(mailer.sends.filter((s) => s.type === 'resolution')).toHaveLength(0);
    });

    it('refuses to rewrite what the submitter actually sent', async () => {
      const id = await submitOne();
      for (const body of [
        { name: 'Someone Else' },
        { email: 'attacker@example.com' },
        { message: 'Rewritten' },
        { subject: 'Rewritten' },
        { type: 'support' },
        { spamSignals: [] },
        { isTestData: true },
      ]) {
        const res = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send(
          body,
        );
        expect(res.status, JSON.stringify(body)).toBe(400);
      }

      const after = await EnquiryModel.findById(id).lean();
      expect(after?.email).toBe(SUBMISSION.email);
      expect(after?.message).toBe(SUBMISSION.message);
    });
  });

  // --------------------------------------------------------- analytics

  describe('Enquiry analytics', () => {
    it('counts overdue, scheduled and unassigned enquiries from the database', async () => {
      await EnquiryModel.create([
        {
          ...SUBMISSION,
          status: 'open',
          priority: 'normal',
          followUpAt: new Date(Date.now() - 86_400_000),
        },
        {
          ...SUBMISSION,
          email: 'b@example.com',
          status: 'open',
          priority: 'normal',
          followUpAt: new Date(Date.now() + 86_400_000),
        },
        { ...SUBMISSION, email: 'c@example.com', status: 'resolved', priority: 'normal' },
      ]);

      const res = await authed(agent, 'get', '/api/v1/admin/enquiries/analytics', superAdmin);
      expect(res.status).toBe(200);
      const a = (
        res.body as {
          data: {
            analytics: {
              overdue: number;
              scheduledFollowUps: number;
              unassigned: number;
              email: { configured: boolean; sent: number; suppressed: number };
            };
          };
        }
      ).data.analytics;

      expect(a.overdue).toBe(1);
      expect(a.scheduledFollowUps).toBe(1);
      // Two open enquiries, neither assigned; the resolved one is not counted.
      expect(a.unassigned).toBe(2);
      // No Resend key in the test environment: stated rather than implied.
      expect(a.email.configured).toBe(false);
    });

    it('refuses analytics to a member', async () => {
      await seedUser({ email: 'member@gymmy.test', name: 'Mia Member' });
      const mia = await login(agent, 'member@gymmy.test');
      const res = await authed(agent, 'get', '/api/v1/admin/enquiries/analytics', mia);
      expect(res.status).toBe(403);
    });
  });
});
