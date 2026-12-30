import { createHmac } from 'node:crypto';
import { Types } from 'mongoose';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';
import { escapeRegex } from '@/lib/utils/regex';
import type {
  CreateEnquiryInput,
  CreateEnquiryNoteInput,
  ListEnquiriesQuery,
  UpdateEnquiryInput,
} from '@/lib/validation/enquiry.validation';
import { EmailDeliveryModel } from '@/models/email-delivery.model';
import { EnquiryModel, type IEnquiry } from '@/models/enquiry.model';
import { UserModel } from '@/models/user.model';
import { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import type { EnquiryMailService } from '@/services/enquiry-mail.service';
import type {
  AuthContext,
  EnquiryAdminDto,
  EnquiryAnalyticsDto,
  EnquirySubmissionReceiptDto,
  PaginationMeta,
} from '@/types/api';

type LeanEnquiry = Omit<IEnquiry, '_id'> & { _id: Types.ObjectId };

/** A burst from one sender within this window is treated as a duplicate. */
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
/** More than this many submissions from one hashed IP in the window is a flood. */
const IP_BURST_LIMIT = 10;
const IP_BURST_WINDOW_MS = 60 * 60 * 1000;
const MAX_LINKS_IN_MESSAGE = 3;

/**
 * Upper bound on how many administrators one submission may notify.
 *
 * Without a cap, a workspace with many Super Admins would turn each contact
 * form submission into that many outbound messages — a fan-out an attacker
 * could use to burn through the mail provider's quota.
 */
const MAX_ADMIN_NOTIFICATION_RECIPIENTS = 5;

const UNRESOLVED_STATUSES = ['new', 'open', 'awaiting_member'] as const;

export function toEnquiryAdminDto(doc: LeanEnquiry): EnquiryAdminDto {
  return {
    id: doc._id.toString(),
    type: doc.type,
    name: doc.name,
    email: doc.email,
    phone: doc.phone,
    subject: doc.subject,
    message: doc.message,
    referenceSlug: doc.referenceSlug,
    status: doc.status,
    priority: doc.priority,
    assignedToUserId: doc.assignedToUserId ? doc.assignedToUserId.toString() : null,
    submittedByUserId: doc.submittedByUserId ? doc.submittedByUserId.toString() : null,
    spamSignals: [...doc.spamSignals],
    internalNotes: doc.internalNotes.map((n) => ({
      authorUserId: n.authorUserId.toString(),
      authorName: n.authorNameSnapshot,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
    })),
    firstRespondedAt: doc.firstRespondedAt ? doc.firstRespondedAt.toISOString() : null,
    resolvedAt: doc.resolvedAt ? doc.resolvedAt.toISOString() : null,
    closedAt: doc.closedAt ? doc.closedAt.toISOString() : null,
    followUpAt: doc.followUpAt ? doc.followUpAt.toISOString() : null,
    followUpRemindedAt: doc.followUpRemindedAt ? doc.followUpRemindedAt.toISOString() : null,
    /**
     * Derived at read time, never stored: a flag written once would be stale a
     * minute later, and the only honest answer to "is this overdue" depends on
     * the clock at the moment of asking.
     */
    followUpOverdue:
      doc.followUpAt !== null &&
      doc.followUpAt.getTime() < Date.now() &&
      (doc.status === 'new' || doc.status === 'open' || doc.status === 'awaiting_member'),
    resolutionSummary: doc.resolutionSummary,
    reference: doc._id.toString().slice(-8).toUpperCase(),
    isTestData: doc.isTestData,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/**
 * Contact and enquiry workflows.
 *
 * Public submission is deliberately forgiving in what it returns and strict in
 * what it stores: a submission that trips a spam signal is persisted with
 * `status: 'spam'` and answered with the same receipt a genuine one receives, so
 * an automated client learns nothing from the response. Nothing here sends
 * email; no delivery channel is claimed that does not exist.
 */
export class EnquiryService {
  constructor(
    private readonly env: AppEnv,
    private readonly auditLogService: AuditLogService = new AuditLogService(),
    private readonly logger?: Logger,
    /**
     * Absent in tests that do not care about correspondence. When it is
     * missing the workflow runs exactly as before and simply sends nothing,
     * rather than failing or pretending a message went out.
     */
    private readonly mailService?: EnquiryMailService,
  ) {}

  private assertAdmin(actor: AuthContext): void {
    if (actor.role !== 'admin' && actor.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'Administrative access is required.');
    }
  }

  private assertSuperAdmin(actor: AuthContext): void {
    if (actor.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can perform this action.');
    }
  }

  /**
   * Hashes the submitter's IP so a burst can be correlated without keeping the
   * address in clear text. Keyed with an existing server secret, so the digest
   * is useless to anyone who only reads the database.
   */
  private hashIp(ip: string | null): string | null {
    if (!ip) return null;
    return createHmac('sha256', this.env.JWT_ACCESS_SECRET).update(`enquiry:${ip}`).digest('hex');
  }

  private countLinks(message: string): number {
    return (message.match(/https?:\/\//gi) ?? []).length;
  }

  private async detectSpamSignals(
    input: CreateEnquiryInput,
    ipHash: string | null,
  ): Promise<string[]> {
    const signals: string[] = [];

    if (typeof input.website === 'string' && input.website.trim().length > 0) {
      signals.push('honeypot_filled');
    }
    if (this.countLinks(input.message) > MAX_LINKS_IN_MESSAGE) {
      signals.push('excessive_links');
    }

    const now = Date.now();
    const [duplicate, ipBurst] = await Promise.all([
      EnquiryModel.exists({
        email: input.email,
        subject: input.subject,
        createdAt: { $gte: new Date(now - DUPLICATE_WINDOW_MS) },
      }),
      ipHash
        ? EnquiryModel.countDocuments({
            submitterIpHash: ipHash,
            createdAt: { $gte: new Date(now - IP_BURST_WINDOW_MS) },
          })
        : Promise.resolve(0),
    ]);

    if (duplicate) signals.push('duplicate_submission');
    if (ipBurst >= IP_BURST_LIMIT) signals.push('ip_burst');

    return signals;
  }

  async submit(
    input: CreateEnquiryInput,
    meta: RequestMetaContext,
    auth: AuthContext | null,
  ): Promise<EnquirySubmissionReceiptDto> {
    const ipHash = this.hashIp(meta.ipAddress);
    const spamSignals = await this.detectSpamSignals(input, ipHash);

    const created = await EnquiryModel.create({
      type: input.type,
      name: input.name,
      email: input.email,
      phone: input.phone ?? null,
      subject: input.subject,
      message: input.message,
      referenceSlug: input.referenceSlug ?? null,
      status: spamSignals.length > 0 ? 'spam' : 'new',
      priority: input.type === 'support' ? 'high' : 'normal',
      submittedByUserId: auth ? new Types.ObjectId(auth.userId) : null,
      submitterIpHash: ipHash,
      submitterUserAgent: meta.userAgent ? meta.userAgent.slice(0, 300) : null,
      spamSignals,
    });

    this.logger?.info(
      { enquiryId: created._id.toString(), type: created.type, flagged: spamSignals.length > 0 },
      'enquiry.submitted',
    );

    /**
     * Correspondence is attempted only for submissions that were not flagged.
     *
     * Acknowledging a submission the spam heuristics rejected would turn the
     * contact form into a way to send mail from our domain to an address the
     * sender chose — the classic backscatter amplifier. The flagged record is
     * still kept for review, and a false positive can be reclassified, at which
     * point the sender can be contacted deliberately.
     */
    if (spamSignals.length === 0) {
      await this.notifyNewEnquiry(created._id, created.type, created.subject, {
        email: created.email,
        name: created.name,
      });
    }

    // The receipt is identical whether or not the submission was flagged.
    return {
      id: created._id.toString(),
      type: created.type,
      receivedAt: created.createdAt.toISOString(),
      message: 'Your enquiry has been received. The team will respond by email.',
    };
  }

  async listEnquiries(
    actor: AuthContext,
    query: ListEnquiriesQuery,
  ): Promise<{ enquiries: EnquiryAdminDto[]; pagination: PaginationMeta }> {
    this.assertAdmin(actor);

    const filter: Record<string, unknown> = {};
    if (query.status === 'unresolved') {
      filter.status = { $in: UNRESOLVED_STATUSES };
    } else if (query.status !== 'all') {
      filter.status = query.status;
    }
    if (query.type !== 'all') filter.type = query.type;
    if (query.priority !== 'all') filter.priority = query.priority;
    if (query.assignedTo) {
      if (!Types.ObjectId.isValid(query.assignedTo)) {
        throw new AppError(400, 'INVALID_ASSIGNEE_ID', 'Assignee identifier is invalid.');
      }
      filter.assignedToUserId = new Types.ObjectId(query.assignedTo);
    }
    if (query.search) {
      const safe = new RegExp(escapeRegex(query.search), 'i');
      filter.$or = [{ subject: safe }, { email: safe }, { name: safe }];
    }

    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      EnquiryModel.find(filter)
        .sort({ createdAt: query.sortOrder === 'asc' ? 1 : -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanEnquiry[]>(),
      EnquiryModel.countDocuments(filter),
    ]);

    return {
      enquiries: docs.map(toEnquiryAdminDto),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / query.limit)),
      },
    };
  }

  private async resolveEnquiry(actor: AuthContext, enquiryId: string): Promise<LeanEnquiry> {
    this.assertAdmin(actor);
    if (!Types.ObjectId.isValid(enquiryId)) {
      throw new AppError(400, 'INVALID_ENQUIRY_ID', 'Enquiry identifier is invalid.');
    }
    const doc = await EnquiryModel.findById(enquiryId).lean<LeanEnquiry>();
    if (!doc) {
      throw new AppError(404, 'ENQUIRY_NOT_FOUND', 'Enquiry not found.');
    }
    return doc;
  }

  async getEnquiry(actor: AuthContext, enquiryId: string): Promise<{ enquiry: EnquiryAdminDto }> {
    const doc = await this.resolveEnquiry(actor, enquiryId);
    return { enquiry: toEnquiryAdminDto(doc) };
  }

  async updateEnquiry(
    actor: AuthContext,
    enquiryId: string,
    input: UpdateEnquiryInput,
    meta: RequestMetaContext,
  ): Promise<{ enquiry: EnquiryAdminDto }> {
    const existing = await this.resolveEnquiry(actor, enquiryId);

    const now = new Date();
    const set: Record<string, unknown> = {};

    if (input.priority !== undefined) set.priority = input.priority;
    if (input.resolutionSummary !== undefined) set.resolutionSummary = input.resolutionSummary;

    /**
     * Rescheduling clears the reminder marker.
     *
     * Without this, an enquiry that was already reminded about would never be
     * reminded about again no matter how many times the date moved — the job
     * reads only rows whose marker is null.
     */
    if (input.followUpAt !== undefined) {
      set.followUpAt = input.followUpAt;
      set.followUpRemindedAt = null;
    }

    if (input.assignedToUserId !== undefined) {
      if (input.assignedToUserId === null) {
        set.assignedToUserId = null;
      } else {
        if (!Types.ObjectId.isValid(input.assignedToUserId)) {
          throw new AppError(400, 'INVALID_ASSIGNEE_ID', 'Assignee identifier is invalid.');
        }
        const assignee = await UserModel.findById(input.assignedToUserId)
          .select({ role: 1, accountStatus: 1 })
          .lean<{ role: string; accountStatus: string }>();
        if (!assignee || (assignee.role !== 'admin' && assignee.role !== 'super_admin')) {
          throw new AppError(
            400,
            'INVALID_ASSIGNEE',
            'An enquiry can only be assigned to an administrator.',
          );
        }
        if (assignee.accountStatus !== 'active') {
          throw new AppError(
            400,
            'INVALID_ASSIGNEE',
            'An enquiry cannot be assigned to an inactive administrator.',
          );
        }
        set.assignedToUserId = new Types.ObjectId(input.assignedToUserId);
      }
    }

    if (input.status !== undefined) {
      // Marking an enquiry as spam is a destructive classification; keep it
      // with the Super Admin so an ordinary admin cannot bury a complaint.
      if (input.status === 'spam' && existing.status !== 'spam') {
        this.assertSuperAdmin(actor);
      }
      set.status = input.status;
      if (input.status === 'resolved') set.resolvedAt = existing.resolvedAt ?? now;
      if (input.status === 'closed') set.closedAt = existing.closedAt ?? now;
      if (input.status === 'awaiting_member' || input.status === 'open') {
        set.firstRespondedAt = existing.firstRespondedAt ?? now;
      }
    }

    const updated = await EnquiryModel.findOneAndUpdate(
      { _id: existing._id },
      { $set: set },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanEnquiry>();
    if (!updated) {
      throw new AppError(404, 'ENQUIRY_NOT_FOUND', 'Enquiry not found.');
    }

    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_ENQUIRY_UPDATED',
      targetType: 'enquiry',
      targetId: existing._id.toString(),
      metadata: {
        fields: Object.keys(set),
        fromStatus: existing.status,
        toStatus: updated.status,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    await this.notifyEnquiryUpdate(updated, existing, actor);

    return { enquiry: toEnquiryAdminDto(updated) };
  }

  async addInternalNote(
    actor: AuthContext,
    enquiryId: string,
    input: CreateEnquiryNoteInput,
    meta: RequestMetaContext,
  ): Promise<{ enquiry: EnquiryAdminDto }> {
    const existing = await this.resolveEnquiry(actor, enquiryId);

    const updated = await EnquiryModel.findOneAndUpdate(
      {
        _id: existing._id,
        [`internalNotes.${existing.internalNotes.length}`]: { $exists: false },
      },
      {
        $push: {
          internalNotes: {
            authorUserId: new Types.ObjectId(actor.userId),
            authorNameSnapshot: actor.user.name,
            body: input.body,
            createdAt: new Date(),
          },
        },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanEnquiry>();
    if (!updated) {
      throw new AppError(409, 'ENQUIRY_NOTE_CONFLICT', 'The enquiry changed; please retry.');
    }

    // The note body is deliberately absent from the audit metadata.
    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_ENQUIRY_NOTE_ADDED',
      targetType: 'enquiry',
      targetId: existing._id.toString(),
      metadata: { noteCount: updated.internalNotes.length },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { enquiry: toEnquiryAdminDto(updated) };
  }

  /** Counts for the admin dashboard. Read from the collection, never assumed. */
  async getAnalytics(actor: AuthContext): Promise<EnquiryAnalyticsDto> {
    this.assertAdmin(actor);

    const rows = await EnquiryModel.aggregate<{ _id: string; count: number }>([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    const byStatus = new Map(rows.map((r) => [r._id, r.count]));
    const typeRows = await EnquiryModel.aggregate<{ _id: string; count: number }>([
      { $group: { _id: '$type', count: { $sum: 1 } } },
    ]);

    const total = rows.reduce((sum, r) => sum + r.count, 0);
    const open = UNRESOLVED_STATUSES.reduce((sum, s) => sum + (byStatus.get(s) ?? 0), 0);

    const now = new Date();
    const [overdue, scheduledFollowUps, unassigned, emailRows] = await Promise.all([
      EnquiryModel.countDocuments({
        status: { $in: [...UNRESOLVED_STATUSES] },
        followUpAt: { $ne: null, $lt: now },
      }),
      EnquiryModel.countDocuments({
        status: { $in: [...UNRESOLVED_STATUSES] },
        followUpAt: { $gte: now },
      }),
      EnquiryModel.countDocuments({
        status: { $in: [...UNRESOLVED_STATUSES] },
        assignedToUserId: null,
      }),
      EmailDeliveryModel.aggregate<{ _id: string; count: number }>([
        { $match: { relatedEnquiryId: { $ne: null } } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);
    const emailByStatus = new Map(emailRows.map((r) => [r._id, r.count]));

    return {
      tracked: true,
      total,
      open,
      byStatus: {
        new: byStatus.get('new') ?? 0,
        open: byStatus.get('open') ?? 0,
        awaiting_member: byStatus.get('awaiting_member') ?? 0,
        resolved: byStatus.get('resolved') ?? 0,
        closed: byStatus.get('closed') ?? 0,
        spam: byStatus.get('spam') ?? 0,
      },
      byType: {
        general: typeRows.find((r) => r._id === 'general')?.count ?? 0,
        program: typeRows.find((r) => r._id === 'program')?.count ?? 0,
        membership: typeRows.find((r) => r._id === 'membership')?.count ?? 0,
        support: typeRows.find((r) => r._id === 'support')?.count ?? 0,
      },
      overdue,
      scheduledFollowUps,
      unassigned,
      email: {
        /**
         * Stated plainly so a zero below is never read as "nothing needed
         * sending" when it in fact means "nothing could be sent".
         */
        configured: Boolean(this.env.RESEND_API_KEY?.trim() && this.env.EMAIL_FROM?.trim()),
        sent: emailByStatus.get('sent') ?? 0,
        failed: emailByStatus.get('failed') ?? 0,
        suppressed: emailByStatus.get('suppressed_unconfigured') ?? 0,
      },
    };
  }
  // --- correspondence (Phase 6.3) ---------------------------------------

  /**
   * Builds the short reference a submitter can quote.
   *
   * The last eight characters of the id: unique enough to find the record, and
   * short enough to read aloud. It is not a secret — knowing it grants nothing,
   * because every read of an enquiry requires an administrator session.
   */
  private buildReference(enquiryId: Types.ObjectId): string {
    return enquiryId.toString().slice(-8).toUpperCase();
  }

  /**
   * Acknowledges a new enquiry and tells the team about it.
   *
   * Every failure here is swallowed deliberately. The enquiry is already
   * stored; a mail provider that is down must not turn a successful submission
   * into an error the sender sees, because the sender would reasonably submit
   * again and we would hold two copies of the same problem. Each attempt is
   * recorded in the delivery log either way, so a silent failure is still a
   * visible one to an administrator.
   */
  private async notifyNewEnquiry(
    enquiryId: Types.ObjectId,
    enquiryType: string,
    subject: string,
    submitter: { email: string; name: string },
  ): Promise<void> {
    if (!this.mailService) return;

    const ctx = {
      enquiryId,
      reference: this.buildReference(enquiryId),
      enquiryType,
      subject,
    };

    try {
      await this.mailService.sendAcknowledgement(ctx, {
        email: submitter.email,
        name: submitter.name,
      });
    } catch (err) {
      this.logger?.error(
        {
          enquiryId: enquiryId.toString(),
          errorName: err instanceof Error ? err.name : 'MailError',
        },
        'enquiry.acknowledgement_failed',
      );
    }

    /**
     * Notify the active administrators, capped.
     *
     * Both roles, not just `super_admin`: a unique partial index permits only
     * one Super Admin account to exist, so notifying that role alone would
     * leave the staff who actually work the queue uninformed.
     *
     * The cap exists so a workspace that accumulates administrators cannot turn
     * one contact-form submission into an unbounded fan-out of outbound mail.
     * Super Admins sort first, so the single owner is never the one dropped.
     */
    try {
      const recipients = await UserModel.find({
        role: { $in: ['super_admin', 'admin'] },
        accountStatus: 'active',
      })
        .sort({ role: 1 })
        .select({ email: 1, name: 1 })
        .limit(MAX_ADMIN_NOTIFICATION_RECIPIENTS)
        .lean<{ email: string; name: string }[]>();

      for (const recipient of recipients) {
        await this.mailService.sendAdminNotification(ctx, {
          email: recipient.email,
          name: recipient.name,
        });
      }
    } catch (err) {
      this.logger?.error(
        {
          enquiryId: enquiryId.toString(),
          errorName: err instanceof Error ? err.name : 'MailError',
        },
        'enquiry.admin_notification_failed',
      );
    }
  }

  /**
   * Sends the assignment and resolution notices an update implies.
   *
   * Called after the write has landed, so a mail failure cannot roll back a
   * status change an administrator has already been told succeeded.
   */
  private async notifyEnquiryUpdate(
    enquiry: LeanEnquiry,
    previous: LeanEnquiry,
    actor: AuthContext,
  ): Promise<void> {
    if (!this.mailService) return;

    const ctx = {
      enquiryId: enquiry._id,
      reference: this.buildReference(enquiry._id),
      enquiryType: enquiry.type,
      subject: enquiry.subject,
    };

    const assigneeChanged =
      enquiry.assignedToUserId !== null &&
      enquiry.assignedToUserId.toString() !== (previous.assignedToUserId?.toString() ?? null);

    if (assigneeChanged && enquiry.assignedToUserId) {
      try {
        const assignee = await UserModel.findById(enquiry.assignedToUserId)
          .select({ email: 1, name: 1 })
          .lean<{ email: string; name: string } | null>();
        if (assignee) {
          await this.mailService.sendAssignment(
            ctx,
            { email: assignee.email, name: assignee.name },
            actor.user.name,
          );
        }
      } catch (err) {
        this.logger?.error(
          {
            enquiryId: enquiry._id.toString(),
            errorName: err instanceof Error ? err.name : 'MailError',
          },
          'enquiry.assignment_notification_failed',
        );
      }
    }

    /**
     * The submitter hears only about resolution, and only on the transition
     * into it. A spam-classified enquiry is never written to: the address on it
     * was never verified as belonging to the sender.
     */
    if (
      enquiry.status === 'resolved' &&
      previous.status !== 'resolved' &&
      previous.status !== 'spam'
    ) {
      try {
        await this.mailService.sendResolution(ctx, {
          email: enquiry.email,
          name: enquiry.name,
        });
      } catch (err) {
        this.logger?.error(
          {
            enquiryId: enquiry._id.toString(),
            errorName: err instanceof Error ? err.name : 'MailError',
          },
          'enquiry.resolution_notification_failed',
        );
      }
    }
  }
}
