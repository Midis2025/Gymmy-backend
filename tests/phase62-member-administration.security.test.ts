import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '@/lib/config/env';
import { AuditLogModel } from '@/models/audit-log.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import type {
  VerificationIssueResult,
  VerificationIssuer,
} from '@/services/verification-oversight.service';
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
  accessToken: string;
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
    accessToken: access,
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

/** Records what was asked of it, so the oversight path can be tested with no mailer. */
class MockVerificationIssuer implements VerificationIssuer {
  readonly calls: string[] = [];

  constructor(private readonly result: VerificationIssueResult) {}

  async issueForUser(userId: Types.ObjectId): Promise<VerificationIssueResult> {
    this.calls.push(userId.toString());
    return this.result;
  }
}

describe('Phase 6.2 — member administration security & integration', () => {
  let env: AppEnv;
  let agent: RouteAgent;
  let issuer: MockVerificationIssuer;
  let superAdmin: Session;
  let memberId: string;
  let adminId: string;

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    env = ctx.env;
  }, 120_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
    issuer = new MockVerificationIssuer({
      delivered: false,
      channel: 'unconfigured',
      reason: 'No email provider is configured in this environment.',
      expiresAt: null,
    });
    agent = createAgent({ env, verificationIssuer: issuer });
    await seedUser({ email: 'root@gymmy.test', name: 'Root Admin', role: 'super_admin' });
    const staff = await seedUser({ email: 'staff@gymmy.test', name: 'Staff Admin', role: 'admin' });
    adminId = staff._id.toString();
    const member = await seedUser({ email: 'member@gymmy.test', name: 'Mia Member' });
    memberId = member._id.toString();
    superAdmin = await login(agent, 'root@gymmy.test');
  });

  // ------------------------------------------------------- twelve tabs

  describe('Twelve member-detail sections', () => {
    it('serves every section from persisted data in one profile payload', async () => {
      const res = await authed(agent, 'get', `/api/v1/admin/members/${memberId}`, superAdmin);
      expect(res.status).toBe(200);
      const member = (res.body as { data: { member: Record<string, unknown> } }).data.member;

      // Overview, Personal Profile, Registration & Verification, Services,
      // Programme Enrolments, Nutrition Access, Subscription & Membership,
      // Payment History, Workout & Progress, Account & Security, Notes.
      for (const key of [
        'account',
        'verification',
        'entitlement',
        'membership',
        'programs',
        'nutrition',
        'payments',
        'workouts',
        'security',
        'notesCount',
      ]) {
        expect(member, key).toHaveProperty(key);
      }
    });

    it('serves the paged sections each from its own endpoint', async () => {
      // Activity History and Administrative Notes are paged rather than
      // embedded, so a member with a long history never loads at once.
      for (const seg of [
        'enrollments',
        'subscriptions',
        'payments',
        'workouts',
        'services',
        'activity',
        'audit-logs',
        'notes',
      ]) {
        const res = await authed(
          agent,
          'get',
          `/api/v1/admin/members/${memberId}/${seg}`,
          superAdmin,
        );
        expect(res.status, seg).toBe(200);
      }
    });

    it('labels untracked facts rather than reporting a plausible zero', async () => {
      const res = await authed(agent, 'get', `/api/v1/admin/members/${memberId}`, superAdmin);
      const member = (
        res.body as {
          data: {
            member: {
              verification: { registrationSource: null; registrationSourceTracked: boolean };
              nutrition: { accessEventsTracked: boolean };
              security: { lastLoginAt: string | null; lastLoginTracked: boolean };
            };
          };
        }
      ).data.member;

      expect(member.verification.registrationSourceTracked).toBe(false);
      expect(member.verification.registrationSource).toBeNull();
      // Entitlement to nutrition is stored; whether a guide was read is not.
      expect(member.nutrition.accessEventsTracked).toBe(false);
      expect(member.security.lastLoginTracked).toBe(false);
      expect(member.security.lastLoginAt).toBeNull();
    });

    it('never exposes a token hash, verification token or password hash', async () => {
      const res = await authed(agent, 'get', `/api/v1/admin/members/${memberId}`, superAdmin);
      const serialized = JSON.stringify(res.body);
      for (const secret of [
        'passwordHash',
        'argon2',
        'emailVerificationTokenHash',
        'passwordResetTokenHash',
        'refreshTokenHash',
        'pendingEmailTokenHash',
      ]) {
        expect(serialized, secret).not.toContain(secret);
      }
    });

    it('returns 404 for an administrator routed through the member surface', async () => {
      const res = await authed(agent, 'get', `/api/v1/admin/members/${adminId}`, superAdmin);
      expect(res.status).toBe(404);
      expect((res.body as { error: { code: string } }).error.code).toBe('MEMBER_NOT_FOUND');
    });
  });

  // -------------------------------------------------------------- RBAC

  describe('Server-authoritative RBAC', () => {
    it('refuses the member surface to a regular admin on every endpoint', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      const endpoints = [
        '/api/v1/admin/members',
        '/api/v1/admin/members/analytics/overview',
        `/api/v1/admin/members/${memberId}`,
        `/api/v1/admin/members/${memberId}/enrollments`,
        `/api/v1/admin/members/${memberId}/subscriptions`,
        `/api/v1/admin/members/${memberId}/payments`,
        `/api/v1/admin/members/${memberId}/workouts`,
        `/api/v1/admin/members/${memberId}/services`,
        `/api/v1/admin/members/${memberId}/activity`,
        `/api/v1/admin/members/${memberId}/audit-logs`,
        `/api/v1/admin/members/${memberId}/notes`,
      ];
      for (const url of endpoints) {
        const res = await authed(agent, 'get', url, staff);
        expect(res.status, url).toBe(403);
      }
    });

    it('refuses status changes and verification resends to a regular admin', async () => {
      const staff = await login(agent, 'staff@gymmy.test');
      const statusRes = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${memberId}/status`,
        staff,
      ).send({ accountStatus: 'suspended' });
      expect(statusRes.status).toBe(403);

      const verifyRes = await authed(
        agent,
        'post',
        `/api/v1/admin/members/${memberId}/resend-verification`,
        staff,
      ).send({});
      expect(verifyRes.status).toBe(403);

      const after = await UserModel.findById(memberId).lean();
      expect(after?.accountStatus).toBe('active');
      expect(issuer.calls).toHaveLength(0);
    });

    it('refuses a member access to another member record', async () => {
      const other = await seedUser({ email: 'other@gymmy.test', name: 'Otto Other' });
      const mia = await login(agent, 'member@gymmy.test');
      const res = await authed(agent, 'get', `/api/v1/admin/members/${other._id.toString()}`, mia);
      expect(res.status).toBe(403);
    });
  });

  // ------------------------------------------------- protected fields

  describe('Identity and financial fields are protected', () => {
    it('refuses every attempt to change role, status or verification via the profile route', async () => {
      const forbidden = [
        { role: 'super_admin' },
        { accountStatus: 'active' },
        { emailVerified: true },
        { email: 'hijacked@gymmy.test' },
        { passwordHash: 'x' },
        { tokenVersion: 99 },
        { isTestData: true },
        { testDataBatchId: 'forged' },
      ];
      for (const body of forbidden) {
        const res = await authed(
          agent,
          'patch',
          `/api/v1/admin/members/${memberId}`,
          superAdmin,
        ).send(body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }

      const after = await UserModel.findById(memberId).lean();
      expect(after?.role).toBe('member');
      expect(after?.email).toBe('member@gymmy.test');
      expect(after?.isTestData).toBe(false);
    });

    it('permits only the four profile fields it declares', async () => {
      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${memberId}`,
        superAdmin,
      ).send({
        name: 'Mia Renamed',
        fitnessLevel: 'Advanced',
        preferredEnvironment: 'Home',
        weeklyGoalSessions: 5,
      });
      expect(res.status).toBe(200);
      const after = await UserModel.findById(memberId).lean();
      expect(after?.name).toBe('Mia Renamed');
      expect(after?.fitnessLevel).toBe('Advanced');
    });
  });

  // -------------------------------------------- suspension & oversight

  describe('Suspension, reactivation and verification oversight', () => {
    it('suspends a member, revoking every session and invalidating live tokens', async () => {
      const mia = await login(agent, 'member@gymmy.test');

      // The member's token works before suspension.
      const before = await agent
        .get('/api/v1/auth/me')
        .set('Cookie', `gymmy_access=${mia.accessToken}`);
      expect(before.status).toBe(200);

      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${memberId}/status`,
        superAdmin,
      ).send({ accountStatus: 'suspended', reason: 'Payment dispute under review' });
      expect(res.status).toBe(200);

      const after = await UserModel.findById(memberId).lean();
      expect(after?.accountStatus).toBe('suspended');
      // Token version bumped: an access token already issued is now stale.
      expect(after?.tokenVersion).toBeGreaterThan(0);

      const liveSessions = await SessionModel.countDocuments({
        userId: new Types.ObjectId(memberId),
        revokedAt: null,
      });
      expect(liveSessions).toBe(0);

      // The pipeline recognises the token but refuses the suspended account,
      // which is a more specific answer than a bare 401 and still a refusal.
      const afterSuspend = await agent
        .get('/api/v1/auth/me')
        .set('Cookie', `gymmy_access=${mia.accessToken}`);
      expect(afterSuspend.status).toBe(403);
      expect((afterSuspend.body as { error: { code: string } }).error.code).toBe(
        'ACCOUNT_SUSPENDED',
      );
    });

    it('reactivates a suspended member', async () => {
      await authed(agent, 'patch', `/api/v1/admin/members/${memberId}/status`, superAdmin).send({
        accountStatus: 'suspended',
      });

      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${memberId}/status`,
        superAdmin,
      ).send({ accountStatus: 'active' });
      expect(res.status).toBe(200);

      const after = await UserModel.findById(memberId).lean();
      expect(after?.accountStatus).toBe('active');
    });

    it('refuses to reactivate an account that never verified its email', async () => {
      const pending = await seedUser({
        email: 'pending@gymmy.test',
        name: 'Pat Pending',
        emailVerified: false,
        accountStatus: 'pending_verification',
      });

      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${pending._id.toString()}/status`,
        superAdmin,
      ).send({ accountStatus: 'active' });
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('EMAIL_NOT_VERIFIED');

      const after = await UserModel.findById(pending._id).lean();
      expect(after?.accountStatus).toBe('pending_verification');
    });

    it('rejects a status value outside suspended and active', async () => {
      for (const accountStatus of ['deleted', 'pending_verification', 'banned']) {
        const res = await authed(
          agent,
          'patch',
          `/api/v1/admin/members/${memberId}/status`,
          superAdmin,
        ).send({ accountStatus });
        expect(res.status, accountStatus).toBe(400);
      }
    });

    it('refuses to change the status of an administrator through the member route', async () => {
      const res = await authed(
        agent,
        'patch',
        `/api/v1/admin/members/${adminId}/status`,
        superAdmin,
      ).send({ accountStatus: 'suspended' });
      expect(res.status).toBe(404);

      const after = await UserModel.findById(adminId).lean();
      expect(after?.accountStatus).toBe('active');
    });

    it('records a suspension in the audit log with both statuses and the reason', async () => {
      await authed(agent, 'patch', `/api/v1/admin/members/${memberId}/status`, superAdmin).send({
        accountStatus: 'suspended',
        reason: 'Chargeback investigation',
      });

      const entry = await AuditLogModel.findOne({ action: 'ADMIN_MEMBER_SUSPENDED' }).lean();
      expect(entry).toBeTruthy();
      expect(entry?.actorUserId?.toString()).toBe(superAdmin.userId);
      expect(entry?.metadata).toMatchObject({
        previousStatus: 'active',
        newStatus: 'suspended',
        reason: 'Chargeback investigation',
      });
    });

    it('re-sends verification without being able to mark the address verified', async () => {
      const pending = await seedUser({
        email: 'pending2@gymmy.test',
        name: 'Pat Pending',
        emailVerified: false,
        accountStatus: 'pending_verification',
      });

      const res = await authed(
        agent,
        'post',
        `/api/v1/admin/members/${pending._id.toString()}/resend-verification`,
        superAdmin,
      ).send({});
      expect(res.status).toBe(200);

      // Reports honestly that nothing was delivered.
      const data = res.body as { data: { delivered: boolean; reason: string | null } };
      expect(data.data.delivered).toBe(false);
      expect(data.data.reason).toContain('No email provider');

      expect(issuer.calls).toEqual([pending._id.toString()]);

      // The address is still unverified: only the member can change that.
      const after = await UserModel.findById(pending._id).lean();
      expect(after?.emailVerified).toBe(false);
      expect(after?.accountStatus).toBe('pending_verification');
    });

    it('refuses to re-send verification to an already verified member', async () => {
      const res = await authed(
        agent,
        'post',
        `/api/v1/admin/members/${memberId}/resend-verification`,
        superAdmin,
      ).send({});
      expect(res.status).toBe(409);
      expect((res.body as { error: { code: string } }).error.code).toBe('EMAIL_ALREADY_VERIFIED');
      expect(issuer.calls).toHaveLength(0);
    });

    it('requires a CSRF token for every member write', async () => {
      const noCsrf = await agent
        .patch(`/api/v1/admin/members/${memberId}/status`)
        .set('Cookie', superAdmin.cookieHeader)
        .send({ accountStatus: 'suspended' });
      expect(noCsrf.status).toBe(403);

      const after = await UserModel.findById(memberId).lean();
      expect(after?.accountStatus).toBe('active');
    });
  });

  // --------------------------------------------------------- analytics

  describe('Analytics come from the database', () => {
    it('counts members by status and verification from stored documents', async () => {
      await seedUser({
        email: 'susp@gymmy.test',
        name: 'Sam Suspended',
        accountStatus: 'suspended',
      });
      await seedUser({
        email: 'pend@gymmy.test',
        name: 'Pat Pending',
        emailVerified: false,
        accountStatus: 'pending_verification',
      });

      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/members/analytics/overview',
        superAdmin,
      );
      expect(res.status).toBe(200);
      const a = (
        res.body as {
          data: {
            analytics: {
              members: {
                total: number;
                active: number;
                suspended: number;
                pendingVerification: number;
                verified: number;
              };
            };
          };
        }
      ).data.analytics;

      // Three members: Mia (active, verified), Sam (suspended), Pat (pending).
      expect(a.members.total).toBe(3);
      expect(a.members.active).toBe(1);
      expect(a.members.suspended).toBe(1);
      expect(a.members.pendingVerification).toBe(1);
      expect(a.members.verified).toBe(2);
    });

    it('reflects a suspension immediately in the analytics counts', async () => {
      await authed(agent, 'patch', `/api/v1/admin/members/${memberId}/status`, superAdmin).send({
        accountStatus: 'suspended',
      });

      const res = await authed(
        agent,
        'get',
        '/api/v1/admin/members/analytics/overview',
        superAdmin,
      );
      const a = (
        res.body as { data: { analytics: { members: { active: number; suspended: number } } } }
      ).data.analytics;
      expect(a.members.active).toBe(0);
      expect(a.members.suspended).toBe(1);
    });
  });
});
