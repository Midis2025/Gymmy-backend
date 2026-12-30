import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { AuditLogModel } from '@/models/audit-log.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { UserModel } from '@/models/user.model';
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

function submission(overrides: Record<string, unknown> = {}) {
  return {
    type: 'general',
    name: 'Priya Sharma',
    email: 'priya@example.com',
    subject: 'Question about the gym timings',
    message: 'I would like to know the weekend opening hours before I join.',
    ...overrides,
  };
}

describe('Phase 5.8 — Contact workflows & enquiry security', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let superAdmin: Session;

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
    await seedUser({ email: 'member@gymmy.test', name: 'Mia Member' });
    superAdmin = await login(agent, 'root@gymmy.test');
  });

  // ------------------------------------------------------- public submission

  describe('Public submission', () => {
    it('accepts an anonymous submission and stores it as new', async () => {
      const res = await agent.post('/api/v1/contact').send(submission());
      expect(res.status).toBe(201);
      const receipt = (res.body as { data: { enquiry: { id: string; type: string } } }).data
        .enquiry;
      expect(receipt.type).toBe('general');

      const stored = await EnquiryModel.findById(receipt.id).lean();
      expect(stored?.status).toBe('new');
      expect(stored?.email).toBe('priya@example.com');
      expect(stored?.submittedByUserId).toBeNull();
    });

    it('returns only a receipt — never the administrative record', async () => {
      const res = await agent.post('/api/v1/contact').send(submission());
      const body = res.body as { data: { enquiry: Record<string, unknown> } };
      expect(Object.keys(body.data.enquiry).sort()).toEqual([
        'id',
        'message',
        'receivedAt',
        'type',
      ]);
      const serialised = JSON.stringify(body);
      expect(serialised).not.toContain('internalNotes');
      expect(serialised).not.toContain('spamSignals');
      expect(serialised).not.toContain('submitterIpHash');
    });

    it('rejects malformed input and unknown fields', async () => {
      const badEmail = await agent.post('/api/v1/contact').send(submission({ email: 'not-email' }));
      expect(badEmail.status).toBe(400);

      const shortMessage = await agent.post('/api/v1/contact').send(submission({ message: 'hi' }));
      expect(shortMessage.status).toBe(400);

      const badType = await agent.post('/api/v1/contact').send(submission({ type: 'refund' }));
      expect(badType.status).toBe(400);

      // A crafted field cannot reach the model.
      const smuggled = await agent
        .post('/api/v1/contact')
        .send(submission({ status: 'resolved', priority: 'urgent' }));
      expect(smuggled.status).toBe(400);

      expect(await EnquiryModel.countDocuments({})).toBe(0);
    });

    it('records an authenticated sender without requiring authentication', async () => {
      const member = await login(agent, 'member@gymmy.test');
      const res = await agent
        .post('/api/v1/contact')
        .set('Cookie', member.cookieHeader)
        .send(submission({ email: 'member@gymmy.test', subject: 'Signed-in enquiry' }));
      expect(res.status).toBe(201);

      const stored = await EnquiryModel.findOne({ subject: 'Signed-in enquiry' }).lean();
      expect(stored?.submittedByUserId?.toString()).toBe(member.userId);
    });

    it('stores the submitter IP only as a hash', async () => {
      const res = await agent
        .post('/api/v1/contact')
        .set('X-Forwarded-For', '203.0.113.77')
        .send(submission());
      expect(res.status).toBe(201);

      const stored = await EnquiryModel.findOne({}).lean();
      expect(stored?.submitterIpHash).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(stored)).not.toContain('203.0.113.77');
    });
  });

  // ------------------------------------------------------- spam protection

  describe('Spam protection', () => {
    it('treats a filled honeypot as spam while answering identically', async () => {
      const clean = await agent.post('/api/v1/contact').send(submission());
      const trapped = await agent.post('/api/v1/contact').send(
        submission({
          email: 'bot@example.com',
          subject: 'Cheap deals',
          website: 'http://spam.example',
        }),
      );

      expect(trapped.status).toBe(clean.status);
      const trappedBody = trapped.body as { data: { enquiry: { message: string } } };
      const cleanBody = clean.body as { data: { enquiry: { message: string } } };
      expect(trappedBody.data.enquiry.message).toBe(cleanBody.data.enquiry.message);

      const stored = await EnquiryModel.findOne({ email: 'bot@example.com' }).lean();
      expect(stored?.status).toBe('spam');
      expect(stored?.spamSignals).toContain('honeypot_filled');
    });

    it('flags a repeat of the same subject from the same address', async () => {
      const first = await agent.post('/api/v1/contact').send(submission());
      expect(first.status).toBe(201);
      const second = await agent.post('/api/v1/contact').send(submission());
      expect(second.status).toBe(201);

      const docs = await EnquiryModel.find({}).sort({ createdAt: 1 }).lean();
      expect(docs[0]?.status).toBe('new');
      expect(docs[1]?.status).toBe('spam');
      expect(docs[1]?.spamSignals).toContain('duplicate_submission');
    });

    it('flags a message stuffed with links', async () => {
      const res = await agent.post('/api/v1/contact').send(
        submission({
          email: 'linkbot@example.com',
          message:
            'Visit https://a.example https://b.example https://c.example https://d.example now.',
        }),
      );
      expect(res.status).toBe(201);
      const stored = await EnquiryModel.findOne({ email: 'linkbot@example.com' }).lean();
      expect(stored?.spamSignals).toContain('excessive_links');
      expect(stored?.status).toBe('spam');
    });

    it('rate-limits a burst of submissions from one address', async () => {
      let limited = false;
      for (let i = 0; i < 14; i += 1) {
        const res = await agent
          .post('/api/v1/contact')
          .send(submission({ email: `burst${i}@example.com`, subject: `Burst ${i}` }));
        if (res.status === 429) {
          limited = true;
          break;
        }
      }
      expect(limited).toBe(true);
    });
  });

  // ------------------------------------------------------------ admin access

  describe('Administrative access control', () => {
    it('requires an administrator on every enquiry endpoint', async () => {
      await agent.post('/api/v1/contact').send(submission());
      const enquiry = await EnquiryModel.findOne({}).lean();
      const id = enquiry?._id.toString() ?? '';

      for (const ep of [
        '/api/v1/admin/enquiries',
        '/api/v1/admin/enquiries/analytics',
        `/api/v1/admin/enquiries/${id}`,
      ]) {
        const anon = await agent.get(ep);
        expect([ep, anon.status]).toEqual([ep, 401]);
      }

      const member = await login(agent, 'member@gymmy.test');
      const asMember = await authed(agent, 'get', '/api/v1/admin/enquiries', member);
      expect(asMember.status).toBe(403);

      const memberPatch = await authed(
        agent,
        'patch',
        `/api/v1/admin/enquiries/${id}`,
        member,
      ).send({ status: 'closed' });
      expect(memberPatch.status).toBe(403);
    });

    it('lets a regular admin triage but reserves the spam classification for super_admin', async () => {
      await agent.post('/api/v1/contact').send(submission());
      const enquiry = await EnquiryModel.findOne({}).lean();
      const id = enquiry?._id.toString() ?? '';
      const admin = await login(agent, 'staff@gymmy.test');

      const triaged = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, admin).send({
        status: 'open',
        priority: 'high',
      });
      expect(triaged.status).toBe(200);

      // A complaint cannot be buried by an ordinary admin.
      const buried = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, admin).send({
        status: 'spam',
      });
      expect(buried.status).toBe(403);

      const stillOpen = await EnquiryModel.findById(id).lean();
      expect(stillOpen?.status).toBe('open');

      const bySuper = await authed(
        agent,
        'patch',
        `/api/v1/admin/enquiries/${id}`,
        superAdmin,
      ).send({ status: 'spam' });
      expect(bySuper.status).toBe(200);
    });

    it('refuses an edit to what the submitter actually sent', async () => {
      await agent.post('/api/v1/contact').send(submission());
      const enquiry = await EnquiryModel.findOne({}).lean();
      const id = enquiry?._id.toString() ?? '';

      for (const payload of [
        { name: 'Rewritten Name' },
        { email: 'rewritten@example.com' },
        { message: 'A different message entirely.' },
        { subject: 'A different subject' },
        { type: 'support' },
        { spamSignals: [] },
        { internalNotes: [] },
      ]) {
        const res = await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send(
          payload,
        );
        expect([Object.keys(payload)[0], res.status]).toEqual([Object.keys(payload)[0], 400]);
      }

      const unchanged = await EnquiryModel.findById(id).lean();
      expect(unchanged?.email).toBe('priya@example.com');
      expect(unchanged?.message).toBe(enquiry?.message);
    });

    it('only assigns an enquiry to an active administrator', async () => {
      await agent.post('/api/v1/contact').send(submission());
      const enquiry = await EnquiryModel.findOne({}).lean();
      const id = enquiry?._id.toString() ?? '';
      const member = await UserModel.findOne({ email: 'member@gymmy.test' }).lean();
      const staff = await UserModel.findOne({ email: 'staff@gymmy.test' }).lean();

      const toMember = await authed(
        agent,
        'patch',
        `/api/v1/admin/enquiries/${id}`,
        superAdmin,
      ).send({ assignedToUserId: member?._id.toString() });
      expect(toMember.status).toBe(400);

      const toUnknown = await authed(
        agent,
        'patch',
        `/api/v1/admin/enquiries/${id}`,
        superAdmin,
      ).send({ assignedToUserId: new Types.ObjectId().toString() });
      expect(toUnknown.status).toBe(400);

      const toStaff = await authed(
        agent,
        'patch',
        `/api/v1/admin/enquiries/${id}`,
        superAdmin,
      ).send({ assignedToUserId: staff?._id.toString() });
      expect(toStaff.status).toBe(200);
    });

    it('returns 400 for a malformed id and 404 for an unknown one', async () => {
      const bad = await authed(agent, 'get', '/api/v1/admin/enquiries/not-an-id', superAdmin);
      expect(bad.status).toBe(400);
      const missing = await authed(
        agent,
        'get',
        `/api/v1/admin/enquiries/${new Types.ObjectId().toString()}`,
        superAdmin,
      );
      expect(missing.status).toBe(404);
    });
  });

  // ------------------------------------------------------------ internal notes

  describe('Internal notes and audit', () => {
    it('keeps internal notes administrative and out of the audit trail', async () => {
      await agent.post('/api/v1/contact').send(submission());
      const enquiry = await EnquiryModel.findOne({}).lean();
      const id = enquiry?._id.toString() ?? '';

      const added = await authed(
        agent,
        'post',
        `/api/v1/admin/enquiries/${id}/notes`,
        superAdmin,
      ).send({ body: 'Caller sounded frustrated; prioritise.' });
      expect(added.status).toBe(201);
      expect(
        (added.body as { data: { enquiry: { internalNotes: unknown[] } } }).data.enquiry
          .internalNotes,
      ).toHaveLength(1);

      const logs = await AuditLogModel.find({ action: 'ADMIN_ENQUIRY_NOTE_ADDED' }).lean();
      expect(logs).toHaveLength(1);
      expect(JSON.stringify(logs)).not.toContain('sounded frustrated');

      // Nothing public exposes the note.
      const member = await login(agent, 'member@gymmy.test');
      const asMember = await authed(agent, 'get', `/api/v1/admin/enquiries/${id}`, member);
      expect(asMember.status).toBe(403);
    });

    it('audits a status change with the transition, not the content', async () => {
      await agent.post('/api/v1/contact').send(submission());
      const enquiry = await EnquiryModel.findOne({}).lean();
      const id = enquiry?._id.toString() ?? '';

      await authed(agent, 'patch', `/api/v1/admin/enquiries/${id}`, superAdmin).send({
        status: 'resolved',
      });

      const log = await AuditLogModel.findOne({ action: 'ADMIN_ENQUIRY_UPDATED' }).lean();
      expect(log?.metadata).toMatchObject({ fromStatus: 'new', toStatus: 'resolved' });
      expect(JSON.stringify(log)).not.toContain('weekend opening hours');

      const resolved = await EnquiryModel.findById(id).lean();
      expect(resolved?.resolvedAt).toBeInstanceOf(Date);
    });
  });

  // -------------------------------------------------------------- analytics

  describe('Analytics', () => {
    it('counts enquiries from the collection', async () => {
      const before = await authed(agent, 'get', '/api/v1/admin/enquiries/analytics', superAdmin);
      expect(before.status).toBe(200);
      const a0 = (before.body as { data: { analytics: unknown } }).data.analytics as {
        tracked: boolean;
        total: number;
        open: number;
      };
      expect(a0).toMatchObject({ tracked: true, total: 0, open: 0 });

      await agent.post('/api/v1/contact').send(submission());
      await agent
        .post('/api/v1/contact')
        .send(
          submission({ email: 'second@example.com', subject: 'Support request', type: 'support' }),
        );

      const after = await authed(agent, 'get', '/api/v1/admin/enquiries/analytics', superAdmin);
      const a1 = (after.body as { data: { analytics: unknown } }).data.analytics as {
        total: number;
        open: number;
        byStatus: Record<string, number>;
        byType: Record<string, number>;
      };
      expect(a1.total).toBe(2);
      expect(a1.open).toBe(2);
      expect(a1.byStatus.new).toBe(2);
      expect(a1.byType.support).toBe(1);
      expect(a1.byType.general).toBe(1);
    });

    it('reports enquiry totals in the member analytics overview', async () => {
      await agent.post('/api/v1/contact').send(submission());
      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/members/analytics/overview',
        superAdmin,
      );
      expect(res.status).toBe(200);
      const analytics = (res.body as { data: { analytics: unknown } }).data.analytics as {
        enquiries: { tracked: boolean; total: number | null; open: number | null };
      };
      expect(analytics.enquiries).toMatchObject({ tracked: true, total: 1, open: 1 });
    });
  });

  describe('Caching', () => {
    it('marks every enquiry response uncacheable', async () => {
      const list = await authed(agent, 'get', '/api/v1/admin/enquiries', superAdmin);
      expect(list.headers['cache-control']).toBe('private, no-store');
      expect(list.headers.vary).toContain('Cookie');

      const submitted = await agent.post('/api/v1/contact').send(submission());
      expect(submitted.headers['cache-control']).toBe('private, no-store');
    });
  });
});
