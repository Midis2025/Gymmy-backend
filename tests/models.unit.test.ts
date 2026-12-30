import mongoose, { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { registeredModels } from '@/lib/config/models';
import { AdminInvitationModel } from '@/models/admin-invitation.model';
import { AdminNoteModel } from '@/models/admin-note.model';
import { EnquiryModel } from '@/models/enquiry.model';
import {
  AuditLogModel,
  sanitizeAuditMetadata,
  validateAuditMetadata,
} from '@/models/audit-log.model';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { NutritionGuideModel } from '@/models/nutrition-guide.model';
import { PaymentModel } from '@/models/payment.model';
import { PaymentWebhookEventModel } from '@/models/payment-webhook-event.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { ProgramModel } from '@/models/program.model';
import { RateLimitModel } from '@/models/rate-limit.model';
import { RefreshRecoveryModel } from '@/models/refresh-recovery.model';
import { SessionModel } from '@/models/session.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import { UserModel, normalizeEmail } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';

const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHR2YWx1ZQ$hashvalue123';
const DUMMY_TOKEN_HASH = 'a'.repeat(64);

describe('Database models — schema validation, normalization, serialization, and indexes', () => {
  describe('Central model registration', () => {
    it('registers every registered core & catalogue model without duplicates', () => {
      expect(Object.keys(registeredModels).sort()).toEqual([
        'AdminInvitation',
        'AdminNote',
        'AuditLog',
        'EmailDelivery',
        'Enquiry',
        'JobRun',
        'MembershipPlan',
        'NutritionGuide',
        'Payment',
        'PaymentWebhookEvent',
        'Program',
        'ProgramEnrollment',
        'RateLimit',
        'RefreshRecovery',
        'RefundRequest',
        'Session',
        'Subscription',
        'TrialConsumption',
        'User',
        'WorkoutLog',
      ]);
      expect(registeredModels.User).toBe(UserModel);
      expect(registeredModels.Session).toBe(SessionModel);
      expect(registeredModels.RefreshRecovery).toBe(RefreshRecoveryModel);
      expect(registeredModels.AuditLog).toBe(AuditLogModel);
      expect(registeredModels.AdminInvitation).toBe(AdminInvitationModel);
      expect(registeredModels.AdminNote).toBe(AdminNoteModel);
      expect(registeredModels.Enquiry).toBe(EnquiryModel);
      expect(registeredModels.RateLimit).toBe(RateLimitModel);
      expect(registeredModels.Program).toBe(ProgramModel);
      expect(registeredModels.NutritionGuide).toBe(NutritionGuideModel);
      expect(registeredModels.ProgramEnrollment).toBe(ProgramEnrollmentModel);
      expect(registeredModels.WorkoutLog).toBe(WorkoutLogModel);
      expect(registeredModels.MembershipPlan).toBe(MembershipPlanModel);
      expect(registeredModels.Subscription).toBe(SubscriptionModel);
      expect(registeredModels.Payment).toBe(PaymentModel);
      expect(registeredModels.PaymentWebhookEvent).toBe(PaymentWebhookEventModel);
      expect(registeredModels.TrialConsumption).toBe(TrialConsumptionModel);
    });

    it('covers every Mongoose model the application actually defines', () => {
      // Guards the failure mode this registry exists to prevent: a model added
      // under src/models that nobody lists here silently loses its indexes,
      // because the registry is the only thing that walks them.
      const registryNames = Object.values(registeredModels)
        .map((model) => model.modelName)
        .sort();
      expect(registryNames).toEqual(Object.keys(mongoose.models).sort());
    });

    it('declares a distinct collection per registered model', () => {
      const collections = Object.values(registeredModels).map((m) => m.collection.collectionName);
      expect(new Set(collections).size).toBe(collections.length);
      expect(collections.sort()).toEqual([
        'admin_invitations',
        'admin_notes',
        'audit_logs',
        'email_deliveries',
        'enquiries',
        'job_runs',
        'membership_plans',
        'nutrition_guides',
        'payment_webhook_events',
        'payments',
        'program_enrollments',
        'programs',
        'rate_limits',
        'refresh_recoveries',
        'refund_requests',
        'sessions',
        'subscriptions',
        'trial_consumptions',
        'users',
        'workout_logs',
      ]);
    });
  });

  describe('UserModel', () => {
    it('accepts valid member attributes and normalizes email', async () => {
      const doc = new UserModel({
        name: '  Jordan Patel  ',
        email: '  Jordan.Patel@Example.COM ',
        passwordHash: DUMMY_PASSWORD_HASH,
        fitnessLevel: 'Intermediate',
        preferredEnvironment: 'Hybrid',
        weeklyGoalSessions: 4,
      });

      await expect(doc.validate()).resolves.toBeUndefined();
      expect(doc.name).toBe('Jordan Patel');
      expect(doc.email).toBe('jordan.patel@example.com');
      expect(doc.role).toBe('member');
      expect(doc.accountStatus).toBe('pending_verification');
      expect(doc.emailVerified).toBe(false);
      expect(doc.tokenVersion).toBe(0);
      expect(normalizeEmail('  Test@Gymmy.IO ')).toBe('test@gymmy.io');
    });

    it('rejects invalid roles, account statuses, fitness levels, and environments', async () => {
      const invalidRole = new UserModel({
        name: 'Test User',
        email: 'role@example.com',
        passwordHash: DUMMY_PASSWORD_HASH,
        role: 'coach',
      });
      await expect(invalidRole.validate()).rejects.toThrow();

      const invalidStatus = new UserModel({
        name: 'Test User',
        email: 'status@example.com',
        passwordHash: DUMMY_PASSWORD_HASH,
        accountStatus: 'trialing',
      });
      await expect(invalidStatus.validate()).rejects.toThrow();

      const invalidLevel = new UserModel({
        name: 'Test User',
        email: 'level@example.com',
        passwordHash: DUMMY_PASSWORD_HASH,
        fitnessLevel: 'Expert',
      });
      await expect(invalidLevel.validate()).rejects.toThrow();

      const invalidEnv = new UserModel({
        name: 'Test User',
        email: 'env@example.com',
        passwordHash: DUMMY_PASSWORD_HASH,
        preferredEnvironment: 'Outdoor',
      });
      await expect(invalidEnv.validate()).rejects.toThrow();
    });

    it('enforces weeklyGoalSessions integer boundaries (1 to 7)', async () => {
      for (const badGoal of [0, 8, -1, 3.5]) {
        const doc = new UserModel({
          name: 'Goal Tester',
          email: 'goal@example.com',
          passwordHash: DUMMY_PASSWORD_HASH,
          weeklyGoalSessions: badGoal,
        });
        await expect(doc.validate()).rejects.toThrow();
      }

      for (const validGoal of [1, 7]) {
        const doc = new UserModel({
          name: 'Goal Tester',
          email: 'goal@example.com',
          passwordHash: DUMMY_PASSWORD_HASH,
          weeklyGoalSessions: validGoal,
        });
        await expect(doc.validate()).resolves.toBeUndefined();
      }
    });

    it('strips passwordHash from JSON and Object serialization and marks it select: false', () => {
      const doc = new UserModel({
        name: 'Safe User',
        email: 'safe@example.com',
        passwordHash: DUMMY_PASSWORD_HASH,
      });

      const json = doc.toJSON() as unknown as Record<string, unknown>;
      const obj = doc.toObject() as unknown as Record<string, unknown>;

      expect(json.passwordHash).toBeUndefined();
      expect(obj.passwordHash).toBeUndefined();
      expect(JSON.stringify(doc)).not.toContain(DUMMY_PASSWORD_HASH);
      expect(UserModel.schema.path('passwordHash').options.select).toBe(false);
    });

    it('defines unique normalized email index and role/status indexes', () => {
      const emailPathOptions = UserModel.schema.path('email').options;
      expect(emailPathOptions.unique).toBe(true);
      expect(emailPathOptions.lowercase).toBe(true);

      const indexes = UserModel.schema.indexes();
      expect(indexes).toContainEqual([{ role: 1, accountStatus: 1 }, expect.any(Object)]);
      expect(indexes).toContainEqual([{ accountStatus: 1 }, expect.any(Object)]);
      expect(indexes).toContainEqual([
        { role: 1 },
        expect.objectContaining({
          unique: true,
          partialFilterExpression: { role: 'super_admin' },
          name: 'unique_single_super_admin_role',
        }),
      ]);
    });
  });

  describe('SessionModel', () => {
    it('validates valid session document and requires userId, refreshTokenHash, familyId, expiresAt', async () => {
      const valid = new SessionModel({
        userId: new Types.ObjectId(),
        refreshTokenHash: DUMMY_TOKEN_HASH,
        familyId: 'fam_12345678',
        expiresAt: new Date(Date.now() + 3600_000),
      });
      await expect(valid.validate()).resolves.toBeUndefined();

      const missingUser = new SessionModel({
        refreshTokenHash: DUMMY_TOKEN_HASH,
        familyId: 'fam_12345678',
        expiresAt: new Date(Date.now() + 3600_000),
      });
      await expect(missingUser.validate()).rejects.toThrow();

      expect(SessionModel.schema.path('userId').options.ref).toBe('User');
      expect(SessionModel.schema.path('refreshTokenHash').options.select).toBe(false);
      expect(JSON.stringify(valid)).not.toContain(DUMMY_TOKEN_HASH);
    });

    it('defines userId/revokedAt, familyId, unique refreshTokenHash, and TTL expiresAt indexes', () => {
      expect(SessionModel.schema.path('refreshTokenHash').options.unique).toBe(true);
      const indexes = SessionModel.schema.indexes();
      expect(indexes).toContainEqual([{ userId: 1, revokedAt: 1 }, expect.any(Object)]);
      expect(indexes).toContainEqual([{ familyId: 1 }, expect.any(Object)]);
      expect(indexes).toContainEqual([
        { expiresAt: 1 },
        expect.objectContaining({ expireAfterSeconds: 0 }),
      ]);
    });
  });

  describe('RefreshRecoveryModel', () => {
    it('strips encrypted payload and key hash from serialization and defines TTL + unique indexes', async () => {
      const doc = new RefreshRecoveryModel({
        userId: new Types.ObjectId(),
        sourceSessionId: new Types.ObjectId(),
        targetSessionId: new Types.ObjectId(),
        familyId: 'fam_recovery_1234',
        idempotencyKeyHash: 'b'.repeat(64),
        encryptedCiphertext: 'c29tZS1jaXBoZXJ0ZXh0LWJhc2U2NA',
        encryptedIv: 'MTIzNDU2Nzg5MDEy',
        encryptedAuthTag: 'dGFnMTIzNDU2Nzg5MDEyMzQ',
        expiresAt: new Date(Date.now() + 120_000),
      });

      await expect(doc.validate()).resolves.toBeUndefined();
      const serialized = JSON.stringify(doc);
      expect(serialized).not.toContain('c29tZS1jaXBoZXJ0ZXh0LWJhc2U2NA');
      expect(serialized).not.toContain('b'.repeat(64));

      const indexes = RefreshRecoveryModel.schema.indexes();
      expect(indexes).toContainEqual([
        { sourceSessionId: 1, idempotencyKeyHash: 1 },
        expect.objectContaining({ unique: true }),
      ]);
      expect(indexes).toContainEqual([
        { expiresAt: 1 },
        expect.objectContaining({ expireAfterSeconds: 0 }),
      ]);
    });
  });

  describe('AuditLogModel', () => {
    it('supports null actorUserId for system-generated events', async () => {
      const doc = new AuditLogModel({
        actorUserId: null,
        action: 'SYSTEM_CLEANUP',
        targetType: 'Session',
        targetId: 'batch-1',
        metadata: { removedCount: 3 },
      });

      await expect(doc.validate()).resolves.toBeUndefined();
      expect(doc.actorUserId).toBeNull();
    });

    it('rejects sensitive keys in metadata and provides sanitization helper', async () => {
      const sensitiveKeys = [
        { password: 'secret' },
        { passwordHash: 'abc' },
        { refreshToken: 'raw-token' },
        { accessToken: 'jwt' },
        { cookie: 'sid=123' },
        { nested: { apiKey: 're_123' } },
      ];

      for (const metadata of sensitiveKeys) {
        expect(validateAuditMetadata(metadata)).toBe(false);
        const doc = new AuditLogModel({
          actorUserId: null,
          action: 'USER_LOGIN',
          targetType: 'User',
          metadata,
        });
        await expect(doc.validate()).rejects.toThrow();
      }

      const scrubbed = sanitizeAuditMetadata({
        reason: 'admin_suspension',
        password: 'must-be-removed',
        nested: { token: 'strip-me', status: 'suspended' },
      });
      expect(scrubbed).toEqual({
        reason: 'admin_suspension',
        nested: { status: 'suspended' },
      });
      expect(Object.getPrototypeOf(scrubbed)).toBeNull();
      expect(validateAuditMetadata(scrubbed)).toBe(true);
    });

    it('rejects prototype-pollution keys and sensitive string values under harmless keys', async () => {
      const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
      const nestedProto = {
        nested: JSON.parse('{"constructor":{"prototype":{"x":1}}}') as Record<string, unknown>,
      };

      expect(validateAuditMetadata(protoPayload)).toBe(false);
      expect(validateAuditMetadata(nestedProto)).toBe(false);
      expect(validateAuditMetadata({ nested: { prototype: 'bad' } })).toBe(false);

      const unsafeValues = [
        { detail: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload1234.sig123456' },
        { note: 'mongodb+srv://admin:secretpass@cluster0.mongodb.net/gymmy' },
        { header: 'connect.sid=s%3Aabcdef12345' },
        { keyHint: 're_1234567890abcdef123456' },
        { rawLine: 'password=mysecretvalue' },
      ];

      for (const metadata of unsafeValues) {
        expect(validateAuditMetadata(metadata)).toBe(false);
        const doc = new AuditLogModel({
          actorUserId: null,
          action: 'SUSPICIOUS_META',
          targetType: 'User',
          metadata,
        });
        await expect(doc.validate()).rejects.toThrow();
      }
    });

    it('recursively sanitizes nested arrays, prototype keys, and sensitive values', () => {
      const dirty = JSON.parse(
        '{"__proto__":{"evil":1},"safe":"ok","events":[[{"password":"123","detail":"Bearer abcdef123456","ok":true}]]}',
      ) as Record<string, unknown>;

      const sanitized = sanitizeAuditMetadata(dirty);
      expect(Object.getPrototypeOf(sanitized)).toBeNull();
      expect(Object.prototype.hasOwnProperty.call(sanitized, '__proto__')).toBe(false);
      expect(sanitized.safe).toBe('ok');
      expect(sanitized.events).toEqual([[{ detail: '[REDACTED]', ok: true }]]);
      expect(validateAuditMetadata(sanitized)).toBe(true);
    });

    it('defines chronological indexes for actor, action, target, and createdAt', () => {
      const indexes = AuditLogModel.schema.indexes();
      expect(indexes).toContainEqual([{ actorUserId: 1, createdAt: -1 }, expect.any(Object)]);
      expect(indexes).toContainEqual([{ action: 1, createdAt: -1 }, expect.any(Object)]);
      expect(indexes).toContainEqual([
        { targetType: 1, targetId: 1, createdAt: -1 },
        expect.any(Object),
      ]);
      expect(indexes).toContainEqual([{ createdAt: -1 }, expect.any(Object)]);
    });
  });
});
