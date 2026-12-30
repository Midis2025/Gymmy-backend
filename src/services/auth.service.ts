import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { hashPassword, verifyDummyPassword, verifyPassword } from '@/lib/auth/password.utils';
import {
  decryptRecoveryPayload,
  deriveRecoveryEncryptionKey,
  encryptRecoveryPayload,
  generateCsrfToken,
  generatePasswordResetToken,
  generateRefreshToken,
  generateVerificationToken,
  hashAccountIdentifier,
  hashIdempotencyKey,
  hashPasswordResetToken,
  hashRefreshToken,
  hashVerificationToken,
  parseDurationToMs,
  signAccessToken,
  validateIdempotencyKey,
} from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { enforceRateLimit } from '@/lib/http/rateLimit';
import { toUserPublicDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import type {
  ChangePasswordInput,
  ForgotPasswordInput,
  LoginInput,
  RegisterInput,
  ResendVerificationInput,
  ResetPasswordInput,
  VerifyEmailInput,
} from '@/lib/validation/auth.validation';
import type { IRefreshRecovery } from '@/models/refresh-recovery.model';
import type { ISession } from '@/models/session.model';
import { UserModel, normalizeEmail, type IUser } from '@/models/user.model';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionRepository } from '@/repositories/session.repository';
import type { EmailDeliveryResult, SessionItemDto, UserPublicDto } from '@/types/api';
import { AuditLogService } from './audit-log.service';
import { EmailService } from './email.service';

export interface EmailVerificationHook {
  onUserRegistered(user: UserPublicDto): Promise<void>;
}

const noopEmailVerificationHook: EmailVerificationHook = {
  onUserRegistered: () => Promise.resolve(),
};

export interface RequestMetaContext {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface RefreshOptions {
  idempotencyKey?: string | undefined;
}

export interface IssuedAuthTokens {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  rememberMe: boolean;
}

export interface AuthSessionResult {
  user: UserPublicDto;
  tokens: IssuedAuthTokens;
  restrictedSession?: boolean;
  recovered?: boolean;
}

export interface RegisterResult {
  user: UserPublicDto;
  verificationRequired: true;
  restrictedSession: true;
  tokens: IssuedAuthTokens;
  emailDelivery?: Pick<EmailDeliveryResult, 'channel' | 'configured' | 'accepted' | 'sent'>;
}

export interface VerifyEmailResult {
  verified: true;
  message: string;
}

export interface GenericEmailActionResult {
  accepted: true;
  message: string;
}

export interface ResetPasswordResult {
  reset: true;
  message: string;
}

interface InFlightRefreshEntry {
  idempotencyKey: string | null;
  promise: Promise<AuthSessionResult>;
}

const NON_REMEMBER_ME_MAX_TTL_MS = 24 * 60 * 60 * 1000;
const IN_FLIGHT_POLL_INTERVAL_MS = 25;
const IN_FLIGHT_POLL_MAX_ATTEMPTS = 12;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

export class AuthService {
  private readonly inFlightRefreshes = new Map<string, InFlightRefreshEntry>();

  constructor(
    private readonly env: AppEnv,
    private readonly sessionRepo = new SessionRepository(),
    private readonly auditService = new AuditLogService(),
    private readonly verificationHook: EmailVerificationHook = noopEmailVerificationHook,
    private readonly recoveryRepo = new RefreshRecoveryRepository(),
    private readonly emailService = new EmailService(env),
  ) {}

  private computeSessionExpiry(now: Date, rememberMe: boolean): Date {
    const configuredTtlMs = parseDurationToMs(this.env.REFRESH_TOKEN_EXPIRES_IN);
    const effectiveTtlMs = rememberMe
      ? configuredTtlMs
      : Math.min(configuredTtlMs, NON_REMEMBER_ME_MAX_TTL_MS);
    return new Date(now.getTime() + effectiveTtlMs);
  }

  private computeBoundIdempotencyHash(session: ISession, validatedIdemKey: string): string {
    return hashIdempotencyKey(
      validatedIdemKey,
      {
        userId: session.userId.toString(),
        sourceSessionId: session._id.toString(),
        familyId: session.familyId,
      },
      this.env.REFRESH_TOKEN_SECRET,
    );
  }

