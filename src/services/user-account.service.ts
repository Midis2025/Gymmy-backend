import { randomBytes } from 'node:crypto';
import { type ClientSession, type Types } from 'mongoose';
import { hashPassword, verifyPassword } from '@/lib/auth/password.utils';
import {
  generateEmailChangeToken,
  hashAccountIdentifier,
  hashEmailChangeToken,
} from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { runInMongoTransaction } from '@/lib/db/transaction';
import { enforceRateLimit } from '@/lib/http/rateLimit';
import { AppError } from '@/lib/utils/AppError';
import type {
  DeleteAccountInput,
  RequestEmailChangeInput,
  VerifyEmailChangeInput,
} from '@/lib/validation/user.validation';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { UserModel, normalizeEmail } from '@/models/user.model';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionRepository } from '@/repositories/session.repository';
import type { EmailDeliveryResult } from '@/types/api';
import { AuditLogService } from './audit-log.service';
import type { RequestMetaContext } from './auth.service';
import { EmailService } from './email.service';
import { EntitlementService } from './entitlement.service';

import mongoose from 'mongoose';

export interface SubscriptionDeletionCheckResult {
  canDelete: boolean;
  reasonCode?: 'SUBSCRIPTION_CANCEL_REQUIRED' | 'PROVIDER_CANCELLATION_UNAVAILABLE';
  message?: string;
}

