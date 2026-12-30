import type { Types } from 'mongoose';
import type { Logger } from 'pino';
import { generateVerificationToken, hashVerificationToken } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';
import { UserModel } from '@/models/user.model';
import { EmailService } from '@/services/email.service';

export interface VerificationIssueResult {
  /** True only when a mail provider accepted the message. */
  delivered: boolean;
  channel: string;
  /** Why nothing was delivered, when that is the case. */
  reason: string | null;
  expiresAt: Date | null;
}

/**
 * What member administration needs in order to re-send a verification email.
 *
 * Declared as an interface so the member management service can be tested
 * without a mail provider, and so this stays the only place that mints a
 * verification token on an administrator's behalf.
 */
export interface VerificationIssuer {
  issueForUser(userId: Types.ObjectId): Promise<VerificationIssueResult>;
}

/**
 * Issues a fresh verification token to the address already on an account.
 *
 * This is the administrative *oversight* path, and it is deliberately weaker
 * than it could be. It cannot set `emailVerified`, cannot change the address,
 * and cannot shorten the flow: all it does is replace the pending token and ask
 * the mail provider to send the link again. Verification still happens when the
 * member clicks it, which is the only thing that proves they control the
 * address.
 *
 * Unlike the public resend endpoint this is keyed by user id rather than by
 * email and carries no anti-enumeration shaping — a Super Admin reading the
 * member record already knows the account exists, so a generic response would
 * only hide real failures from the person who has to act on them.
 */
export class DatabaseVerificationIssuer implements VerificationIssuer {
  private readonly emailService: EmailService;

  constructor(
    private readonly env: AppEnv,
    logger?: Logger,
    emailService?: EmailService,
  ) {
    this.emailService = emailService ?? new EmailService(env, logger);
  }

  async issueForUser(userId: Types.ObjectId): Promise<VerificationIssueResult> {
    const now = new Date();
    const cooldownMs = this.env.EMAIL_VERIFICATION_COOLDOWN_MS ?? 60_000;
    const cooldownCutoff = new Date(now.getTime() - cooldownMs);

    const rawToken = generateVerificationToken();
    const tokenHash = hashVerificationToken(rawToken, this.env.REFRESH_TOKEN_SECRET);
    const expiresAt = new Date(now.getTime() + (this.env.EMAIL_VERIFICATION_TTL_MS ?? 1_800_000));

    /**
     * The cooldown is claimed atomically, exactly as the public path does it.
     * Without the claim, two administrators pressing resend at once would each
     * write a token and the member would receive two links of which only the
     * later one works.
     */
    const previous = await UserModel.findOneAndUpdate(
      {
        _id: userId,
        emailVerified: false,
        $or: [
          { emailVerificationSentAt: null },
          { emailVerificationSentAt: { $exists: false } },
          { emailVerificationSentAt: { $lte: cooldownCutoff } },
        ],
      },
      {
        $set: {
          emailVerificationTokenHash: tokenHash,
          emailVerificationExpiresAt: expiresAt,
          emailVerificationSentAt: now,
        },
      },
      { returnDocument: 'before' },
    )
      .select('+emailVerificationTokenHash emailVerificationExpiresAt name email')
      .lean();

    if (!previous) {
      throw new AppError(
        429,
        'VERIFICATION_RESEND_COOLDOWN',
        'A verification email was sent to this member very recently. Please wait before sending another.',
      );
    }

    const delivery = await this.emailService.sendResendVerification({
      toEmail: previous.email,
      toName: previous.name,
      rawToken,
      expiresAt,
      idempotencyKey: `admin-verify-resend:${userId.toString()}:${String(now.getTime())}`,
    });

    /**
     * A configured provider that refused the message leaves the account worse
     * off than before: the old token has been overwritten by one the member
     * never received. Roll back to the previous token when it is still valid,
     * and clear the send marker either way so a retry is not blocked by a send
     * that never happened.
     */
    if (delivery.configured && !delivery.accepted) {
      const prevHash = previous.emailVerificationTokenHash ?? null;
      const prevExpiry = previous.emailVerificationExpiresAt ?? null;
      const restorable = Boolean(prevHash) && prevExpiry !== null && new Date(prevExpiry) > now;

      await UserModel.updateOne(
        { _id: userId, emailVerificationTokenHash: tokenHash },
        {
          $set: {
            emailVerificationTokenHash: restorable ? prevHash : null,
            emailVerificationExpiresAt: restorable ? prevExpiry : null,
            emailVerificationSentAt: null,
          },
        },
      ).catch(() => undefined);

      return {
        delivered: false,
        channel: delivery.channel,
        reason: delivery.reason ?? 'provider_delivery_failed',
        expiresAt: null,
      };
    }

    return {
      delivered: delivery.accepted,
      channel: delivery.channel,
      reason: delivery.accepted
        ? null
        : (delivery.reason ?? 'No email provider is configured in this environment.'),
      expiresAt: delivery.accepted ? expiresAt : null,
    };
  }
}
