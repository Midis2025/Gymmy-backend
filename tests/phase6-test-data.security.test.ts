import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { TEST_DATA_BATCH_ID } from '@/lib/testdata/marker';
import { seedTestData, SYNTHETIC_MEMBERS } from '@/lib/testdata/seed';
import { AdminNoteModel } from '@/models/admin-note.model';
import { AuditLogModel } from '@/models/audit-log.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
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

async function seedPublishedProgramme(slug: string) {
  return ProgramModel.create({
    slug,
    title: 'Foundation Strength',
    summary: 'A structured strength programme used by the synthetic fixture.',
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
  });
}

interface SummaryBody {
  data: {
    summary: {
      totalTestUsers: number;
      totalTestRecords: number;
      recordsByCollection: Record<string, number>;
      batches: { batchId: string | null; users: number }[];
    };
  };
}

interface PreviewBody {
  data: {
    preview: {
      userCount: number;
      totalRecords: number;
      recordsByCollection: Record<string, number>;
      refusals: { reason: string; count: number }[];
    };
  };
}

interface ResultBody {
  data: {
    result: {
      deletedUserCount: number;
      deletedRecordCount: number;
      completed: boolean;
      refusals: { reason: string; count: number }[];
    };
  };
}

describe('Phase 6 — synthetic test data, marking and safe deletion', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let superAdmin: Session;
  let genuineMemberId: string;

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    env = ctx.env;
  }, 180_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
    agent = createAgent({ env });
    await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
    await seedUser({ email: 'staff@gymmy.test', name: 'Staff Admin', role: 'admin' });
    const genuine = await seedUser({ email: 'genuine@gymmy.test', name: 'Genuine Member' });
    genuineMemberId = genuine._id.toString();
    superAdmin = await login(agent, 'root@gymmy.test');
  }, 120_000);

  // ------------------------------------------------------------- the marker

  describe('The marker is server-controlled', () => {
    it('is absent on an account created through registration', async () => {
      const csrfRes = await agent.get('/api/v1/auth/csrf');
      const csrf = csrfRes.cookies.gymmy_csrf ?? '';
      const res = await agent
        .post('/api/v1/auth/register')
        .set('Cookie', `gymmy_csrf=${csrf}`)
        .set('X-CSRF-Token', csrf)
        .send({
          name: 'Ordinary Registrant',
          email: 'ordinary@gymmy.test',
          password: 'OrdinaryPass!2026',
          confirmPassword: 'OrdinaryPass!2026',
        });
      expect([200, 201]).toContain(res.status);

      const created = await UserModel.findOne({ email: 'ordinary@gymmy.test' }).lean<{
        isTestData: boolean;
        testDataBatchId: string | null;
      }>();
      expect(created?.isTestData).toBe(false);
      expect(created?.testDataBatchId).toBeNull();
    });

    it('is refused when a registration tries to set it', async () => {
      const csrfRes = await agent.get('/api/v1/auth/csrf');
      const csrf = csrfRes.cookies.gymmy_csrf ?? '';
      const res = await agent
        .post('/api/v1/auth/register')
        .set('Cookie', `gymmy_csrf=${csrf}`)
        .set('X-CSRF-Token', csrf)
        .send({
          name: 'Sneaky Registrant',
          email: 'sneaky@gymmy.test',
          password: 'SneakyPass!2026',
          confirmPassword: 'SneakyPass!2026',
          isTestData: true,
          testDataBatchId: TEST_DATA_BATCH_ID,
        });

      // Either the strict schema rejects the extra keys outright, or the
      // account is created without them. Both are safe; what must never
      // happen is an account that carries the marker.
      const created = await UserModel.findOne({ email: 'sneaky@gymmy.test' }).lean<{
        isTestData: boolean;
      }>();
      if (created) expect(created.isTestData).toBe(false);
      else expect(res.status).toBe(400);
    });

    it('cannot be granted to a genuine account by a later update', async () => {
      // Mongoose rejects a write to an immutable path under strict: 'throw',
      // which is the backstop behind the validation schemas.
      await UserModel.updateOne(
        { _id: new Types.ObjectId(genuineMemberId) },
        { $set: { isTestData: true } },
      ).catch(() => undefined);

      const after = await UserModel.findById(genuineMemberId).lean<{ isTestData: boolean }>();
      expect(after?.isTestData).toBe(false);
    });

    it('cannot be cleared from a synthetic account by a later update', async () => {
      const synthetic = await UserModel.create({
        name: 'Synthetic Member',
        email: 'syn@synthetic.test',
        passwordHash: 'x'.repeat(40),
        role: 'member',
        isTestData: true,
        testDataBatchId: TEST_DATA_BATCH_ID,
        testDataCategory: 'member',
      });

      await UserModel.updateOne({ _id: synthetic._id }, { $set: { isTestData: false } }).catch(
        () => undefined,
      );

      const after = await UserModel.findById(synthetic._id).lean<{ isTestData: boolean }>();
      expect(after?.isTestData).toBe(true);
    });
  });

  // ------------------------------------------------------------- the seed

  describe('The development seed', () => {
    it('creates the defined set of synthetic members with their records', async () => {
      await seedPublishedProgramme('foundation-strength');
      await MembershipPlanModel.create({
        code: 'monthly',
        name: 'Monthly',
        description: 'Monthly access for the synthetic fixture.',
        amountPaise: 39_900,
        intervalMonths: 1,
        trialDays: 7,
        status: 'active',
        sortOrder: 1,
      });

      const summary = await seedTestData();

      expect(summary.members.created).toBe(SYNTHETIC_MEMBERS.length);
      expect(summary.members.existing).toBe(0);
      expect(summary.batchId).toBe(TEST_DATA_BATCH_ID);
      expect(summary.records.workoutLogs).toBeGreaterThan(0);
      expect(summary.records.subscriptions).toBeGreaterThan(0);
      expect(summary.records.payments).toBeGreaterThan(0);
      expect(summary.records.enquiries).toBeGreaterThan(0);
      expect(summary.records.enrollments).toBeGreaterThan(0);
      expect(summary.records.trials).toBeGreaterThan(0);
      expect(summary.records.adminNotes).toBeGreaterThan(0);

      // Every synthetic member is on the reserved .test domain, so no address
      // here can ever resolve or receive mail.
      const emails = await UserModel.find({ isTestData: true }).distinct('email');
      for (const email of emails) {
        expect(String(email).endsWith('@synthetic.test')).toBe(true);
      }
    }, 120_000);

    it('creates no Super Admin and no administrator', async () => {
      await seedTestData();
      expect(await UserModel.countDocuments({ isTestData: true, role: 'super_admin' })).toBe(0);
      expect(await UserModel.countDocuments({ isTestData: true, role: 'admin' })).toBe(0);
      // The one genuine Super Admin is still the only one.
      expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
    }, 120_000);

    it('is safe to run twice and creates no duplicates', async () => {
      await seedPublishedProgramme('foundation-strength');
      const first = await seedTestData();
      const usersAfterFirst = await UserModel.countDocuments({ isTestData: true });
      const logsAfterFirst = await WorkoutLogModel.countDocuments({ isTestData: true });

      const second = await seedTestData();

      expect(second.members.created).toBe(0);
      expect(second.members.existing).toBe(first.members.created);
      expect(await UserModel.countDocuments({ isTestData: true })).toBe(usersAfterFirst);
      expect(await WorkoutLogModel.countDocuments({ isTestData: true })).toBe(logsAfterFirst);
    }, 180_000);

    it('never relabels a genuine account that holds a fixture address', async () => {
      // Someone could genuinely register one of the fixture addresses.
      await seedUser({ email: 'aarav.beginner@synthetic.test', name: 'Real Aarav' });

      const summary = await seedTestData();

      const user = await UserModel.findOne({ email: 'aarav.beginner@synthetic.test' }).lean<{
        name: string;
        isTestData: boolean;
      }>();
      expect(user?.isTestData).toBe(false);
      expect(user?.name).toBe('Real Aarav');
      expect(summary.notes.some((n) => n.startsWith('SKIPPED_GENUINE_ACCOUNT'))).toBe(true);
    }, 120_000);
  });

  // ------------------------------------------------------------- access

  describe('Test-data API authorization', () => {
    it('refuses a regular administrator on every endpoint with 403', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      expect((await authed(agent, 'get', '/api/v1/admin/test-data', staff)).status).toBe(403);
      expect((await authed(agent, 'get', '/api/v1/admin/test-data/users', staff)).status).toBe(403);
      expect(
        (await authed(agent, 'post', '/api/v1/admin/test-data/preview', staff).send({ all: true }))
          .status,
      ).toBe(403);
      expect(
        (
          await authed(agent, 'post', '/api/v1/admin/test-data/delete', staff).send({
            all: true,
            confirm: 'DELETE TEST DATA',
          })
        ).status,
      ).toBe(403);
    });

    it('refuses a member with 403', async () => {
      const member = await login(agent, 'genuine@gymmy.test');
      expect((await authed(agent, 'get', '/api/v1/admin/test-data', member)).status).toBe(403);
    });

    it('refuses an unauthenticated caller', async () => {
      expect((await agent.get('/api/v1/admin/test-data')).status).toBe(401);
    });

    it('refuses a deletion without a CSRF token', async () => {
      await seedTestData();
      const res = await agent
        .post('/api/v1/admin/test-data/delete')
        .set('Cookie', superAdmin.cookieHeader)
        .send({ all: true, confirm: 'DELETE TEST DATA' });
      expect(res.status).toBe(403);
      expect(await UserModel.countDocuments({ isTestData: true })).toBe(SYNTHETIC_MEMBERS.length);
    }, 120_000);
  });

  // ------------------------------------------------------------- reading

  describe('Reading the synthetic set', () => {
    beforeEach(async () => {
      await seedPublishedProgramme('foundation-strength');
      await seedTestData();
    }, 120_000);

    it('summarises members and records by collection', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/test-data', superAdmin);
      expect(res.status).toBe(200);
      const summary = (res.body as unknown as SummaryBody).data.summary;

      expect(summary.totalTestUsers).toBe(SYNTHETIC_MEMBERS.length);
      expect(summary.recordsByCollection.users).toBe(SYNTHETIC_MEMBERS.length);
      expect(summary.totalTestRecords).toBeGreaterThan(SYNTHETIC_MEMBERS.length);
      expect(summary.batches.some((b) => b.batchId === TEST_DATA_BATCH_ID)).toBe(true);
    });

    it('lists synthetic members only, each labelled as test data', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/test-data/users', superAdmin);
      expect(res.status).toBe(200);
      const users = (res.body as { data: { users: { email: string; isTestData: boolean }[] } }).data
        .users;

      expect(users.length).toBeGreaterThan(0);
      for (const user of users) {
        expect(user.isTestData).toBe(true);
        expect(user.email.endsWith('@synthetic.test')).toBe(true);
      }
      // The genuine member never appears here.
      expect(res.text).not.toContain('genuine@gymmy.test');
    });

    it('marks every synthetic member in the genuine member directory', async () => {
      const res = await authed(agent, 'get', '/api/v1/admin/members?limit=100', superAdmin);
      expect(res.status).toBe(200);
      const members = (res.body as { data: { members: { email: string; isTestData: boolean }[] } })
        .data.members;

      // Synthetic members are real rows and do appear, but each one carries the
      // marker, so the directory can show them as synthetic rather than leaving
      // an administrator to guess from the address.
      const synthetic = members.filter((m) => m.email.endsWith('@synthetic.test'));
      expect(synthetic.length).toBeGreaterThan(0);
      for (const member of synthetic) expect(member.isTestData).toBe(true);

      const genuine = members.find((m) => m.email === 'genuine@gymmy.test');
      expect(genuine?.isTestData).toBe(false);
    });
  });

  // ------------------------------------------------------------- deletion

  describe('Safe deletion', () => {
    let syntheticIds: string[];

    beforeEach(async () => {
      await seedPublishedProgramme('foundation-strength');
      await MembershipPlanModel.create({
        code: 'monthly',
        name: 'Monthly',
        description: 'Monthly access for the synthetic fixture.',
        amountPaise: 39_900,
        intervalMonths: 1,
        trialDays: 7,
        status: 'active',
        sortOrder: 1,
      });
      await seedTestData();
      const users = await UserModel.find({ isTestData: true })
        .select({ _id: 1 })
        .lean<{ _id: Types.ObjectId }[]>();
      syntheticIds = users.map((u) => u._id.toString());
    }, 180_000);

    it('previews exactly what a deletion would remove', async () => {
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/preview', superAdmin).send({
        userIds: [syntheticIds[0] ?? ''],
      });
      expect(res.status).toBe(200);
      const preview = (res.body as unknown as PreviewBody).data.preview;
      expect(preview.userCount).toBe(1);
      expect(preview.refusals).toEqual([]);
      expect(Object.keys(preview.recordsByCollection).length).toBeGreaterThan(0);
    });

    it('deletes one synthetic member and the records they own', async () => {
      const target = new Types.ObjectId(syntheticIds[0]);
      const ownedBefore = await WorkoutLogModel.countDocuments({ userId: target });

      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [target.toString()],
        confirm: 'DELETE TEST DATA',
      });
      expect(res.status).toBe(200);
      const result = (res.body as unknown as ResultBody).data.result;
      expect(result.deletedUserCount).toBe(1);
      expect(result.completed).toBe(true);

      expect(await UserModel.countDocuments({ _id: target })).toBe(0);
      expect(await WorkoutLogModel.countDocuments({ userId: target })).toBe(0);
      if (ownedBefore > 0) expect(result.deletedRecordCount).toBeGreaterThan(0);

      // Everyone else is untouched.
      expect(await UserModel.countDocuments({ isTestData: true })).toBe(syntheticIds.length - 1);
    });

    it('deletes a selected batch of synthetic members', async () => {
      const targets = syntheticIds.slice(0, 5);
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: targets,
        confirm: 'DELETE TEST DATA',
      });
      expect(res.status).toBe(200);
      expect((res.body as unknown as ResultBody).data.result.deletedUserCount).toBe(5);
      expect(await UserModel.countDocuments({ isTestData: true })).toBe(syntheticIds.length - 5);
    });

    it('deletes every synthetic record and leaves no orphans', async () => {
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        all: true,
        confirm: 'DELETE TEST DATA',
      });
      expect(res.status).toBe(200);

      // The union of eight model types has no single filter type, so each is
      // counted through its own collection handle.
      const models = [
        UserModel,
        WorkoutLogModel,
        ProgramEnrollmentModel,
        SubscriptionModel,
        PaymentModel,
        TrialConsumptionModel,
        EnquiryModel,
        AdminNoteModel,
      ];
      for (const model of models) {
        expect(
          await model.collection.countDocuments({ isTestData: true }),
          `${model.modelName} must have no synthetic records left`,
        ).toBe(0);
      }
    });

    it('leaves shared catalogue data completely intact', async () => {
      await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        all: true,
        confirm: 'DELETE TEST DATA',
      });

      // Synthetic members referred to these; a reference is not ownership.
      expect(await MembershipPlanModel.countDocuments({})).toBe(1);
      expect(await ProgramModel.countDocuments({ status: 'published' })).toBe(1);
    });

    it('leaves every genuine account intact', async () => {
      await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        all: true,
        confirm: 'DELETE TEST DATA',
      });

      expect(await UserModel.countDocuments({ email: 'genuine@gymmy.test' })).toBe(1);
      expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
      expect(await UserModel.countDocuments({ role: 'admin' })).toBe(1);
    });

    it('refuses a genuine member id and changes nothing', async () => {
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [genuineMemberId],
        confirm: 'DELETE TEST DATA',
      });
      expect(res.status).toBe(200);
      const result = (res.body as unknown as ResultBody).data.result;
      expect(result.deletedUserCount).toBe(0);
      expect(result.refusals[0]?.count).toBe(1);
      expect(result.refusals[0]?.reason).toContain('NOT_A_SYNTHETIC_MEMBER');

      expect(await UserModel.countDocuments({ _id: new Types.ObjectId(genuineMemberId) })).toBe(1);
    });

    it('deletes only the synthetic ids from a mixed request', async () => {
      const mixed = [genuineMemberId, syntheticIds[0] ?? ''];
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: mixed,
        confirm: 'DELETE TEST DATA',
      });
      const result = (res.body as unknown as ResultBody).data.result;
      expect(result.deletedUserCount).toBe(1);
      expect(result.refusals[0]?.count).toBe(1);
      expect(await UserModel.countDocuments({ _id: new Types.ObjectId(genuineMemberId) })).toBe(1);
    });

    it('cannot reach the Super Admin, even by naming them directly', async () => {
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [superAdmin.userId],
        confirm: 'DELETE TEST DATA',
      });
      expect((res.body as unknown as ResultBody).data.result.deletedUserCount).toBe(0);
      expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
    });

    it('cannot reach a synthetic administrator account', async () => {
      // Even a record that carries the marker is out of reach unless it is a
      // member: the selector demands role: 'member'.
      const syntheticAdmin = await UserModel.create({
        name: 'Synthetic Admin',
        email: 'synthetic.admin@synthetic.test',
        passwordHash: 'x'.repeat(40),
        role: 'admin',
        isTestData: true,
        testDataBatchId: TEST_DATA_BATCH_ID,
        testDataCategory: 'administrator',
      });

      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [syntheticAdmin._id.toString()],
        confirm: 'DELETE TEST DATA',
      });
      expect((res.body as unknown as ResultBody).data.result.deletedUserCount).toBe(0);
      expect(await UserModel.countDocuments({ _id: syntheticAdmin._id })).toBe(1);
    });

    it('refuses a deletion without the exact confirmation phrase', async () => {
      for (const body of [
        { all: true },
        { all: true, confirm: 'delete test data' },
        { all: true, confirm: 'yes' },
      ]) {
        const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send(
          body,
        );
        expect(res.status).toBe(400);
      }
      expect(await UserModel.countDocuments({ isTestData: true })).toBe(syntheticIds.length);
    });

    it('refuses a request that names both a selection and all', async () => {
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [syntheticIds[0] ?? ''],
        all: true,
        confirm: 'DELETE TEST DATA',
      });
      expect(res.status).toBe(400);
      expect(await UserModel.countDocuments({ isTestData: true })).toBe(syntheticIds.length);
    });

    it('ignores a client-supplied test-data flag entirely', async () => {
      const res = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [genuineMemberId],
        isTestData: true,
        confirm: 'DELETE TEST DATA',
      });
      // The strict schema has no such field, so the request does not even parse.
      expect(res.status).toBe(400);
      expect(await UserModel.countDocuments({ _id: new Types.ObjectId(genuineMemberId) })).toBe(1);
    });

    it('records the deletion with the acting Super Admin and the counts', async () => {
      await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [syntheticIds[0] ?? ''],
        confirm: 'DELETE TEST DATA',
      });

      const entry = await AuditLogModel.findOne({ action: 'ADMIN_TEST_DATA_DELETED' }).lean<{
        actorUserId: Types.ObjectId;
        metadata: Record<string, unknown>;
      }>();
      expect(entry?.actorUserId.toString()).toBe(superAdmin.userId);
      expect(entry?.metadata.deletedUserCount).toBe(1);
      expect(entry?.metadata.completed).toBe(true);
    });

    it('records a refused deletion too, so a mis-aimed request is never silent', async () => {
      await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [genuineMemberId],
        confirm: 'DELETE TEST DATA',
      });

      const entry = await AuditLogModel.findOne({ action: 'ADMIN_TEST_DATA_DELETED' }).lean<{
        metadata: Record<string, unknown>;
      }>();
      expect(entry?.metadata.refusedCount).toBe(1);
      expect(entry?.metadata.deletedUserCount).toBe(0);
    });

    it('is safe to repeat: a second deletion of the same ids changes nothing', async () => {
      const target = syntheticIds[0] ?? '';
      const first = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send({
        userIds: [target],
        confirm: 'DELETE TEST DATA',
      });
      expect((first.body as unknown as ResultBody).data.result.deletedUserCount).toBe(1);

      const second = await authed(agent, 'post', '/api/v1/admin/test-data/delete', superAdmin).send(
        { userIds: [target], confirm: 'DELETE TEST DATA' },
      );
      expect(second.status).toBe(200);
      expect((second.body as unknown as ResultBody).data.result.deletedUserCount).toBe(0);
    });
  });
});
