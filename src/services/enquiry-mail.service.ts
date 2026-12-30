import { createHmac } from 'node:crypto';
import type { Types } from 'mongoose';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import {
  EmailDeliveryModel,
  type EmailDeliveryKind,
  type IEmailDelivery,
} from '@/models/email-delivery.model';
import { EmailService } from '@/services/email.service';
import type { EmailDeliveryResult } from '@/types/api';

export interface EnquiryMailContext {
  enquiryId: Types.ObjectId;
  /** Short human-quotable reference; the enquiry id's final segment. */
  reference: string;
  enquiryType: string;
  subject: string;
}

export interface EnquiryMailRecipient {
  email: string;
  name: string;
}

/**
 * Outcome of one attempt, as the caller needs to report it.
 *
 * `sent` is only ever true when a provider accepted the message. `suppressed`
 * distinguishes "we chose not to send" — already sent, or no provider
 * configured — from "we tried and it failed", which an administrator needs to
 * tell apart.
 */
export interface EnquiryMailOutcome {
  sent: boolean;
  suppressed: boolean;
  reason: string | null;
  deliveryId: string | null;
}

/**
 * Transactional mail for the enquiry workflow, with a delivery log.
 *
 * Two properties matter more than the templates:
 *
 * 1. **Idempotency is enforced by the database, not by intent.** Every message
 *    gets a deterministic key derived from what it is about, and the log's
 *    unique index on that key is what stops a duplicate. A retried request, a
 *    double-pressed button and a job that runs twice all collide on the same
 *    key and the second one is suppressed, not sent.
 *
 * 2. **The log records that a message happened, never what it said.** The
 *    recipient is stored as a keyed hash plus a masked display form, and no
 *    body is kept. An administrator can confirm a member was contacted without
 *    the log becoming a second, less-protected copy of their correspondence.
 */
export class EnquiryMailService {
  private readonly emailService: EmailService;

  constructor(
    private readonly env: AppEnv,
    private readonly logger?: Logger,
    emailService?: EmailService,
  ) {
    this.emailService = emailService ?? new EmailService(env, logger);
  }

  /**
   * Keyed hash of a recipient address.
   *
   * Keyed with the refresh-token secret so the digests cannot be reversed with
   * a dictionary of likely addresses, which an unkeyed SHA-256 of an email
   * would be trivially vulnerable to.
   */
  private hashRecipient(email: string): string {
    return createHmac('sha256', this.env.REFRESH_TOKEN_SECRET)
      .update(email.trim().toLowerCase())
      .digest('hex');
  }

  /** `jane.doe@example.com` → `j*******@example.com`. */
  private redactRecipient(email: string): string {
    const trimmed = email.trim().toLowerCase();
    const at = trimmed.indexOf('@');
    if (at <= 0) return '***';
    const local = trimmed.slice(0, at);
    const domain = trimmed.slice(at);
    const head = local.slice(0, 1);
    return `${head}${'*'.repeat(Math.max(1, local.length - 1))}${domain}`;
  }

