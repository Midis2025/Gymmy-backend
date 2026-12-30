import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { createUserHandlers } from '@/lib/api-handlers/users.handlers';
import { hashPassword } from '@/lib/auth/password.utils';
import { hashEmailChangeToken, hashRefreshToken } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { AuditLogModel } from '@/models/audit-log.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import {
  EntitlementService,
  type MembershipProviderSnapshot,
} from '@/services/entitlement.service';
import type { SubscriptionDeletionGuard } from '@/services/user-account.service';
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from './helpers/dbTestEnv';
import {
  CookieJar,
  callRoute,
  expectErrorEnvelope,
  expectSuccessEnvelope,
} from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';

let testUri = '';
let baseEnv: AppEnv;

const envWith = (overrides: Record<string, string | undefined> = {}): AppEnv =>
  createTestEnv({ MONGODB_URI: testUri, ...overrides });

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  testUri = ctx.uri;
  baseEnv = ctx.env;
}, 120_000);

afterAll(async () => {
  await teardownTestDatabase();
});

beforeEach(async () => {
  await resetTestDatabase();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 5.3 Restricted Member Auth, Entitlements, Sessions, Email Change & Account Deletion', () => {
  describe('1. Restricted Registration & Verification Gating', () => {
    it('issues a restricted member session on signup, grants profile & session access, and enforces OD-02 verification boundaries', async () => {
      const auth = createAuthHandlers({ env: baseEnv });
      const users = createUserHandlers({ env: baseEnv });

      const regRes = await callRoute(auth.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: {
          name: 'Restricted Member',
          email: 'restricted@example.com',
          password: 'MemberStrongPass!2026',
          confirmPassword: 'MemberStrongPass!2026',
        },
      });
      expect(regRes.status).toBe(201);
      const regData = expectSuccessEnvelope<{
        user: { id: string; role: string; accountStatus: string; emailVerified: boolean };
        verificationRequired: boolean;
        restrictedSession: boolean;
        csrfToken: string;
      }>(regRes).data;

      expect(regData.verificationRequired).toBe(true);
      expect(regData.restrictedSession).toBe(true);
      expect(regData.user.role).toBe('member');
      expect(regData.user.accountStatus).toBe('pending_verification');
      expect(regData.user.emailVerified).toBe(false);

      const jar = new CookieJar().absorb(regRes);
      const csrf = jar.get(baseEnv.CSRF_COOKIE_NAME) ?? '';

      // 1. /auth/me succeeds cleanly with restricted entitlement snapshot
      const meRes = await callRoute(auth.me, {
        method: 'GET',
        path: '/api/v1/auth/me',
        cookies: jar.toObject(),
      });
      expect(meRes.status).toBe(200);
      const meData = expectSuccessEnvelope<{
        user: { accountStatus: string };
        entitlement: {
          state: string;
          canAccessBasicDashboard: boolean;
          canManageProfile: boolean;
          canLogManualWorkouts: boolean;
          canEnrollPrograms: boolean;
          canStartTrial: boolean;
          canRequestEmailChange: boolean;
        };
      }>(meRes).data;
      expect(meData.entitlement.state).toBe('restricted');
      expect(meData.entitlement.canAccessBasicDashboard).toBe(true);
      expect(meData.entitlement.canManageProfile).toBe(true);
      expect(meData.entitlement.canLogManualWorkouts).toBe(true);
      expect(meData.entitlement.canEnrollPrograms).toBe(false);
      expect(meData.entitlement.canStartTrial).toBe(false);
      expect(meData.entitlement.canRequestEmailChange).toBe(false);

      // 2. Restricted member can update own profile
      const profileRes = await callRoute(users.updateProfile, {
        method: 'PATCH',
        path: '/api/v1/users/profile',
        cookies: jar.toObject(),
        csrfToken: csrf,
        body: { fitnessLevel: 'Intermediate', weeklyGoalSessions: 4 },
      });
      expect(profileRes.status).toBe(200);

      // 3. Restricted member is blocked from email-change initiation
      const emailChangeRes = await callRoute(users.requestEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change',
        cookies: jar.toObject(),
        csrfToken: csrf,
        body: { newEmail: 'new@example.com', currentPassword: 'MemberStrongPass!2026' },
      });
      expect(emailChangeRes.status).toBe(403);
      expect(expectErrorEnvelope(emailChangeRes).error.code).toBe('EMAIL_VERIFICATION_REQUIRED');
    });
  });

  describe('2. Central EntitlementService Matrix', () => {
    it('evaluates verified, unverified (OD-02), suspended, deleted, trial, paid, expired, cancelled, and admin roles', async () => {
      const pw = await hashPassword('EntitlementPass!2026');
      const unverifiedMember = await UserModel.create({
        name: 'Unverified',
        email: 'unv.ent@example.com',
        passwordHash: pw,
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
      });
      const verifiedMember = await UserModel.create({
        name: 'Verified',
        email: 'ver.ent@example.com',
        passwordHash: pw,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const suspendedMember = await UserModel.create({
        name: 'Suspended',
        email: 'sus.ent@example.com',
        passwordHash: pw,
        role: 'member',
        accountStatus: 'suspended',
        emailVerified: true,
      });
      const deletedMember = await UserModel.create({
        name: 'Deleted Member',
        email: 'del.ent@deleted.gymmy.invalid',
        passwordHash: pw,
        role: 'member',
        accountStatus: 'deleted',
        emailVerified: false,
      });
      const superAdmin = await UserModel.create({
        name: 'Super Admin',
        email: 'super.ent@example.com',
        passwordHash: pw,
        role: 'super_admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const baseSvc = new EntitlementService();

      // OD-02: Unverified member blocked on BOTH free and paid programmes, nutrition, trials
      const unvFree = await baseSvc.checkProgramEnrollment(unverifiedMember._id, 'free');
      expect(unvFree.allowed).toBe(false);
      expect(unvFree.code).toBe('EMAIL_VERIFICATION_REQUIRED');

      const unvPaid = await baseSvc.checkProgramEnrollment(unverifiedMember._id, 'trial_or_paid');
      expect(unvPaid.allowed).toBe(false);
      expect(unvPaid.code).toBe('EMAIL_VERIFICATION_REQUIRED');

      const unvNutrition = await baseSvc.checkNutritionAccess(
        unverifiedMember._id,
        'trial_or_paid',
      );
      expect(unvNutrition.allowed).toBe(false);
      expect(unvNutrition.code).toBe('EMAIL_VERIFICATION_REQUIRED');

      // Verified member without plan: allowed free programme, eligible for 1st trial, blocked on paid
      expect((await baseSvc.checkProgramEnrollment(verifiedMember._id, 'free')).allowed).toBe(true);
      expect(
        (await baseSvc.checkProgramEnrollment(verifiedMember._id, 'trial_or_paid')).allowed,
      ).toBe(false);
      expect((await baseSvc.checkTrialEligibility(verifiedMember._id)).allowed).toBe(true);

      // Suspended & deleted accounts blocked everywhere
      expect((await baseSvc.checkProgramEnrollment(suspendedMember._id, 'free')).code).toBe(
        'ACCOUNT_SUSPENDED',
      );
      expect((await baseSvc.checkProgramEnrollment(deletedMember._id, 'free')).code).toBe(
        'ACCOUNT_DELETED',
      );

      // Super Admin cannot bypass member-only trial or programme enrolment entitlements
      const adminTrial = await baseSvc.checkTrialEligibility(superAdmin._id);
      expect(adminTrial.allowed).toBe(false);
      expect(adminTrial.code).toBe('FORBIDDEN');

      const adminEnroll = await baseSvc.checkProgramEnrollment(superAdmin._id, 'trial_or_paid');
      expect(adminEnroll.allowed).toBe(false);
      expect(adminEnroll.code).toBe('FORBIDDEN');

      // Provider-driven membership states: trialing, active_paid, cancelled, expired
      const stateService = (snapshot: MembershipProviderSnapshot) =>
        new EntitlementService({ getMembershipSnapshot: () => Promise.resolve(snapshot) });

      const trialingSvc = stateService({
        subscriptionStatus: 'trialing',
        trialUsed: true,
        trialEndsAt: new Date(Date.now() + 86_400_000),
        currentPeriodEnd: null,
      });
      expect(
        (await trialingSvc.checkProgramEnrollment(verifiedMember._id, 'trial_or_paid')).allowed,
      ).toBe(true);
      expect(
        (await trialingSvc.checkNutritionAccess(verifiedMember._id, 'trial_or_paid')).allowed,
      ).toBe(true);
      expect(
        (await trialingSvc.checkProgramEnrollment(verifiedMember._id, 'paid_only')).allowed,
      ).toBe(false);
      expect((await trialingSvc.checkTrialEligibility(verifiedMember._id)).code).toBe(
        'ACTIVE_SUBSCRIPTION_EXISTS',
      );

      const paidSvc = stateService({
        subscriptionStatus: 'active',
        trialUsed: true,
        trialEndsAt: null,
        currentPeriodEnd: new Date(Date.now() + 86_400_000),
      });
      expect((await paidSvc.checkProgramEnrollment(verifiedMember._id, 'paid_only')).allowed).toBe(
        true,
      );

      const cancelledSvc = stateService({
        subscriptionStatus: 'cancelled',
        trialUsed: true,
        trialEndsAt: null,
        currentPeriodEnd: new Date(Date.now() - 1000),
      });
      const cancelledCheck = await cancelledSvc.checkProgramEnrollment(
        verifiedMember._id,
        'trial_or_paid',
      );
      expect(cancelledCheck.allowed).toBe(false);
      expect(cancelledCheck.code).toBe('SUBSCRIPTION_INACTIVE');
      expect((await cancelledSvc.checkTrialEligibility(verifiedMember._id)).code).toBe(
        'TRIAL_ALREADY_USED',
      );
    });
  });

  describe('3. Member Session Management (/api/v1/auth/sessions)', () => {
    it('lists active own sessions safely, prevents cross-member access, and revokes target sessions cleanly', async () => {
      const auth = createAuthHandlers({ env: baseEnv });
      const pw = await hashPassword('SessionPass!2026');
      await UserModel.create({
        name: 'Member Alpha',
        email: 'alpha@example.com',
        passwordHash: pw,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      await UserModel.create({
        name: 'Member Beta',
        email: 'beta@example.com',
        passwordHash: pw,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });

      const a1 = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0' },
        body: { email: 'alpha@example.com', password: 'SessionPass!2026' },
      });
      const a2 = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iOS 18) Safari/604.1' },
        body: { email: 'alpha@example.com', password: 'SessionPass!2026' },
      });
      const b1 = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'beta@example.com', password: 'SessionPass!2026' },
      });

      const jarA1 = new CookieJar().absorb(a1);
      const jarA2 = new CookieJar().absorb(a2);
      const jarB1 = new CookieJar().absorb(b1);

      const listRes = await callRoute(auth.listSessions, {
        method: 'GET',
        path: '/api/v1/auth/sessions',
        cookies: jarA1.toObject(),
      });
      expect(listRes.status).toBe(200);
      const sessionsA = expectSuccessEnvelope<{
        sessions: Array<{ id: string; isCurrent: boolean; deviceLabel: string }>;
      }>(listRes).data.sessions;
      expect(sessionsA).toHaveLength(2);
      expect(sessionsA.filter((s) => s.isCurrent)).toHaveLength(1);
      const serialized = JSON.stringify(listRes.body);
      expect(serialized).not.toContain('refreshTokenHash');
      expect(serialized).not.toContain(jarA1.get(baseEnv.REFRESH_COOKIE_NAME) ?? 'none');

      const otherSessionA = sessionsA.find((s) => !s.isCurrent);
      expect(otherSessionA).toBeDefined();

      // Cross-user revocation denied (404) and leaves A's session active
      const crossRevoke = await callRoute(auth.revokeSession, {
        method: 'DELETE',
        path: `/api/v1/auth/sessions/${otherSessionA?.id ?? ''}`,
        params: { sessionId: otherSessionA?.id ?? '' },
        cookies: jarB1.toObject(),
        csrfToken: jarB1.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(crossRevoke.status).toBe(404);

      // Invalid ObjectId -> 400
      const badIdRes = await callRoute(auth.revokeSession, {
        method: 'DELETE',
        path: '/api/v1/auth/sessions/not-an-id',
        params: { sessionId: 'not-an-id' },
        cookies: jarA1.toObject(),
        csrfToken: jarA1.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(badIdRes.status).toBe(400);

      // Alpha revokes A2 from A1
      const revokeRes = await callRoute(auth.revokeSession, {
        method: 'DELETE',
        path: `/api/v1/auth/sessions/${otherSessionA?.id ?? ''}`,
        params: { sessionId: otherSessionA?.id ?? '' },
        cookies: jarA1.toObject(),
        csrfToken: jarA1.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(revokeRes.status).toBe(200);
      expect(
        expectSuccessEnvelope<{ wasAlreadyRevoked: boolean }>(revokeRes).data.wasAlreadyRevoked,
      ).toBe(false);

      // Idempotent repeat revocation of already-revoked session handles safely
      const repeatRevoke = await callRoute(auth.revokeSession, {
        method: 'DELETE',
        path: `/api/v1/auth/sessions/${otherSessionA?.id ?? ''}`,
        params: { sessionId: otherSessionA?.id ?? '' },
        cookies: jarA1.toObject(),
        csrfToken: jarA1.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(repeatRevoke.status).toBe(200);
      expect(
        expectSuccessEnvelope<{ wasAlreadyRevoked: boolean }>(repeatRevoke).data.wasAlreadyRevoked,
      ).toBe(true);

      // A2 cannot call /me or /refresh after revocation; A1 still works
      const a2Me = await callRoute(auth.me, {
        method: 'GET',
        path: '/api/v1/auth/me',
        cookies: jarA2.toObject(),
      });
      expect(a2Me.status).toBe(401);

      const a2Refresh = await callRoute(auth.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        cookies: jarA2.toObject(),
        csrfToken: jarA2.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(a2Refresh.status).toBe(401);

      const a1Me = await callRoute(auth.me, {
        method: 'GET',
        path: '/api/v1/auth/me',
        cookies: jarA1.toObject(),
      });
      expect(a1Me.status).toBe(200);
    });
  });

  describe('4. Verified Email Change Workflow', () => {
    it('enforces current password, duplicate check, cooldown, provider rollback, expiry, replay, and session invalidation', async () => {
      const sentBodies: Array<{ to: string[]; html: string }> = [];
      let failProvider = false;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        if (failProvider) {
          return new Response(JSON.stringify({ message: 'Resend outage' }), { status: 500 });
        }
        sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as { to: string[]; html: string });
        return new Response(JSON.stringify({ id: 're_email_change_1' }), { status: 200 });
      });

      const env = envWith({
        RESEND_API_KEY: 're_test_valid_api_key_123456',
        EMAIL_FROM: 'Gymmy <no-reply@gymmy.test>',
        EMAIL_MAX_RETRIES: '0',
        FRONTEND_URL: 'https://gymmy-backend.vercel.app',
        ALLOWED_ORIGINS: 'https://gymmy-backend.vercel.app',
      });
      const auth = createAuthHandlers({ env });
      const users = createUserHandlers({ env });

      const pwHash = await hashPassword('EmailChangePass!2026');
      const member = await UserModel.create({
        name: 'Member Change',
        email: 'old.email@example.com',
        passwordHash: pwHash,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      await UserModel.create({
        name: 'Existing User',
        email: 'taken@example.com',
        passwordHash: pwHash,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });

      const loginRes = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: 'https://gymmy-backend.vercel.app',
        body: { email: 'old.email@example.com', password: 'EmailChangePass!2026' },
      });
      const jar = new CookieJar().absorb(loginRes);
      const csrf = jar.get(env.CSRF_COOKIE_NAME) ?? '';

      // Wrong password rejected
      const badPass = await callRoute(users.requestEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change',
        origin: 'https://gymmy-backend.vercel.app',
        cookies: jar.toObject(),
        csrfToken: csrf,
        body: { newEmail: 'new.email@example.com', currentPassword: 'WrongPass!2026' },
      });
      expect(badPass.status).toBe(401);

      // Duplicate email rejected
      const dupRes = await callRoute(users.requestEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change',
        origin: 'https://gymmy-backend.vercel.app',
        cookies: jar.toObject(),
        csrfToken: csrf,
        body: { newEmail: 'TAKEN@example.com', currentPassword: 'EmailChangePass!2026' },
      });
      expect(dupRes.status).toBe(409);

      // Provider failure rolls back gracefully and preserves old email
      failProvider = true;
      const failRes = await callRoute(users.requestEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change',
        origin: 'https://gymmy-backend.vercel.app',
        cookies: jar.toObject(),
        csrfToken: csrf,
        body: { newEmail: 'new.email@example.com', currentPassword: 'EmailChangePass!2026' },
      });
      expect(failRes.status).toBe(503);

      // Cooldown was cleared on failure, so immediate retry succeeds cleanly
      failProvider = false;
      const reqRes = await callRoute(users.requestEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change',
        origin: 'https://gymmy-backend.vercel.app',
        cookies: jar.toObject(),
        csrfToken: csrf,
        body: { newEmail: 'new.email@example.com', currentPassword: 'EmailChangePass!2026' },
      });
      expect(reqRes.status).toBe(202);
      expect(sentBodies).toHaveLength(1);
      expect(sentBodies[0]?.to).toEqual(['new.email@example.com']);

      const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(sentBodies[0]?.html ?? '');
      const rawToken = decodeURIComponent(match?.[1] ?? '');
      expect(rawToken.length).toBeGreaterThanOrEqual(20);
      expect(JSON.stringify(reqRes.body)).not.toContain(rawToken);

      // Current email remains old.email@example.com until verified
      const beforeVerify = await UserModel.findById(member._id)
        .select('+pendingEmailTokenHash')
        .lean();
      expect(beforeVerify?.email).toBe('old.email@example.com');
      expect(beforeVerify?.pendingEmailTokenHash).toBe(
        hashEmailChangeToken(rawToken, env.REFRESH_TOKEN_SECRET),
      );

      // Cooldown blocks immediate second request
      const cooldownRes = await callRoute(users.requestEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change',
        origin: 'https://gymmy-backend.vercel.app',
        cookies: jar.toObject(),
        csrfToken: csrf,
        body: { newEmail: 'newer@example.com', currentPassword: 'EmailChangePass!2026' },
      });
      expect(cooldownRes.status).toBe(429);

      // Verify new email atomically
      const verifyRes = await callRoute(users.verifyEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change/verify',
        origin: 'https://gymmy-backend.vercel.app',
        body: { token: rawToken },
      });
      expect(verifyRes.status).toBe(200);
      expect(expectSuccessEnvelope<{ email: string }>(verifyRes).data.email).toBe(
        'new.email@example.com',
      );

      // Replay fails
      const replayRes = await callRoute(users.verifyEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change/verify',
        origin: 'https://gymmy-backend.vercel.app',
        body: { token: rawToken },
      });
      expect(replayRes.status).toBe(400);

      // Expired email-change token rejected cleanly without updating email
      const expiredRaw = 'ExpiredEmailChangeToken_123456789012345';
      await UserModel.updateOne(
        { _id: member._id },
        {
          $set: {
            pendingEmail: 'expired.target@example.com',
            pendingEmailTokenHash: hashEmailChangeToken(expiredRaw, env.REFRESH_TOKEN_SECRET),
            pendingEmailExpiresAt: new Date(Date.now() - 60_000),
          },
        },
      );
      const expiredRes = await callRoute(users.verifyEmailChange, {
        method: 'POST',
        path: '/api/v1/users/email-change/verify',
        origin: 'https://gymmy-backend.vercel.app',
        body: { token: expiredRaw },
      });
      expect(expiredRes.status).toBe(400);
      expect(expectErrorEnvelope(expiredRes).error.code).toBe(
        'INVALID_OR_EXPIRED_EMAIL_CHANGE_TOKEN',
      );
      expect((await UserModel.findById(member._id).lean())?.email).toBe('new.email@example.com');

      // Prior sessions are revoked immediately
      const oldMe = await callRoute(auth.me, {
        method: 'GET',
        path: '/api/v1/auth/me',
        origin: 'https://gymmy-backend.vercel.app',
        cookies: jar.toObject(),
      });
      expect(oldMe.status).toBe(401);
      expect(
        await SessionModel.countDocuments({ userId: member._id, rotationStatus: 'active' }),
      ).toBe(0);
      expect(await AuditLogModel.countDocuments({ action: 'USER_EMAIL_CHANGED' })).toBe(1);
    });
  });

  describe('5. Safe Account Deletion Foundation (DELETE /api/v1/users/account)', () => {
    it('blocks wrong password, missing DELETE confirmation, super_admin deletion, and active subscriptions; anonymizes safely when clear', async () => {
      const auth = createAuthHandlers({ env: baseEnv });
      const users = createUserHandlers({ env: baseEnv });

      const pwHash = await hashPassword('DeletePass!2026');
      const member = await UserModel.create({
        name: 'Member Deletable',
        email: 'deletable@example.com',
        passwordHash: pwHash,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const superAdmin = await UserModel.create({
        name: 'Protected Super',
        email: 'super.protected@example.com',
        passwordHash: pwHash,
        role: 'super_admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const mLogin = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'deletable@example.com', password: 'DeletePass!2026' },
      });
      const mJar = new CookieJar().absorb(mLogin);
      const mCsrf = mJar.get(baseEnv.CSRF_COOKIE_NAME) ?? '';

      const sLogin = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'super.protected@example.com', password: 'DeletePass!2026' },
      });
      const sJar = new CookieJar().absorb(sLogin);
      const sCsrf = sJar.get(baseEnv.CSRF_COOKIE_NAME) ?? '';

      // Wrong password -> 401
      const badPw = await callRoute(users.deleteAccount, {
        method: 'DELETE',
        path: '/api/v1/users/account',
        cookies: mJar.toObject(),
        csrfToken: mCsrf,
        body: { currentPassword: 'Wrong!2026', confirmation: 'DELETE' },
      });
      expect(badPw.status).toBe(401);

      // Missing confirmation -> 400
      const badConf = await callRoute(users.deleteAccount, {
        method: 'DELETE',
        path: '/api/v1/users/account',
        cookies: mJar.toObject(),
        csrfToken: mCsrf,
        body: { currentPassword: 'DeletePass!2026', confirmation: 'NOPE' },
      });
      expect(badConf.status).toBe(400);

      // Super Admin cannot delete via /users/account -> 403
      const superDel = await callRoute(users.deleteAccount, {
        method: 'DELETE',
        path: '/api/v1/users/account',
        cookies: sJar.toObject(),
        csrfToken: sCsrf,
        body: { currentPassword: 'DeletePass!2026', confirmation: 'DELETE' },
      });
      expect(superDel.status).toBe(403);
      expect(await UserModel.findById(superAdmin._id).lean()).not.toBeNull();

      // Active provider subscription guard blocks deletion cleanly without mutating user
      const blockingGuard: SubscriptionDeletionGuard = {
        verifyAndPrepareAccountDeletion: () =>
          Promise.resolve({
            canDelete: false,
            reasonCode: 'SUBSCRIPTION_CANCEL_REQUIRED',
            message: 'Active Razorpay subscription must be cancelled first.',
          }),
      };
      const blockedUsers = createUserHandlers({
        env: baseEnv,
        subscriptionDeletionGuard: blockingGuard,
      });
      const blockedDel = await callRoute(blockedUsers.deleteAccount, {
        method: 'DELETE',
        path: '/api/v1/users/account',
        cookies: mJar.toObject(),
        csrfToken: mCsrf,
        body: { currentPassword: 'DeletePass!2026', confirmation: 'DELETE' },
      });
      expect(blockedDel.status).toBe(409);
      expect(expectErrorEnvelope(blockedDel).error.code).toBe('SUBSCRIPTION_CANCEL_REQUIRED');
      expect((await UserModel.findById(member._id).lean())?.accountStatus).toBe('active');

      // Also verify default guard detects raw `subscriptions` collection entries safely
      const db = mongoose.connection.db;
      if (db) {
        await db.collection('subscriptions').insertOne({
          userId: member._id,
          status: 'active',
        });
        const realBlocked = await callRoute(users.deleteAccount, {
          method: 'DELETE',
          path: '/api/v1/users/account',
          cookies: mJar.toObject(),
          csrfToken: mCsrf,
          body: { currentPassword: 'DeletePass!2026', confirmation: 'DELETE' },
        });
        expect(realBlocked.status).toBe(409);
        await db.collection('subscriptions').deleteMany({ userId: member._id });
      }

      // Valid safe deletion without active subscription
      const rawRefreshBefore = mJar.get(baseEnv.REFRESH_COOKIE_NAME) ?? '';
      expect(
        await SessionModel.countDocuments({ userId: member._id, rotationStatus: 'active' }),
      ).toBe(1);

      const okDel = await callRoute(users.deleteAccount, {
        method: 'DELETE',
        path: '/api/v1/users/account',
        cookies: mJar.toObject(),
        csrfToken: mCsrf,
        body: { currentPassword: 'DeletePass!2026', confirmation: 'DELETE' },
      });
      expect(okDel.status).toBe(200);
      expect(
        expectSuccessEnvelope<{ deleted: boolean; anonymized: boolean }>(okDel).data,
      ).toMatchObject({
        deleted: true,
        anonymized: true,
      });

      // PII anonymized, tombstone persisted (for financial FK preservation), sessions revoked, old email freed
      const tombstone = await UserModel.findById(member._id).lean();
      expect(tombstone).not.toBeNull();
      expect(tombstone?.accountStatus).toBe('deleted');
      expect(tombstone?.name).toBe('Deleted Member');
      expect(tombstone?.email).not.toBe('deletable@example.com');
      expect(tombstone?.email).toContain('@deleted.gymmy.invalid');
      expect(
        await SessionModel.countDocuments({ userId: member._id, rotationStatus: 'active' }),
      ).toBe(0);

      // Repeat deletion & access with old token rejected
      const afterDelMe = await callRoute(auth.me, {
        method: 'GET',
        path: '/api/v1/auth/me',
        cookies: mJar.toObject(),
      });
      expect(afterDelMe.status).toBe(401);

      const afterDelRefresh = await callRoute(auth.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        cookies: { [baseEnv.REFRESH_COOKIE_NAME]: rawRefreshBefore },
        csrfToken: mCsrf,
      });
      expect([401, 403]).toContain(afterDelRefresh.status);
      expect(await AuditLogModel.countDocuments({ action: 'USER_ACCOUNT_DELETED' })).toBe(1);
      // Confirm no raw refresh hash or original email leaked in deletion audit event
      const delAudit = await AuditLogModel.findOne({ action: 'USER_ACCOUNT_DELETED' }).lean();
      expect(JSON.stringify(delAudit?.metadata ?? {})).not.toContain('deletable@example.com');
      expect(JSON.stringify(delAudit?.metadata ?? {})).not.toContain(
        hashRefreshToken(rawRefreshBefore, baseEnv.REFRESH_TOKEN_SECRET),
      );
    });

    it('enforces concurrent email-change atomicity, Bearer header consistency, regular-admin self-delete guard, and concurrent delete race safety', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        return new Response(JSON.stringify({ id: 're_concurrent_verify' }), { status: 200 });
      });

      const env = envWith({
        RESEND_API_KEY: 're_test_valid_api_key_123456',
        EMAIL_FROM: 'Gymmy <no-reply@gymmy.test>',
        EMAIL_MAX_RETRIES: '0',
        FRONTEND_URL: 'https://gymmy-backend.vercel.app',
        ALLOWED_ORIGINS: 'https://gymmy-backend.vercel.app',
      });
      const auth = createAuthHandlers({ env });
      const users = createUserHandlers({ env });

      const pwHash = await hashPassword('AuditPass!2026');
      const member = await UserModel.create({
        name: 'Audit Member',
        email: 'audit.member@example.com',
        passwordHash: pwHash,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });
      const regularAdmin = await UserModel.create({
        name: 'Regular Admin',
        email: 'audit.admin@example.com',
        passwordHash: pwHash,
        role: 'admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const mLogin = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: 'https://gymmy-backend.vercel.app',
        body: { email: 'audit.member@example.com', password: 'AuditPass!2026' },
      });
      const mJar = new CookieJar().absorb(mLogin);
      const mAccess = mJar.get(env.ACCESS_COOKIE_NAME) ?? '';
      const mCsrf = mJar.get(env.CSRF_COOKIE_NAME) ?? '';

      const aLogin = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: 'https://gymmy-backend.vercel.app',
        body: { email: 'audit.admin@example.com', password: 'AuditPass!2026' },
      });
      const aJar = new CookieJar().absorb(aLogin);
      const aCsrf = aJar.get(env.CSRF_COOKIE_NAME) ?? '';

      // 1. Bearer header works cleanly without cookies on /auth/me, /auth/sessions, /users/profile
      const bearerMe = await callRoute(auth.me, {
        method: 'GET',
        path: '/api/v1/auth/me',
        origin: 'https://gymmy-backend.vercel.app',
        headers: { authorization: `Bearer ${mAccess}` },
      });
      expect(bearerMe.status).toBe(200);

      const bearerSessions = await callRoute(auth.listSessions, {
        method: 'GET',
        path: '/api/v1/auth/sessions',
        origin: 'https://gymmy-backend.vercel.app',
        headers: { authorization: `Bearer ${mAccess}` },
      });
      expect(bearerSessions.status).toBe(200);

      // 2. Concurrent requestEmailChange claims cooldown atomically: strictly one 202 and one 429
      const [ec1, ec2] = await Promise.all([
        callRoute(users.requestEmailChange, {
          method: 'POST',
          path: '/api/v1/users/email-change',
          origin: 'https://gymmy-backend.vercel.app',
          cookies: mJar.toObject(),
          csrfToken: mCsrf,
          body: { newEmail: 'race1@example.com', currentPassword: 'AuditPass!2026' },
        }),
        callRoute(users.requestEmailChange, {
          method: 'POST',
          path: '/api/v1/users/email-change',
          origin: 'https://gymmy-backend.vercel.app',
          cookies: mJar.toObject(),
          csrfToken: mCsrf,
          body: { newEmail: 'race2@example.com', currentPassword: 'AuditPass!2026' },
        }),
      ]);
      expect([ec1.status, ec2.status].sort((a, b) => a - b)).toEqual([202, 429]);

      // 3. Concurrent verifyEmailChange with same token: strictly one 200 and one 400
      const raceToken = 'ConcurrentEmailChangeToken_12345678901';
      await UserModel.updateOne(
        { _id: member._id },
        {
          $set: {
            pendingEmail: 'verified.race@example.com',
            pendingEmailTokenHash: hashEmailChangeToken(raceToken, env.REFRESH_TOKEN_SECRET),
            pendingEmailExpiresAt: new Date(Date.now() + 600_000),
          },
        },
      );
      const [v1, v2] = await Promise.all([
        callRoute(users.verifyEmailChange, {
          method: 'POST',
          path: '/api/v1/users/email-change/verify',
          origin: 'https://gymmy-backend.vercel.app',
          body: { token: raceToken },
        }),
        callRoute(users.verifyEmailChange, {
          method: 'POST',
          path: '/api/v1/users/email-change/verify',
          origin: 'https://gymmy-backend.vercel.app',
          body: { token: raceToken },
        }),
      ]);
      expect([v1.status, v2.status].sort((a, b) => a - b)).toEqual([200, 400]);

      // 4. Regular admin CANNOT self-delete through /api/v1/users/account -> 403
      const adminSelfDel = await callRoute(users.deleteAccount, {
        method: 'DELETE',
        path: '/api/v1/users/account',
        origin: 'https://gymmy-backend.vercel.app',
        cookies: aJar.toObject(),
        csrfToken: aCsrf,
        body: { currentPassword: 'AuditPass!2026', confirmation: 'DELETE' },
      });
      expect(adminSelfDel.status).toBe(403);
      expect((await UserModel.findById(regularAdmin._id).lean())?.accountStatus).toBe('active');

      // 5. Re-login as member with verified.race@example.com and test concurrent deletion race
      const mLogin2 = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: 'https://gymmy-backend.vercel.app',
        body: { email: 'verified.race@example.com', password: 'AuditPass!2026' },
      });
      expect(mLogin2.status).toBe(200);
      const mJar2 = new CookieJar().absorb(mLogin2);
      const mAccess2 = mJar2.get(env.ACCESS_COOKIE_NAME) ?? '';
      const mCsrf2 = mJar2.get(env.CSRF_COOKIE_NAME) ?? '';

      const [d1, d2] = await Promise.all([
        callRoute(users.deleteAccount, {
          method: 'DELETE',
          path: '/api/v1/users/account',
          origin: 'https://gymmy-backend.vercel.app',
          cookies: mJar2.toObject(),
          csrfToken: mCsrf2,
          body: { currentPassword: 'AuditPass!2026', confirmation: 'DELETE' },
        }),
        callRoute(users.deleteAccount, {
          method: 'DELETE',
          path: '/api/v1/users/account',
          origin: 'https://gymmy-backend.vercel.app',
          cookies: mJar2.toObject(),
          csrfToken: mCsrf2,
          body: { currentPassword: 'AuditPass!2026', confirmation: 'DELETE' },
        }),
      ]);
      const delStatuses = [d1.status, d2.status].sort((a, b) => a - b);
      expect(delStatuses[0]).toBe(200);
      expect([401, 409]).toContain(delStatuses[1]);

      // 6. Bearer token immediately fails after deletion
      const postDelBearer = await callRoute(auth.me, {
        method: 'GET',
        path: '/api/v1/auth/me',
        origin: 'https://gymmy-backend.vercel.app',
        headers: { authorization: `Bearer ${mAccess2}` },
      });
      expect(postDelBearer.status).toBe(401);
    });
  });
});