  async issueSessionForUser(
    user: IUser,
    ctx: RequestMetaContext,
    rememberMe = true,
    auditAction = 'AUTH_LOGIN_SUCCESS',
  ): Promise<AuthSessionResult> {
    const now = new Date();
    const sessionId = new Types.ObjectId();
    const familyId = randomUUID();
    const rawRefreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(rawRefreshToken, this.env.REFRESH_TOKEN_SECRET);
    const expiresAt = this.computeSessionExpiry(now, rememberMe);

    await this.sessionRepo.create({
      sessionId,
      userId: user._id,
      refreshTokenHash,
      familyId,
      expiresAt,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    const accessToken = signAccessToken(
      {
        userId: user._id.toString(),
        sessionId: sessionId.toString(),
        tokenVersion: user.tokenVersion,
        role: user.role,
      },
      this.env,
    );
    const csrfToken = generateCsrfToken();

    await this.auditService.record({
      actorUserId: user._id,
      action: auditAction,
      targetType: 'Session',
      targetId: sessionId.toString(),
      metadata: { familyId, rememberMe },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return {
      user: toUserPublicDto(user),
      tokens: {
        accessToken,
        refreshToken: rawRefreshToken,
        csrfToken,
        rememberMe,
      },
    };
  }

  async register(input: RegisterInput, ctx: RequestMetaContext): Promise<RegisterResult> {
    const normalizedEmail = normalizeEmail(input.email);

    const existing = await UserModel.findOne({ email: normalizedEmail }).select('_id').lean();
    if (existing) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
    }

    const passwordHash = await hashPassword(input.password);
    const now = new Date();
    const rawVerificationToken = generateVerificationToken();
    const verificationTokenHash = hashVerificationToken(
      rawVerificationToken,
      this.env.REFRESH_TOKEN_SECRET,
    );
    const verificationExpiresAt = new Date(
      now.getTime() + (this.env.EMAIL_VERIFICATION_TTL_MS ?? 1_800_000),
    );

    let createdUser;
    try {
      createdUser = await UserModel.create({
        name: input.name.trim(),
        email: normalizedEmail,
        passwordHash,
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
        emailVerifiedAt: null,
        emailVerificationTokenHash: verificationTokenHash,
        emailVerificationExpiresAt: verificationExpiresAt,
        emailVerificationSentAt: now,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'EMAIL_ALREADY_EXISTS',
          'An account with this email already exists.',
        );
      }
      throw err;
    }

    const userDto = toUserPublicDto(createdUser);

    await this.auditService.record({
      actorUserId: createdUser._id,
      action: 'AUTH_REGISTER_SUCCESS',
      targetType: 'User',
      targetId: createdUser._id.toString(),
      metadata: {
        role: createdUser.role,
        accountStatus: createdUser.accountStatus,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    const delivery = await this.emailService.sendEmailVerification({
      toEmail: createdUser.email,
      toName: createdUser.name,
      rawToken: rawVerificationToken,
      expiresAt: verificationExpiresAt,
      idempotencyKey: `verify-reg:${createdUser._id.toString()}:${String(now.getTime())}`,
    });

    if (delivery.configured && !delivery.accepted) {
      // Clear cooldown timestamp so transient provider outages do not block user resend attempts
      await UserModel.updateOne(
        { _id: createdUser._id },
        { $set: { emailVerificationSentAt: null } },
      ).catch(() => undefined);
      await this.auditService.record({
        actorUserId: createdUser._id,
        action: 'AUTH_VERIFICATION_EMAIL_FAILED',
        targetType: 'User',
        targetId: createdUser._id.toString(),
        metadata: { reason: delivery.reason ?? 'provider_delivery_failed' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
    }

    await this.verificationHook.onUserRegistered(userDto);

    const sessionResult = await this.issueSessionForUser(
      createdUser.toObject(),
      ctx,
      true,
      'AUTH_REGISTER_SESSION_ISSUED',
    );

    return {
      user: sessionResult.user,
      verificationRequired: true,
      restrictedSession: true,
      tokens: sessionResult.tokens,
      emailDelivery: {
        channel: delivery.channel,
        configured: delivery.configured,
        accepted: delivery.accepted,
        sent: delivery.sent,
      },
    };
  }

  async verifyEmail(input: VerifyEmailInput, ctx: RequestMetaContext): Promise<VerifyEmailResult> {
    const now = new Date();
    const tokenHash = hashVerificationToken(input.token, this.env.REFRESH_TOKEN_SECRET);

    const verifiedUser = await UserModel.findOneAndUpdate(
      {
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: { $gt: now },
        accountStatus: { $nin: ['suspended', 'deleted'] },
      },
      {
        $set: {
          emailVerified: true,
          emailVerifiedAt: now,
          accountStatus: 'active',
          emailVerificationTokenHash: null,
          emailVerificationExpiresAt: null,
        },
      },
      { returnDocument: 'after' },
    );

    if (!verifiedUser) {
      const candidate = await UserModel.findOne({ emailVerificationTokenHash: tokenHash })
        .select('accountStatus emailVerificationExpiresAt')
        .lean();

      if (candidate?.accountStatus === 'suspended') {
        await this.auditService.record({
          actorUserId: candidate._id,
          action: 'AUTH_EMAIL_VERIFICATION_BLOCKED',
          targetType: 'User',
          targetId: candidate._id.toString(),
          metadata: { reason: 'account_suspended' },
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        });
        throw new AppError(
          403,
          'ACCOUNT_SUSPENDED',
          'Your account has been suspended. Please contact support.',
        );
      }

      if (candidate) {
        await this.auditService.record({
          actorUserId: candidate._id,
          action: 'AUTH_EMAIL_VERIFICATION_FAILED',
          targetType: 'User',
          targetId: candidate._id.toString(),
          metadata: { reason: 'token_expired' },
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        });
      }

      throw new AppError(
        400,
        'INVALID_OR_EXPIRED_VERIFICATION_TOKEN',
        'This verification link is invalid or has expired. Please request a new one.',
      );
    }

    await this.auditService.record({
      actorUserId: verifiedUser._id,
      action: 'AUTH_EMAIL_VERIFIED',
      targetType: 'User',
      targetId: verifiedUser._id.toString(),
      metadata: { role: verifiedUser.role },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return {
      verified: true,
      message: 'Email verified successfully. You can now sign in.',
    };
  }

  async resendVerification(
    input: ResendVerificationInput,
    ctx: RequestMetaContext,
  ): Promise<GenericEmailActionResult> {
    const normalizedEmail = normalizeEmail(input.email);
    const accountHash = hashAccountIdentifier(normalizedEmail, this.env.REFRESH_TOKEN_SECRET);

    // Enforce per-account hourly rate limit BEFORE database lookup to eliminate enumeration via 429 side-channel
    await enforceRateLimit(accountHash, {
      windowMs: 3_600_000,
      max: this.env.EMAIL_VERIFICATION_RESEND_MAX_PER_HOUR ?? 5,
      keyPrefix: 'auth-resend-verify-acct',
    });

    const user = await UserModel.findOne({ email: normalizedEmail })
      .select('_id name email emailVerified accountStatus emailVerificationSentAt')
      .lean();

    if (user && !user.emailVerified && user.accountStatus === 'pending_verification') {
      const now = new Date();
      const cooldownMs = this.env.EMAIL_VERIFICATION_COOLDOWN_MS ?? 60_000;
      const cooldownCutoff = new Date(now.getTime() - cooldownMs);
      const rawVerificationToken = generateVerificationToken();
      const verificationTokenHash = hashVerificationToken(
        rawVerificationToken,
        this.env.REFRESH_TOKEN_SECRET,
      );
      const verificationExpiresAt = new Date(
        now.getTime() + (this.env.EMAIL_VERIFICATION_TTL_MS ?? 1_800_000),
      );

      // Atomic cooldown claim prevents concurrent double-sends from overwriting each other's tokens
      const previousDoc = await UserModel.findOneAndUpdate(
        {
          _id: user._id,
          emailVerified: false,
          accountStatus: 'pending_verification',
          $or: [
            { emailVerificationSentAt: null },
            { emailVerificationSentAt: { $exists: false } },
            { emailVerificationSentAt: { $lte: cooldownCutoff } },
          ],
        },
        {
          $set: {
            emailVerificationTokenHash: verificationTokenHash,
            emailVerificationExpiresAt: verificationExpiresAt,
            emailVerificationSentAt: now,
          },
        },
        { returnDocument: 'before' },
      )
        .select('+emailVerificationTokenHash emailVerificationExpiresAt')
        .lean();

      if (!previousDoc) {
        await this.auditService.record({
          actorUserId: user._id,
          action: 'AUTH_VERIFICATION_RESEND_COOLDOWN',
          targetType: 'User',
          targetId: user._id.toString(),
          metadata: {},
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        });
      } else {
        const delivery = await this.emailService.sendResendVerification({
          toEmail: user.email,
          toName: user.name,
          rawToken: rawVerificationToken,
          expiresAt: verificationExpiresAt,
          idempotencyKey: `verify-resend:${user._id.toString()}:${String(now.getTime())}`,
        });

        if (delivery.configured && !delivery.accepted) {
          const prevHash = previousDoc.emailVerificationTokenHash ?? null;
          const prevExp = previousDoc.emailVerificationExpiresAt ?? null;
          const restorePrevious = Boolean(prevHash) && prevExp !== null && new Date(prevExp) > now;

          await UserModel.updateOne(
            { _id: user._id, emailVerificationTokenHash: verificationTokenHash },
            {
              $set: {
                emailVerificationTokenHash: restorePrevious ? prevHash : null,
                emailVerificationExpiresAt: restorePrevious ? prevExp : null,
                emailVerificationSentAt: null,
              },
            },
          ).catch(() => undefined);
          await this.auditService.record({
            actorUserId: user._id,
            action: 'AUTH_VERIFICATION_EMAIL_FAILED',
            targetType: 'User',
            targetId: user._id.toString(),
            metadata: { reason: delivery.reason ?? 'provider_delivery_failed' },
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
          });
        } else {
          await this.auditService.record({
            actorUserId: user._id,
            action: 'AUTH_VERIFICATION_RESENT',
            targetType: 'User',
            targetId: user._id.toString(),
            metadata: { channel: delivery.channel, accepted: delivery.accepted },
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
          });
        }
      }
    }

    return {
      accepted: true,
      message: 'If an unverified account exists for this email, a verification link has been sent.',
    };
  }

  async forgotPassword(
    input: ForgotPasswordInput,
    ctx: RequestMetaContext,
  ): Promise<GenericEmailActionResult> {
    const normalizedEmail = normalizeEmail(input.email);
    const accountHash = hashAccountIdentifier(normalizedEmail, this.env.REFRESH_TOKEN_SECRET);

    // Enforce per-account hourly rate limit BEFORE database lookup to eliminate enumeration via 429 side-channel
    await enforceRateLimit(accountHash, {
      windowMs: 3_600_000,
      max: this.env.PASSWORD_RESET_MAX_PER_HOUR ?? 5,
      keyPrefix: 'auth-forgot-pwd-acct',
    });

    const user = await UserModel.findOne({ email: normalizedEmail })
      .select('_id name email accountStatus passwordResetSentAt')
      .lean();

    if (user && user.accountStatus !== 'suspended' && user.accountStatus !== 'deleted') {
      const now = new Date();
      const cooldownMs = this.env.PASSWORD_RESET_COOLDOWN_MS ?? 60_000;
      const cooldownCutoff = new Date(now.getTime() - cooldownMs);
      const rawResetToken = generatePasswordResetToken();
      const resetTokenHash = hashPasswordResetToken(rawResetToken, this.env.REFRESH_TOKEN_SECRET);
      const resetExpiresAt = new Date(
        now.getTime() + (this.env.PASSWORD_RESET_TTL_MS ?? 1_800_000),
      );

      // Atomic cooldown claim prevents concurrent double-sends from overwriting each other's tokens
      const previousDoc = await UserModel.findOneAndUpdate(
        {
          _id: user._id,
          accountStatus: { $nin: ['suspended', 'deleted'] },
          $or: [
            { passwordResetSentAt: null },
            { passwordResetSentAt: { $exists: false } },
            { passwordResetSentAt: { $lte: cooldownCutoff } },
          ],
        },
        {
          $set: {
            passwordResetTokenHash: resetTokenHash,
            passwordResetExpiresAt: resetExpiresAt,
            passwordResetSentAt: now,
          },
        },
        { returnDocument: 'before' },
      )
        .select('+passwordResetTokenHash passwordResetExpiresAt')
        .lean();

      if (!previousDoc) {
        await this.auditService.record({
          actorUserId: user._id,
          action: 'AUTH_PASSWORD_RESET_COOLDOWN',
          targetType: 'User',
          targetId: user._id.toString(),
          metadata: {},
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        });
      } else {
        const delivery = await this.emailService.sendPasswordReset({
          toEmail: user.email,
          toName: user.name,
          rawToken: rawResetToken,
          expiresAt: resetExpiresAt,
          idempotencyKey: `pwd-reset:${user._id.toString()}:${String(now.getTime())}`,
        });

        if (delivery.configured && !delivery.accepted) {
          const prevHash = previousDoc.passwordResetTokenHash ?? null;
          const prevExp = previousDoc.passwordResetExpiresAt ?? null;
          const restorePrevious = Boolean(prevHash) && prevExp !== null && new Date(prevExp) > now;

          await UserModel.updateOne(
            { _id: user._id, passwordResetTokenHash: resetTokenHash },
            {
              $set: {
                passwordResetTokenHash: restorePrevious ? prevHash : null,
                passwordResetExpiresAt: restorePrevious ? prevExp : null,
                passwordResetSentAt: null,
              },
            },
          ).catch(() => undefined);
          await this.auditService.record({
            actorUserId: user._id,
            action: 'AUTH_PASSWORD_RESET_EMAIL_FAILED',
            targetType: 'User',
            targetId: user._id.toString(),
            metadata: { reason: delivery.reason ?? 'provider_delivery_failed' },
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
          });
        } else {
          await this.auditService.record({
            actorUserId: user._id,
            action: 'AUTH_PASSWORD_RESET_REQUESTED',
            targetType: 'User',
            targetId: user._id.toString(),
            metadata: { channel: delivery.channel, accepted: delivery.accepted },
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
          });
        }
      }
    }

    return {
      accepted: true,
      message: 'If an account matches this email, a password reset link has been sent.',
    };
  }

  async resetPassword(
    input: ResetPasswordInput,
    ctx: RequestMetaContext,
  ): Promise<ResetPasswordResult> {
    const now = new Date();
    const tokenHash = hashPasswordResetToken(input.token, this.env.REFRESH_TOKEN_SECRET);
    const newPasswordHash = await hashPassword(input.newPassword);

    const updatedUser = await UserModel.findOneAndUpdate(
      {
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { $gt: now },
        accountStatus: { $nin: ['suspended', 'deleted'] },
      },
      {
        $set: {
          passwordHash: newPasswordHash,
          passwordChangedAt: now,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
        },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: 'after' },
    );

    if (!updatedUser) {
      const candidate = await UserModel.findOne({ passwordResetTokenHash: tokenHash })
        .select('accountStatus passwordResetExpiresAt')
        .lean();

      if (candidate?.accountStatus === 'suspended') {
        await this.auditService.record({
          actorUserId: candidate._id,
          action: 'AUTH_PASSWORD_RESET_BLOCKED',
          targetType: 'User',
          targetId: candidate._id.toString(),
          metadata: { reason: 'account_suspended' },
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        });
        throw new AppError(
          403,
          'ACCOUNT_SUSPENDED',
          'Your account has been suspended. Please contact support.',
        );
      }

      if (candidate) {
        await this.auditService.record({
          actorUserId: candidate._id,
          action: 'AUTH_PASSWORD_RESET_FAILED',
          targetType: 'User',
          targetId: candidate._id.toString(),
          metadata: { reason: 'token_expired' },
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
        });
      }

      throw new AppError(
        400,
        'INVALID_OR_EXPIRED_RESET_TOKEN',
        'This password reset link is invalid or has expired. Please request a new one.',
      );
    }

    const revokedSessions = await this.sessionRepo.revokeAllForUser(updatedUser._id, now);
    await this.recoveryRepo.deleteByUserId(updatedUser._id);

    await this.auditService.record({
      actorUserId: updatedUser._id,
      action: 'AUTH_PASSWORD_RESET_SUCCESS',
      targetType: 'User',
      targetId: updatedUser._id.toString(),
      metadata: { revokedSessions },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    await this.emailService
      .sendPasswordChangedNotification({
        toEmail: updatedUser.email,
        toName: updatedUser.name,
        source: 'password_reset',
        occurredAt: now,
        idempotencyKey: `pwd-changed-reset:${updatedUser._id.toString()}:${String(now.getTime())}`,
      })
      .catch(() => undefined);

    return {
      reset: true,
      message: 'Your password has been reset. Please sign in with your new password.',
    };
  }

  async login(input: LoginInput, ctx: RequestMetaContext): Promise<AuthSessionResult> {
    const normalizedEmail = normalizeEmail(input.email);
    const user = await UserModel.findOne({ email: normalizedEmail }).select('+passwordHash');

    if (!user) {
      await verifyDummyPassword(input.password);
      await this.auditService.record({
        actorUserId: null,
        action: 'AUTH_LOGIN_FAILED',
        targetType: 'User',
        targetId: null,
        metadata: { reason: 'invalid_credentials' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const passwordValid = await verifyPassword(user.passwordHash, input.password);
    if (!passwordValid) {
      await this.auditService.record({
        actorUserId: user._id,
        action: 'AUTH_LOGIN_FAILED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'invalid_credentials' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    if (user.accountStatus === 'suspended') {
      await this.auditService.record({
        actorUserId: user._id,
        action: 'AUTH_LOGIN_BLOCKED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'account_suspended' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(
        403,
        'ACCOUNT_SUSPENDED',
        'Your account has been suspended. Please contact support.',
      );
    }

    if (user.accountStatus === 'deleted') {
      await this.auditService.record({
        actorUserId: user._id,
        action: 'AUTH_LOGIN_BLOCKED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'account_deleted' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const isPending = user.accountStatus === 'pending_verification' || !user.emailVerified;
    if (isPending && user.role !== 'member') {
      await this.auditService.record({
        actorUserId: user._id,
        action: 'AUTH_LOGIN_BLOCKED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'pending_verification' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(
        403,
        'EMAIL_VERIFICATION_REQUIRED',
        'Please verify your email address before logging in.',
      );
    }

    const sessionResult = await this.issueSessionForUser(
      user.toObject(),
      ctx,
      input.rememberMe,
      isPending ? 'AUTH_LOGIN_RESTRICTED_SUCCESS' : 'AUTH_LOGIN_SUCCESS',
    );

    return {
      ...sessionResult,
      restrictedSession: isPending,
    };
  }

  async refresh(
    rawRefreshToken: string | undefined,
    ctx: RequestMetaContext,
    options: RefreshOptions = {},
  ): Promise<AuthSessionResult> {
    if (!rawRefreshToken || rawRefreshToken.trim().length < 16) {
      throw new AppError(401, 'REFRESH_TOKEN_MISSING', 'Refresh token is missing or invalid.');
    }

    const validatedIdemKey =
      options.idempotencyKey !== undefined
        ? validateIdempotencyKey(options.idempotencyKey)
        : undefined;

    const tokenHash = hashRefreshToken(rawRefreshToken, this.env.REFRESH_TOKEN_SECRET);
    const inFlight = this.inFlightRefreshes.get(tokenHash);

    if (inFlight) {
      if (validatedIdemKey !== undefined && inFlight.idempotencyKey === validatedIdemKey) {
        return inFlight.promise;
      }
      throw new AppError(
        401,
        'REFRESH_IN_PROGRESS',
        'Session refresh is already in progress. Please use the latest session.',
      );
    }

    const executionPromise = this.executeRefresh(tokenHash, validatedIdemKey, ctx);
    this.inFlightRefreshes.set(tokenHash, {
      idempotencyKey: validatedIdemKey ?? null,
      promise: executionPromise,
    });

    try {
      return await executionPromise;
    } finally {
      this.inFlightRefreshes.delete(tokenHash);
    }
  }

  private async executeRefresh(
    tokenHash: string,
    validatedIdemKey: string | undefined,
    ctx: RequestMetaContext,
  ): Promise<AuthSessionResult> {
    const now = new Date();
    const initialSession = await this.sessionRepo.findByRefreshTokenHash(tokenHash);
    if (!initialSession) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh session is invalid.');
    }

    const boundIdemKeyHash =
      validatedIdemKey !== undefined
        ? this.computeBoundIdempotencyHash(initialSession, validatedIdemKey)
        : null;

    if (initialSession.rotationStatus === 'active' && initialSession.revokedAt === null) {
      if (initialSession.expiresAt <= now) {
        throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh session has expired.');
      }

      const nextSessionId = new Types.ObjectId();
      const leaseExpiresAt = new Date(now.getTime() + this.env.REFRESH_ROTATION_LEASE_MS);
      const claimed = await this.sessionRepo.claimActiveForRotation(
        tokenHash,
        nextSessionId,
        now,
        leaseExpiresAt,
        boundIdemKeyHash,
      );

      if (claimed) {
        return this.performRotation(claimed, nextSessionId, boundIdemKeyHash, now, ctx);
      }

      const refreshedView = await this.sessionRepo.findByRefreshTokenHash(tokenHash);
      if (!refreshedView) {
        throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh session is invalid.');
      }
      return this.handleNonActiveSession(
        refreshedView,
        tokenHash,
        boundIdemKeyHash,
        new Date(),
        ctx,
      );
    }

    return this.handleNonActiveSession(initialSession, tokenHash, boundIdemKeyHash, now, ctx);
  }

  private async performRotation(
    claimedSession: ISession,
    nextSessionId: Types.ObjectId,
    boundIdemKeyHash: string | null,
    now: Date,
    ctx: RequestMetaContext,
  ): Promise<AuthSessionResult> {
    let user;
    try {
      user = await UserModel.findById(claimedSession.userId);
    } catch (err) {
      await this.sessionRepo.rollbackClaim(claimedSession._id, nextSessionId);
      throw err;
    }

    if (!user) {
      await this.sessionRepo.revokeFamily(claimedSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(claimedSession.familyId);
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Account no longer exists.');
    }

    if (user.accountStatus === 'suspended') {
      await this.sessionRepo.revokeFamily(claimedSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(claimedSession.familyId);
      await this.auditService.record({
        actorUserId: user._id,
        action: 'AUTH_REFRESH_BLOCKED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'account_suspended', familyId: claimedSession.familyId },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }

    if (user.accountStatus === 'deleted') {
      await this.sessionRepo.revokeFamily(claimedSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(claimedSession.familyId);
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Account is no longer active.');
    }

    const isRestrictedMember =
      user.role === 'member' && user.accountStatus === 'pending_verification';
    if (user.accountStatus !== 'active' && !isRestrictedMember) {
      await this.sessionRepo.revokeFamily(claimedSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(claimedSession.familyId);
      throw new AppError(403, 'ACCOUNT_INACTIVE', 'Account is not active.');
    }

    if (user.passwordChangedAt && claimedSession.createdAt < user.passwordChangedAt) {
      await this.sessionRepo.revokeFamily(claimedSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(claimedSession.familyId);
      throw new AppError(401, 'SESSION_REVOKED', 'Session invalidated due to password change.');
    }

    const configuredFullTtlMs = parseDurationToMs(this.env.REFRESH_TOKEN_EXPIRES_IN);
    const originalTtlMs = claimedSession.expiresAt.getTime() - claimedSession.createdAt.getTime();
    const rememberMe = originalTtlMs >= configuredFullTtlMs - 5000;

    const newRawRefreshToken = generateRefreshToken();
    const newRefreshTokenHash = hashRefreshToken(newRawRefreshToken, this.env.REFRESH_TOKEN_SECRET);
    const newExpiresAt = this.computeSessionExpiry(now, rememberMe);

    if (boundIdemKeyHash !== null) {
      const recoveryKey = deriveRecoveryEncryptionKey(this.env);
      const encrypted = encryptRecoveryPayload(
        { refreshToken: newRawRefreshToken, rememberMe },
        {
          userId: user._id.toString(),
          sourceSessionId: claimedSession._id.toString(),
          targetSessionId: nextSessionId.toString(),
          familyId: claimedSession.familyId,
          idempotencyKeyHash: boundIdemKeyHash,
        },
        recoveryKey,
      );
      const recoveryExpiresAt = new Date(
        Math.min(newExpiresAt.getTime(), now.getTime() + this.env.REFRESH_RECOVERY_TTL_MS),
      );

      try {
        await this.recoveryRepo.create({
          userId: user._id,
          sourceSessionId: claimedSession._id,
          targetSessionId: nextSessionId,
          familyId: claimedSession.familyId,
          idempotencyKeyHash: boundIdemKeyHash,
          encryptedCiphertext: encrypted.encryptedCiphertext,
          encryptedIv: encrypted.encryptedIv,
          encryptedAuthTag: encrypted.encryptedAuthTag,
          expiresAt: recoveryExpiresAt,
        });
      } catch (err) {
        await this.sessionRepo.rollbackClaim(claimedSession._id, nextSessionId);
        throw err;
      }
    }

    try {
      await this.sessionRepo.create({
        sessionId: nextSessionId,
        userId: user._id,
        refreshTokenHash: newRefreshTokenHash,
        familyId: claimedSession.familyId,
        expiresAt: newExpiresAt,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
    } catch (err) {
      if (boundIdemKeyHash !== null) {
        await this.recoveryRepo.deleteBySourceSessionId(claimedSession._id).catch(() => undefined);
      }
      await this.sessionRepo.rollbackClaim(claimedSession._id, nextSessionId);
      throw err;
    }

    const finalized = await this.sessionRepo.completeRotation(claimedSession._id, nextSessionId);
    if (!finalized) {
      await this.sessionRepo.revokeOrphanedSessionById(nextSessionId, new Date());
      await this.recoveryRepo.deleteBySourceSessionId(claimedSession._id).catch(() => undefined);
      throw new AppError(401, 'SESSION_REVOKED', 'Refresh session has been revoked.');
    }

    await this.recoveryRepo.deleteByTargetSessionId(claimedSession._id).catch(() => undefined);

    const accessToken = signAccessToken(
      {
        userId: user._id.toString(),
        sessionId: nextSessionId.toString(),
        tokenVersion: user.tokenVersion,
        role: user.role,
      },
      this.env,
    );
    const csrfToken = generateCsrfToken();

    return {
      user: toUserPublicDto(user),
      tokens: {
        accessToken,
        refreshToken: newRawRefreshToken,
        csrfToken,
        rememberMe,
      },
    };
  }

  private async handleNonActiveSession(
    session: ISession,
    tokenHash: string,
    boundIdemKeyHash: string | null,
    now: Date,
    ctx: RequestMetaContext,
  ): Promise<AuthSessionResult> {
    if (session.rotationStatus === 'rotating') {
      return this.handleRotatingSession(session, tokenHash, boundIdemKeyHash, now, ctx);
    }

    if (session.rotationStatus === 'revoked') {
      throw new AppError(401, 'SESSION_REVOKED', 'Refresh session has been revoked.');
    }

    if (
      session.rotationStatus === 'rotated' ||
      (session.revokedAt !== null && session.replacedBySessionId !== null)
    ) {
      if (boundIdemKeyHash !== null) {
        const recovery = await this.recoveryRepo.findValidBySourceAndKey(
          session._id,
          boundIdemKeyHash,
          now,
        );
        if (
          recovery &&
          session.replacedBySessionId &&
          session.replacedBySessionId.equals(recovery.targetSessionId)
        ) {
          return this.recoverRotationFromRecord(session, recovery, boundIdemKeyHash, now, ctx);
        }
      }

      return this.triggerReplayRevocation(session, now, ctx);
    }

    if (session.revokedAt !== null) {
      throw new AppError(401, 'SESSION_REVOKED', 'Refresh session has been revoked.');
    }

    throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh session has expired.');
  }

  private async handleRotatingSession(
    initialRotating: ISession,
    tokenHash: string,
    boundIdemKeyHash: string | null,
    now: Date,
    ctx: RequestMetaContext,
  ): Promise<AuthSessionResult> {
    let current = initialRotating;

    if (boundIdemKeyHash !== null && current.rotationIdempotencyKeyHash === boundIdemKeyHash) {
      const immediate = await this.tryImmediateInFlightRecovery(
        current,
        boundIdemKeyHash,
        now,
        ctx,
      );
      if (immediate) {
        return immediate;
      }

      const initialLeaseActive =
        current.rotationLeaseExpiresAt !== null && current.rotationLeaseExpiresAt > now;

      if (initialLeaseActive) {
        for (let attempt = 0; attempt < IN_FLIGHT_POLL_MAX_ATTEMPTS; attempt++) {
          await sleep(IN_FLIGHT_POLL_INTERVAL_MS);
          const checkNow = new Date();
          const latest = await this.sessionRepo.findByRefreshTokenHash(tokenHash);
          if (!latest) {
            throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh session is invalid.');
          }
          current = latest;

          if (latest.rotationStatus === 'rotated') {
            const recovery = await this.recoveryRepo.findValidBySourceAndKey(
              latest._id,
              boundIdemKeyHash,
              checkNow,
            );
            if (
              recovery &&
              latest.replacedBySessionId &&
              latest.replacedBySessionId.equals(recovery.targetSessionId)
            ) {
              return this.recoverRotationFromRecord(
                latest,
                recovery,
                boundIdemKeyHash,
                checkNow,
                ctx,
              );
            }
            return this.triggerReplayRevocation(latest, checkNow, ctx);
          }

          if (latest.rotationStatus === 'revoked') {
            throw new AppError(401, 'SESSION_REVOKED', 'Refresh session has been revoked.');
          }

          if (latest.rotationStatus === 'active') {
            const nextSessionId = new Types.ObjectId();
            const leaseExpiresAt = new Date(
              checkNow.getTime() + this.env.REFRESH_ROTATION_LEASE_MS,
            );
            const claimed = await this.sessionRepo.claimActiveForRotation(
              tokenHash,
              nextSessionId,
              checkNow,
              leaseExpiresAt,
              boundIdemKeyHash,
            );
            if (claimed) {
              return this.performRotation(claimed, nextSessionId, boundIdemKeyHash, checkNow, ctx);
            }
          }

          const recovered = await this.tryImmediateInFlightRecovery(
            latest,
            boundIdemKeyHash,
            checkNow,
            ctx,
          );
          if (recovered) {
            return recovered;
          }
        }
      }
    }

    const checkNow = new Date();
    const leaseActive =
      current.rotationLeaseExpiresAt !== null && current.rotationLeaseExpiresAt > checkNow;

    if (leaseActive) {
      throw new AppError(
        401,
        'REFRESH_IN_PROGRESS',
        'Session refresh is already in progress. Please use the latest session.',
      );
    }

    const recoveryLeaseExpiresAt = new Date(
      checkNow.getTime() + this.env.REFRESH_ROTATION_LEASE_MS,
    );
    const staleClaim = await this.sessionRepo.claimStaleRotationForRecovery(
      current._id,
      current.replacedBySessionId,
      checkNow,
      recoveryLeaseExpiresAt,
    );

    if (!staleClaim) {
      throw new AppError(
        401,
        'REFRESH_IN_PROGRESS',
        'Session refresh is already in progress. Please use the latest session.',
      );
    }

    const hasExistingRecovery = await this.recoveryRepo.existsAnyForSourceSession(staleClaim._id);
    const existingTargetSession = staleClaim.replacedBySessionId
      ? await this.sessionRepo.findById(staleClaim.replacedBySessionId)
      : null;

    if (hasExistingRecovery) {
      if (boundIdemKeyHash !== null && staleClaim.rotationIdempotencyKeyHash === boundIdemKeyHash) {
        const immediate = await this.tryImmediateInFlightRecovery(
          staleClaim,
          boundIdemKeyHash,
          checkNow,
          ctx,
        );
        if (immediate) {
          return immediate;
        }
        if (existingTargetSession) {
          return this.triggerReplayRevocation(staleClaim, checkNow, ctx);
        }
      } else if (
        staleClaim.rotationIdempotencyKeyHash !== null &&
        staleClaim.rotationIdempotencyKeyHash !== boundIdemKeyHash
      ) {
        return this.triggerReplayRevocation(staleClaim, checkNow, ctx);
      }
    }

    if (existingTargetSession) {
      if (existingTargetSession.rotationStatus === 'active') {
        await this.sessionRepo.revokeOrphanedSessionById(existingTargetSession._id, checkNow);
      } else {
        return this.triggerReplayRevocation(staleClaim, checkNow, ctx);
      }
    }

    await this.recoveryRepo.deleteBySourceSessionId(staleClaim._id);

    const nextSessionId = new Types.ObjectId();
    const freshLeaseExpiresAt = new Date(checkNow.getTime() + this.env.REFRESH_ROTATION_LEASE_MS);
    const rebound = await this.sessionRepo.rebindStaleRotationForRetry(
      staleClaim._id,
      staleClaim.replacedBySessionId,
      nextSessionId,
      checkNow,
      freshLeaseExpiresAt,
      boundIdemKeyHash,
    );

    if (!rebound) {
      throw new AppError(
        401,
        'REFRESH_IN_PROGRESS',
        'Session refresh is already in progress. Please use the latest session.',
      );
    }

    await this.auditService.record({
      actorUserId: rebound.userId,
      action: 'AUTH_REFRESH_STALE_RECOVERED',
      targetType: 'Session',
      targetId: rebound._id.toString(),
      metadata: { familyId: rebound.familyId, orphanTargetMissing: !existingTargetSession },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return this.performRotation(rebound, nextSessionId, boundIdemKeyHash, checkNow, ctx);
  }

  private async tryImmediateInFlightRecovery(
    rotatingSession: ISession,
    boundIdemKeyHash: string,
    now: Date,
    ctx: RequestMetaContext,
  ): Promise<AuthSessionResult | null> {
    if (!rotatingSession.replacedBySessionId) {
      return null;
    }

    const recovery = await this.recoveryRepo.findValidBySourceAndKey(
      rotatingSession._id,
      boundIdemKeyHash,
      now,
    );
    if (!recovery || !rotatingSession.replacedBySessionId.equals(recovery.targetSessionId)) {
      return null;
    }

    const targetExists = await this.sessionRepo.findById(recovery.targetSessionId);
    if (!targetExists) {
      return null;
    }

    return this.recoverRotationFromRecord(rotatingSession, recovery, boundIdemKeyHash, now, ctx);
  }

  private async recoverRotationFromRecord(
    sourceSession: ISession,
    recovery: IRefreshRecovery,
    boundIdemKeyHash: string,
    now: Date,
    ctx: RequestMetaContext,
  ): Promise<AuthSessionResult> {
    const targetSession = await this.sessionRepo.findByIdWithHash(recovery.targetSessionId);
    if (!targetSession || !targetSession.userId.equals(sourceSession.userId)) {
      return this.triggerReplayRevocation(sourceSession, now, ctx);
    }

    if (targetSession.rotationStatus === 'revoked' || targetSession.revokedAt !== null) {
      await this.recoveryRepo.deleteByFamilyId(sourceSession.familyId);
      throw new AppError(401, 'SESSION_REVOKED', 'Refresh session has been revoked.');
    }

    if (targetSession.rotationStatus !== 'active') {
      return this.triggerReplayRevocation(sourceSession, now, ctx);
    }

    if (targetSession.expiresAt <= now) {
      await this.recoveryRepo.deleteBySourceSessionId(sourceSession._id);
      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'Refresh session has expired.');
    }

    const user = await UserModel.findById(sourceSession.userId);
    if (!user) {
      await this.sessionRepo.revokeFamily(sourceSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(sourceSession.familyId);
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Account no longer exists.');
    }

    if (user.accountStatus === 'suspended') {
      await this.sessionRepo.revokeFamily(sourceSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(sourceSession.familyId);
      await this.auditService.record({
        actorUserId: user._id,
        action: 'AUTH_REFRESH_BLOCKED',
        targetType: 'User',
        targetId: user._id.toString(),
        metadata: { reason: 'account_suspended', familyId: sourceSession.familyId },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }

    if (user.accountStatus === 'deleted') {
      await this.sessionRepo.revokeFamily(sourceSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(sourceSession.familyId);
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Account is no longer active.');
    }

    const isRestrictedMember =
      user.role === 'member' && user.accountStatus === 'pending_verification';
    if (user.accountStatus !== 'active' && !isRestrictedMember) {
      await this.sessionRepo.revokeFamily(sourceSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(sourceSession.familyId);
      throw new AppError(403, 'ACCOUNT_INACTIVE', 'Account is not active.');
    }

    if (user.passwordChangedAt && targetSession.createdAt < user.passwordChangedAt) {
      await this.sessionRepo.revokeFamily(sourceSession.familyId, now);
      await this.recoveryRepo.deleteByFamilyId(sourceSession.familyId);
      throw new AppError(401, 'SESSION_REVOKED', 'Session invalidated due to password change.');
    }

    const recoveryKey = deriveRecoveryEncryptionKey(this.env);
    const decrypted = decryptRecoveryPayload(
      {
        encryptedCiphertext: recovery.encryptedCiphertext,
        encryptedIv: recovery.encryptedIv,
        encryptedAuthTag: recovery.encryptedAuthTag,
      },
      {
        userId: user._id.toString(),
        sourceSessionId: sourceSession._id.toString(),
        targetSessionId: targetSession._id.toString(),
        familyId: sourceSession.familyId,
        idempotencyKeyHash: boundIdemKeyHash,
      },
      recoveryKey,
    );

    const expectedTargetHash = hashRefreshToken(
      decrypted.refreshToken,
      this.env.REFRESH_TOKEN_SECRET,
    );
    if (expectedTargetHash !== targetSession.refreshTokenHash) {
      return this.triggerReplayRevocation(sourceSession, now, ctx);
    }

    if (sourceSession.rotationStatus === 'rotating') {
      const finalized = await this.sessionRepo.completeRotation(
        sourceSession._id,
        targetSession._id,
      );
      if (!finalized) {
        const freshSource = await this.sessionRepo.findById(sourceSession._id);
        const freshTarget = await this.sessionRepo.findById(targetSession._id);
        if (
          freshSource?.rotationStatus === 'revoked' ||
          !freshTarget ||
          freshTarget.rotationStatus !== 'active'
        ) {
          await this.sessionRepo.revokeOrphanedSessionById(targetSession._id, now);
          await this.recoveryRepo.deleteByFamilyId(sourceSession.familyId);
          throw new AppError(401, 'SESSION_REVOKED', 'Refresh session has been revoked.');
        }
      }
    }

    await this.recoveryRepo.markRecovered(recovery._id, now);
    await this.auditService.record({
      actorUserId: user._id,
      action: 'AUTH_REFRESH_RECOVERED',
      targetType: 'Session',
      targetId: targetSession._id.toString(),
      metadata: {
        familyId: sourceSession.familyId,
        recoveryCount: recovery.recoveryCount + 1,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    const accessToken = signAccessToken(
      {
        userId: user._id.toString(),
        sessionId: targetSession._id.toString(),
        tokenVersion: user.tokenVersion,
        role: user.role,
      },
      this.env,
    );
    const csrfToken = generateCsrfToken();

    return {
      user: toUserPublicDto(user),
      tokens: {
        accessToken,
        refreshToken: decrypted.refreshToken,
        csrfToken,
        rememberMe: decrypted.rememberMe,
      },
      recovered: true,
    };
  }

  private async triggerReplayRevocation(
    session: ISession,
    now: Date,
    ctx: RequestMetaContext,
  ): Promise<never> {
    const revokedCount = await this.sessionRepo.revokeFamily(session.familyId, now);
    await this.recoveryRepo.deleteByFamilyId(session.familyId);
    await this.auditService.record({
      actorUserId: session.userId,
      action: 'AUTH_REFRESH_REUSE_DETECTED',
      targetType: 'Session',
      targetId: session.familyId,
      metadata: { familyId: session.familyId, revokedCount },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    throw new AppError(
      401,
      'REFRESH_TOKEN_REUSED',
      'Session invalidated for security reasons. Please log in again.',
    );
  }

  async logout(
    rawRefreshToken: string | undefined,
    authenticatedUserId: string | undefined,
    ctx: RequestMetaContext,
  ): Promise<void> {
    const now = new Date();
    let actorId: Types.ObjectId | string | null = authenticatedUserId ?? null;
    let targetSessionId: string | null = null;

    if (rawRefreshToken && rawRefreshToken.trim().length >= 16) {
      const tokenHash = hashRefreshToken(rawRefreshToken, this.env.REFRESH_TOKEN_SECRET);
      const revoked = await this.sessionRepo.revokeByRefreshTokenHash(tokenHash, now);
      if (revoked) {
        actorId = revoked.userId;
        targetSessionId = revoked._id.toString();
        await this.recoveryRepo.deleteByFamilyId(revoked.familyId);
      } else {
        const existing = await this.sessionRepo.findByRefreshTokenHash(tokenHash);
        if (existing) {
          actorId = existing.userId;
          targetSessionId = existing._id.toString();
          await this.sessionRepo.revokeFamily(existing.familyId, now);
          await this.recoveryRepo.deleteByFamilyId(existing.familyId);
        }
      }
    }

    if (actorId) {
      await this.auditService.record({
        actorUserId: actorId,
        action: 'AUTH_LOGOUT',
        targetType: 'Session',
        targetId: targetSessionId,
        metadata: {},
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
    }
  }

  async logoutAll(userId: string, ctx: RequestMetaContext): Promise<void> {
    const now = new Date();
    const revokedCount = await this.sessionRepo.revokeAllForUser(userId, now);
    await this.recoveryRepo.deleteByUserId(userId);
    await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });

    await this.auditService.record({
      actorUserId: userId,
      action: 'AUTH_LOGOUT_ALL',
      targetType: 'User',
      targetId: userId,
      metadata: { revokedSessions: revokedCount },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
  }

  async changePassword(
    userId: string,
    input: ChangePasswordInput,
    ctx: RequestMetaContext,
  ): Promise<AuthSessionResult> {
    const user = await UserModel.findById(userId).select('+passwordHash');
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const currentValid = await verifyPassword(user.passwordHash, input.currentPassword);
    if (!currentValid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
    }

    const now = new Date();
    const newPasswordHash = await hashPassword(input.newPassword);
    const updatedUser = await UserModel.findByIdAndUpdate(
      user._id,
      {
        $set: { passwordHash: newPasswordHash, passwordChangedAt: now },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: 'after' },
    );
    if (!updatedUser) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const revokedSessions = await this.sessionRepo.revokeAllForUser(user._id, now);
    await this.recoveryRepo.deleteByUserId(user._id);

    const sessionId = new Types.ObjectId();
    const familyId = randomUUID();
    const rawRefreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(rawRefreshToken, this.env.REFRESH_TOKEN_SECRET);
    const expiresAt = this.computeSessionExpiry(now, true);

    await this.sessionRepo.create({
      sessionId,
      userId: updatedUser._id,
      refreshTokenHash,
      familyId,
      expiresAt,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    const accessToken = signAccessToken(
      {
        userId: updatedUser._id.toString(),
        sessionId: sessionId.toString(),
        tokenVersion: updatedUser.tokenVersion,
        role: updatedUser.role,
      },
      this.env,
    );
    const csrfToken = generateCsrfToken();

    await this.auditService.record({
      actorUserId: updatedUser._id,
      action: 'AUTH_PASSWORD_CHANGED',
      targetType: 'User',
      targetId: updatedUser._id.toString(),
      metadata: { revokedSessions },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    await this.emailService
      .sendPasswordChangedNotification({
        toEmail: updatedUser.email,
        toName: updatedUser.name,
        source: 'password_change',
        occurredAt: now,
        idempotencyKey: `pwd-changed:${updatedUser._id.toString()}:${String(now.getTime())}`,
      })
      .catch(() => undefined);

    return {
      user: toUserPublicDto(updatedUser.toObject()),
      tokens: {
        accessToken,
        refreshToken: rawRefreshToken,
        csrfToken,
        rememberMe: true,
      },
    };
  }

  async listSessions(userId: string, currentSessionId: string): Promise<SessionItemDto[]> {
    const now = new Date();
    const sessions = await this.sessionRepo.listActiveByUserId(userId, now);
    return sessions.map((session) => ({
      id: session._id.toString(),
      isCurrent: session._id.toString() === currentSessionId,
      deviceLabel: deriveDeviceLabel(session.userAgent),
      ipAddressMasked: maskIpAddress(session.ipAddress),
      userAgent: session.userAgent,
      createdAt: session.createdAt.toISOString(),
      lastActivityAt: session.updatedAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
    }));
  }

  async revokeSession(
    userId: string,
    sessionId: string,
    ctx: RequestMetaContext,
  ): Promise<{ revoked: true; sessionId: string; wasAlreadyRevoked: boolean }> {
    if (!Types.ObjectId.isValid(sessionId)) {
      throw new AppError(400, 'INVALID_SESSION_ID', 'Invalid session identifier.');
    }

    const now = new Date();
    const outcome = await this.sessionRepo.revokeByIdForUser(sessionId, userId, now);
    if (outcome.state === 'not_found') {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Active session not found.');
    }

    if (outcome.state === 'revoked') {
      await this.auditService.record({
        actorUserId: userId,
        action: 'AUTH_SESSION_REVOKED',
        targetType: 'Session',
        targetId: sessionId,
        metadata: { individualRevocation: true },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
    }

    return {
      revoked: true,
      sessionId,
      wasAlreadyRevoked: outcome.state === 'already_revoked_or_expired',
    };
  }
}

function maskIpAddress(ip: string | null): string | null {
  if (!ip) return null;
  const trimmed = ip.trim();
  if (!trimmed) return null;
  if (trimmed.includes('.')) {
    const parts = trimmed.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
    }
  }
  if (trimmed.includes(':')) {
    const segments = trimmed.split(':').filter(Boolean);
    return `${segments.slice(0, 3).join(':')}::*`;
  }
  return '*';
}

function deriveDeviceLabel(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const ua = userAgent.toLowerCase();
  const os = ua.includes('windows')
    ? 'Windows'
    : ua.includes('mac os') || ua.includes('macintosh')
      ? 'macOS'
      : ua.includes('iphone') || ua.includes('ipad') || ua.includes('ios')
        ? 'iOS'
        : ua.includes('android')
          ? 'Android'
          : ua.includes('linux')
            ? 'Linux'
            : 'Device';
  const client = ua.includes('edg/')
    ? 'Edge'
    : ua.includes('chrome/')
      ? 'Chrome'
      : ua.includes('firefox/')
        ? 'Firefox'
        : ua.includes('safari/')
          ? 'Safari'
          : ua.includes('expo') || ua.includes('reactnative')
            ? 'Mobile App'
            : 'Browser';
  return `${client} on ${os}`;
}