  /**
   * Claims the right to send one logical message.
   *
   * The insert is the claim: if it collides on the unique key, another caller
   * already owns this message and this one must not send. Returning the loser's
   * decision as a value rather than throwing keeps "already sent" an ordinary,
   * expected outcome.
   */
  private async claim(
    kind: EmailDeliveryKind,
    idempotencyKey: string,
    recipient: EnquiryMailRecipient,
    subject: string,
    enquiryId: Types.ObjectId,
  ): Promise<{ claimed: true; id: Types.ObjectId } | { claimed: false }> {
    try {
      const created = await EmailDeliveryModel.create({
        kind,
        idempotencyKey,
        recipientHash: this.hashRecipient(recipient.email),
        recipientRedacted: this.redactRecipient(recipient.email),
        subject,
        status: 'queued',
        attempts: 0,
        relatedEnquiryId: enquiryId,
      });
      return { claimed: true, id: created._id };
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: number }).code === 11000
      ) {
        return { claimed: false };
      }
      throw err;
    }
  }

  /** Writes the provider's answer onto the claimed log row. */
  private async settle(
    deliveryId: Types.ObjectId,
    delivery: EmailDeliveryResult,
  ): Promise<EnquiryMailOutcome> {
    const now = new Date();

    if (!delivery.configured) {
      await EmailDeliveryModel.updateOne(
        { _id: deliveryId },
        {
          $set: {
            status: 'suppressed_unconfigured',
            failureCode: delivery.reason ?? 'provider_unconfigured',
            lastAttemptAt: now,
          },
        },
      );
      return {
        sent: false,
        suppressed: true,
        reason: 'No email provider is configured in this environment.',
        deliveryId: deliveryId.toString(),
      };
    }

    if (!delivery.accepted) {
      await EmailDeliveryModel.updateOne(
        { _id: deliveryId },
        {
          $set: {
            status: 'failed',
            failureCode: delivery.reason ?? 'provider_delivery_failed',
            lastAttemptAt: now,
          },
          $inc: { attempts: Math.max(1, delivery.attempts) },
        },
      );
      return {
        sent: false,
        suppressed: false,
        reason: delivery.reason ?? 'provider_delivery_failed',
        deliveryId: deliveryId.toString(),
      };
    }

    await EmailDeliveryModel.updateOne(
      { _id: deliveryId },
      {
        $set: {
          status: 'sent',
          sentAt: now,
          lastAttemptAt: now,
          ...(delivery.providerMessageId ? { providerMessageId: delivery.providerMessageId } : {}),
        },
        $inc: { attempts: Math.max(1, delivery.attempts) },
      },
    );
    return { sent: true, suppressed: false, reason: null, deliveryId: deliveryId.toString() };
  }

  /**
   * Shared send path.
   *
   * A thrown transport error is caught and recorded as a failure rather than
   * propagated: an enquiry must still be accepted, and an assignment must still
   * take effect, when the mail provider is having a bad day. Losing the
   * acknowledgement is recoverable; losing the enquiry is not.
   */
  private async send(
    kind: EmailDeliveryKind,
    idempotencyKey: string,
    recipient: EnquiryMailRecipient,
    subject: string,
    enquiryId: Types.ObjectId,
    dispatch: (key: string) => Promise<EmailDeliveryResult>,
  ): Promise<EnquiryMailOutcome> {
    const claim = await this.claim(kind, idempotencyKey, recipient, subject, enquiryId);
    if (!claim.claimed) {
      return {
        sent: false,
        suppressed: true,
        reason: 'This message was already sent.',
        deliveryId: null,
      };
    }

    try {
      const delivery = await dispatch(idempotencyKey);
      return await this.settle(claim.id, delivery);
    } catch (err) {
      this.logger?.error(
        { kind, errorName: err instanceof Error ? err.name : 'EnquiryMailError' },
        'Enquiry email dispatch threw',
      );
      await EmailDeliveryModel.updateOne(
        { _id: claim.id },
        {
          $set: { status: 'failed', failureCode: 'dispatch_exception', lastAttemptAt: new Date() },
          $inc: { attempts: 1 },
        },
      ).catch(() => undefined);
      return {
        sent: false,
        suppressed: false,
        reason: 'dispatch_exception',
        deliveryId: claim.id.toString(),
      };
    }
  }

  async sendAcknowledgement(
    ctx: EnquiryMailContext,
    recipient: EnquiryMailRecipient,
  ): Promise<EnquiryMailOutcome> {
    // Keyed on the enquiry alone: exactly one acknowledgement per submission.
    const key = `enquiry-ack:${ctx.enquiryId.toString()}`;
    return this.send(
      'enquiry_acknowledgement',
      key,
      recipient,
      `We have received your enquiry (${ctx.reference})`,
      ctx.enquiryId,
      (idempotencyKey) =>
        this.emailService.sendEnquiryAcknowledgement({
          toEmail: recipient.email,
          toName: recipient.name,
          reference: ctx.reference,
          idempotencyKey,
        }),
    );
  }

  async sendAdminNotification(
    ctx: EnquiryMailContext,
    recipient: EnquiryMailRecipient,
  ): Promise<EnquiryMailOutcome> {
    const key = `enquiry-admin:${ctx.enquiryId.toString()}:${this.hashRecipient(recipient.email).slice(0, 16)}`;
    return this.send(
      'enquiry_admin_notification',
      key,
      recipient,
      `New ${ctx.enquiryType} enquiry (${ctx.reference})`,
      ctx.enquiryId,
      (idempotencyKey) =>
        this.emailService.sendEnquiryAdminNotification({
          toEmail: recipient.email,
          toName: recipient.name,
          reference: ctx.reference,
          enquiryType: ctx.enquiryType,
          subject: ctx.subject,
          idempotencyKey,
        }),
    );
  }

  async sendAssignment(
    ctx: EnquiryMailContext,
    recipient: EnquiryMailRecipient,
    assignedByName: string,
  ): Promise<EnquiryMailOutcome> {
    /**
     * Keyed on the assignee too, so reassigning an enquiry notifies the new
     * owner — while re-saving the same assignment does not send again.
     */
    const key = `enquiry-assign:${ctx.enquiryId.toString()}:${this.hashRecipient(recipient.email).slice(0, 16)}`;
    return this.send(
      'enquiry_assignment',
      key,
      recipient,
      `An enquiry has been assigned to you (${ctx.reference})`,
      ctx.enquiryId,
      (idempotencyKey) =>
        this.emailService.sendEnquiryAssignment({
          toEmail: recipient.email,
          toName: recipient.name,
          reference: ctx.reference,
          subject: ctx.subject,
          assignedByName,
          idempotencyKey,
        }),
    );
  }

  async sendFollowUpReminder(
    ctx: EnquiryMailContext,
    recipient: EnquiryMailRecipient,
    followUpAt: Date,
  ): Promise<EnquiryMailOutcome> {
    /**
     * Keyed on the scheduled date, so rescheduling a follow-up produces a new
     * reminder while a job that runs twice for the same date does not.
     */
    const key = `enquiry-followup:${ctx.enquiryId.toString()}:${String(followUpAt.getTime())}`;
    return this.send(
      'enquiry_followup_reminder',
      key,
      recipient,
      `Follow-up due on enquiry ${ctx.reference}`,
      ctx.enquiryId,
      (idempotencyKey) =>
        this.emailService.sendEnquiryFollowUpReminder({
          toEmail: recipient.email,
          toName: recipient.name,
          reference: ctx.reference,
          subject: ctx.subject,
          followUpAt,
          idempotencyKey,
        }),
    );
  }

  async sendResolution(
    ctx: EnquiryMailContext,
    recipient: EnquiryMailRecipient,
  ): Promise<EnquiryMailOutcome> {
    const key = `enquiry-resolved:${ctx.enquiryId.toString()}`;
    return this.send(
      'enquiry_resolution',
      key,
      recipient,
      `Your enquiry has been resolved (${ctx.reference})`,
      ctx.enquiryId,
      (idempotencyKey) =>
        this.emailService.sendEnquiryResolution({
          toEmail: recipient.email,
          toName: recipient.name,
          reference: ctx.reference,
          idempotencyKey,
        }),
    );
  }

  /** Delivery log for one enquiry, newest first. Bounded by the caller's limit. */
  async listDeliveriesForEnquiry(enquiryId: Types.ObjectId, limit = 20): Promise<IEmailDelivery[]> {
    return EmailDeliveryModel.find({ relatedEnquiryId: enquiryId })
      .sort({ createdAt: -1 })
      .limit(Math.min(limit, 100))
      .lean<IEmailDelivery[]>();
  }
}