export interface SubscriptionDeletionGuard {
  verifyAndPrepareAccountDeletion(
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<SubscriptionDeletionCheckResult>;
}

export const defaultSubscriptionDeletionGuard: SubscriptionDeletionGuard = {
  async verifyAndPrepareAccountDeletion(
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<SubscriptionDeletionCheckResult> {
    const db = mongoose.connection.db;
    if (!db) {
      return {
        canDelete: false,
        reasonCode: 'PROVIDER_CANCELLATION_UNAVAILABLE',
        message: 'Unable to verify subscription billing state at this time.',
      };
    }

    const existingCollections = await db
      .listCollections({ name: 'subscriptions' }, { nameOnly: true })
      .toArray();
    if (existingCollections.length === 0) {
      return { canDelete: true };
    }

    const activeSubscription = await db.collection('subscriptions').findOne(
      {
        userId,
        status: { $in: ['trialing', 'active', 'past_due', 'paused'] },
      },
      session ? { session } : undefined,
    );

    if (activeSubscription) {
      return {
        canDelete: false,
        reasonCode: 'SUBSCRIPTION_CANCEL_REQUIRED',
        message:
          'Active or pending subscriptions must be cancelled through billing before account deletion can complete.',
      };
    }

    return { canDelete: true };
  },
};

export interface EmailChangeRequestResult {
  accepted: true;
  pendingEmailMasked: string;
  message: string;
  emailDelivery: Pick<EmailDeliveryResult, 'channel' | 'configured' | 'accepted' | 'sent'>;
}

export interface EmailChangeVerifyResult {
  verified: true;
  email: string;
  message: string;
}

export interface AccountDeletionResult {
  deleted: true;
  anonymized: true;
  financialRecordsRetained: true;
  message: string;
}

function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  if (local.length <= 2) {
    return `${local.slice(0, 1)}***@${domain}`;
  }
  return `${local.slice(0, 2)}***@${domain}`;
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

export class UserAccountService {
  constructor(
    private readonly env: AppEnv,
    private readonly sessionRepo = new SessionRepository(),
    private readonly recoveryRepo = new RefreshRecoveryRepository(),
    private readonly auditService = new AuditLogService(),
    private readonly emailService = new EmailService(env),
    private readonly entitlementService = new EntitlementService(),
    private readonly subscriptionGuard: SubscriptionDeletionGuard = defaultSubscriptionDeletionGuard,
  ) {}

  async requestEmailChange(
    userId: string,
    input: RequestEmailChangeInput,
    ctx: RequestMetaContext,
  ): Promise<EmailChangeRequestResult> {
    await this.entitlementService.assertCanRequestEmailChange(userId);

    const user = await UserModel.findById(userId)
      .select('+passwordHash +pendingEmail +pendingEmailTokenHash +pendingEmailSentAt')
      .lean();

    if (!user || user.accountStatus === 'deleted') {
      throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Authentication session is no longer valid.');
    }

    const passwordValid = await verifyPassword(user.passwordHash, input.currentPassword);
    if (!passwordValid) {
      await this.auditService.record({
        actorUserId: user._id,
        action: 'USER_EMAIL_CHANGE_FAILED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'invalid_current_password' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
    }

    const normalizedNewEmail = normalizeEmail(input.newEmail);
    if (normalizedNewEmail === user.email) {
      throw new AppError(
        400,
        'EMAIL_UNCHANGED',
        'New email address must differ from your current email address.',
      );
    }

    const duplicate = await UserModel.findOne({ email: normalizedNewEmail }).select('_id').lean();
    if (duplicate) {
      throw new AppError(
        409,
        'EMAIL_ALREADY_EXISTS',
        'An account with this email address already exists.',
      );
    }

    const accountHash = hashAccountIdentifier(user.email, this.env.REFRESH_TOKEN_SECRET);
    const maxPerHour = this.env.EMAIL_VERIFICATION_RESEND_MAX_PER_HOUR ?? 5;
    await enforceRateLimit(accountHash, {
      windowMs: 3_600_000,
      max: maxPerHour,
      keyPrefix: 'user-email-change-acct',
    });

    const now = new Date();
    const cooldownMs = this.env.EMAIL_VERIFICATION_COOLDOWN_MS ?? 60_000;
    const cooldownCutoff = new Date(now.getTime() - cooldownMs);
    const expiresAt = new Date(now.getTime() + (this.env.EMAIL_VERIFICATION_TTL_MS ?? 1_800_000));
    const rawToken = generateEmailChangeToken();
    const tokenHash = hashEmailChangeToken(rawToken, this.env.REFRESH_TOKEN_SECRET);

    const previousDoc = await UserModel.findOneAndUpdate(
      {
        _id: user._id,
        accountStatus: 'active',
        emailVerified: true,
        $or: [
          { pendingEmailSentAt: null },
          { pendingEmailSentAt: { $exists: false } },
          { pendingEmailSentAt: { $lte: cooldownCutoff } },
        ],
      },
      {
        $set: {
          pendingEmail: normalizedNewEmail,
          pendingEmailTokenHash: tokenHash,
          pendingEmailExpiresAt: expiresAt,
          pendingEmailSentAt: now,
        },
      },
      { returnDocument: 'before' },
    )
      .select('+pendingEmail +pendingEmailTokenHash +pendingEmailExpiresAt')
      .lean();

    if (!previousDoc) {
      throw new AppError(
        429,
        'EMAIL_CHANGE_COOLDOWN',
        'Please wait before requesting another email change confirmation link.',
      );
    }

    const delivery = await this.emailService.sendEmailChangeVerification({
      toEmail: normalizedNewEmail,
      toName: user.name,
      rawToken,
      expiresAt,
      idempotencyKey: `email-change:${user._id.toString()}:${String(now.getTime())}`,
    });

    if (delivery.configured && !delivery.accepted) {
      const prevEmail = previousDoc.pendingEmail ?? null;
      const prevHash = previousDoc.pendingEmailTokenHash ?? null;
      const prevExp = previousDoc.pendingEmailExpiresAt ?? null;
      const restorePrevious =
        Boolean(prevEmail) && Boolean(prevHash) && prevExp !== null && new Date(prevExp) > now;

      await UserModel.updateOne(
        { _id: user._id, pendingEmailTokenHash: tokenHash },
        {
          $set: {
            pendingEmail: restorePrevious ? prevEmail : null,
            pendingEmailTokenHash: restorePrevious ? prevHash : null,
            pendingEmailExpiresAt: restorePrevious ? prevExp : null,
            pendingEmailSentAt: null,
          },
        },
      ).catch(() => undefined);

      await this.auditService.record({
        actorUserId: user._id,
        action: 'USER_EMAIL_CHANGE_EMAIL_FAILED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: delivery.reason ?? 'provider_delivery_failed' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });

      throw new AppError(
        503,
        'EMAIL_DELIVERY_FAILED',
        'Unable to deliver email confirmation link at this time. Your current email has not changed.',
      );
    }

    await this.auditService.record({
      actorUserId: user._id,
      action: 'USER_EMAIL_CHANGE_REQUESTED',
      targetType: 'User',
      targetId: user._id.toString(),
      metadata: {
        emailDelivered: delivery.accepted,
        channel: delivery.channel,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return {
      accepted: true,
      pendingEmailMasked: maskEmail(normalizedNewEmail),
      message: delivery.configured
        ? 'A confirmation link has been sent to your new email address. Your current email remains active until verified.'
        : 'Pending email change recorded. Configure email delivery in production to transmit confirmation links.',
      emailDelivery: {
        channel: delivery.channel,
        configured: delivery.configured,
        accepted: delivery.accepted,
        sent: delivery.sent,
      },
    };
  }

  async verifyEmailChange(
    input: VerifyEmailChangeInput,
    ctx: RequestMetaContext,
  ): Promise<EmailChangeVerifyResult> {
    const now = new Date();
    const tokenHash = hashEmailChangeToken(input.token, this.env.REFRESH_TOKEN_SECRET);

    const candidate = await UserModel.findOne({ pendingEmailTokenHash: tokenHash })
      .select('+pendingEmailTokenHash')
      .lean();

    if (!candidate) {
      throw new AppError(
        400,
        'INVALID_OR_EXPIRED_EMAIL_CHANGE_TOKEN',
        'This email confirmation link is invalid or has already been used.',
      );
    }

    if (candidate.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (candidate.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account is no longer active.');
    }

    if (
      !candidate.pendingEmail ||
      !candidate.pendingEmailExpiresAt ||
      new Date(candidate.pendingEmailExpiresAt) <= now
    ) {
      await this.auditService.record({
        actorUserId: candidate._id,
        action: 'USER_EMAIL_CHANGE_FAILED',
        targetType: 'User',
        targetId: candidate._id.toString(),
        metadata: { reason: 'token_expired' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(
        400,
        'INVALID_OR_EXPIRED_EMAIL_CHANGE_TOKEN',
        'This email confirmation link has expired. Please request a new email change.',
      );
    }

    const conflictingUser = await UserModel.findOne({
      email: candidate.pendingEmail,
      _id: { $ne: candidate._id },
    })
      .select('_id')
      .lean();

    if (conflictingUser) {
      throw new AppError(
        409,
        'EMAIL_ALREADY_EXISTS',
        'That email address is already associated with another account.',
      );
    }

    let updated;
    try {
      updated = await UserModel.findOneAndUpdate(
        {
          _id: candidate._id,
          pendingEmailTokenHash: tokenHash,
          pendingEmail: candidate.pendingEmail,
          pendingEmailExpiresAt: { $gt: now },
          accountStatus: 'active',
        },
        {
          $set: {
            email: candidate.pendingEmail,
            emailVerified: true,
            emailVerifiedAt: now,
            pendingEmail: null,
            pendingEmailTokenHash: null,
            pendingEmailExpiresAt: null,
            pendingEmailSentAt: null,
          },
          $inc: { tokenVersion: 1 },
        },
        { returnDocument: 'after', runValidators: true },
      ).lean();
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'EMAIL_ALREADY_EXISTS',
          'That email address is already associated with another account.',
        );
      }
      throw err;
    }

    if (!updated) {
      throw new AppError(
        400,
        'INVALID_OR_EXPIRED_EMAIL_CHANGE_TOKEN',
        'This email confirmation link is invalid or has already been used.',
      );
    }

    const revokedSessions = await this.sessionRepo.revokeAllForUser(updated._id, now);
    await this.recoveryRepo.deleteByUserId(updated._id);

    await this.auditService.record({
      actorUserId: updated._id,
      action: 'USER_EMAIL_CHANGED',
      targetType: 'User',
      targetId: updated._id.toString(),
      metadata: {
        revokedSessions,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return {
      verified: true,
      email: updated.email,
      message: 'Your email address has been updated and prior sessions have been signed out.',
    };
  }

  async deleteAccount(
    userId: string,
    input: DeleteAccountInput,
    ctx: RequestMetaContext,
  ): Promise<AccountDeletionResult> {
    const user = await UserModel.findById(userId).select('+passwordHash').lean();
    if (!user || user.accountStatus === 'deleted') {
      throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Authentication session is no longer valid.');
    }

    if (user.role !== 'member') {
      throw new AppError(
        403,
        'FORBIDDEN',
        user.role === 'super_admin'
          ? 'Super-admin accounts cannot be deleted through HTTP endpoints.'
          : 'Self-service account deletion is restricted to member accounts.',
      );
    }

    const passwordValid = await verifyPassword(user.passwordHash, input.currentPassword);
    if (!passwordValid) {
      await this.auditService.record({
        actorUserId: user._id,
        action: 'USER_ACCOUNT_DELETION_FAILED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'invalid_current_password' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
    }

    const now = new Date();
    const originalEmail = user.email;
    const originalName = user.name;
    const anonymizedEmail = `deleted.${user._id.toString()}.${String(now.getTime())}@deleted.gymmy.invalid`;
    const unusablePasswordHash = await hashPassword(randomBytes(32).toString('hex'));

    const executeDeletion = async (
      session?: ClientSession,
    ): Promise<{ revokedSessions: number }> => {
      const subCheck = await this.subscriptionGuard.verifyAndPrepareAccountDeletion(
        user._id,
        session,
      );
      if (!subCheck.canDelete) {
        const code = subCheck.reasonCode ?? 'SUBSCRIPTION_CANCEL_REQUIRED';
        throw new AppError(
          409,
          code,
          subCheck.message ??
            'Active recurring billing must be cancelled with the payment provider before deleting this account.',
        );
      }

      const deletedDoc = await UserModel.findOneAndUpdate(
        {
          _id: user._id,
          accountStatus: { $ne: 'deleted' },
          role: 'member',
        },
        {
          $set: {
            name: 'Deleted Member',
            email: anonymizedEmail,
            passwordHash: unusablePasswordHash,
            emailVerified: false,
            emailVerifiedAt: null,
            emailVerificationTokenHash: null,
            emailVerificationExpiresAt: null,
            emailVerificationSentAt: null,
            passwordResetTokenHash: null,
            passwordResetExpiresAt: null,
            passwordResetSentAt: null,
            pendingEmail: null,
            pendingEmailTokenHash: null,
            pendingEmailExpiresAt: null,
            pendingEmailSentAt: null,
            fitnessLevel: 'Beginner',
            preferredEnvironment: 'Hybrid',
            weeklyGoalSessions: 3,
            activeEnrollmentCount: 0,
            accountStatus: 'deleted',
            deletedAt: now,
            anonymizedAt: now,
          },
          $inc: { tokenVersion: 1 },
        },
        {
          returnDocument: 'after',
          ...(session ? { session } : {}),
        },
      ).lean();

      if (!deletedDoc) {
        throw new AppError(409, 'ACCOUNT_ALREADY_DELETED', 'Account has already been deleted.');
      }

      const revokedSessions = await this.sessionRepo.revokeAllForUser(user._id, now, session);
      await this.recoveryRepo.deleteByUserId(user._id, session);
      await ProgramEnrollmentModel.deleteMany(
        { userId: user._id },
        session ? { session } : undefined,
      );
      return { revokedSessions };
    };

    let revokedSessions = 0;
    try {
      const txResult = await runInMongoTransaction((session) => executeDeletion(session));
      revokedSessions = txResult.revokedSessions;
    } catch (err) {
      if (
        err instanceof AppError &&
        (err.code === 'SUBSCRIPTION_CANCEL_REQUIRED' ||
          err.code === 'PROVIDER_CANCELLATION_UNAVAILABLE')
      ) {
        await this.auditService.record({
          actorUserId: user._id,
          action: 'USER_ACCOUNT_DELETION_BLOCKED',
          targetType: 'User',
          targetId: user._id.toString(),
          metadata: { reason: err.code },
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        });
      }
      throw err;
    }

    await this.auditService.record({
      actorUserId: user._id,
      action: 'USER_ACCOUNT_DELETED',
      targetType: 'User',
      targetId: user._id.toString(),
      metadata: {
        previousRole: user.role,
        previousStatus: user.accountStatus,
        anonymized: true,
        revokedSessions,
        financialRecordsPreserved: true,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    await this.emailService
      .sendAccountDeletedNotification({
        toEmail: originalEmail,
        toName: originalName,
        occurredAt: now,
        idempotencyKey: `acct-deleted:${user._id.toString()}:${String(now.getTime())}`,
      })
      .catch(() => undefined);

    return {
      deleted: true,
      anonymized: true,
      financialRecordsRetained: true,
      message:
        'Your account has been deleted, active sessions have been revoked, and personal profile data has been removed.',
    };
  }
}
