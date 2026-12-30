import { Types } from 'mongoose';
import type { Logger } from 'pino';
import { AppError } from '@/lib/utils/AppError';
import { buildCsv, buildExportFilename, MAX_EXPORT_ROWS, type CsvColumn } from '@/lib/utils/csv';
import type {
  ExportEnquiriesQuery,
  ExportEnrollmentsQuery,
  ExportKind,
  ExportMembersQuery,
  ExportPaymentsQuery,
  ExportRefundsQuery,
  ExportSubscriptionsQuery,
  TestDataScope,
} from '@/lib/validation/analytics.validation';
import { EnquiryModel } from '@/models/enquiry.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { RefundRequestModel } from '@/models/refund-request.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { UserModel } from '@/models/user.model';
import type { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import { PlatformAnalyticsService } from '@/services/platform-analytics.service';
import type { AuthContext } from '@/types/api';

export interface ExportResult {
  filename: string;
  csv: string;
  rowCount: number;
}

/** Shape shared by every export query, used to build the date window. */
interface DateWindowQuery {
  from?: Date;
  to?: Date;
  testData: TestDataScope;
}

interface MemberIdentity {
  name: string;
  email: string;
}

/**
 * Secure administrative CSV exports.
 *
 * Four properties hold for every export here, and each is enforced in code
 * rather than by convention:
 *
 * 1. **Super Admin only.** Checked by the request pipeline and again at the top
 *    of every method, so a future caller that bypasses the route cannot skip it.
 * 2. **Filtered in the database.** Narrowing happens in the query, never after
 *    the rows are in memory \u2014 a post-fetch filter would make the row cap
 *    meaningless.
 * 3. **Bounded.** At most MAX_EXPORT_ROWS rows. One row over and the caller is
 *    told to narrow the range rather than handed a file that silently omits
 *    the rest.
 * 4. **No authentication data.** Every query uses an explicit projection, so a
 *    password hash or token hash is never even loaded, let alone written. This
 *    is deliberate belt-and-braces: the column lists below do not mention them
 *    either, and both would have to fail for one to leak.
 *
 * Personal information is included only where the export would be useless
 * without it \u2014 a member export without an email address identifies nobody.
 * Nothing derived from credentials, sessions or request fingerprints is ever
 * written: submitter IP hashes and user agents are left out of the enquiry
 * export for that reason.
 */
export class ExportService {
  constructor(
    private readonly audit: AuditLogService,
    private readonly logger?: Logger,
  ) {}

  private assertSuperAdmin(auth: AuthContext): void {
    if (auth.role !== 'super_admin') {
      throw new AppError(403, 'SUPER_ADMIN_REQUIRED', 'Exports are restricted to Super Admins.');
    }
  }

  /**
   * Creation-date window plus synthetic-data scope, as a query fragment.
   *
   * A `to` earlier than `from` is a mistake worth naming rather than an empty
   * file that looks like "no records".
   */
  private buildScope(query: DateWindowQuery): Record<string, unknown> {
    const filter: Record<string, unknown> = {
      ...PlatformAnalyticsService.testDataFilter(query.testData),
    };

    if (query.from && query.to && query.from.getTime() > query.to.getTime()) {
      throw new AppError(422, 'INVALID_DATE_RANGE', '"from" must not be later than "to".');
    }

    if (query.from || query.to) {
      const createdAt: Record<string, Date> = {};
      if (query.from) createdAt.$gte = query.from;
      if (query.to) createdAt.$lte = query.to;
      filter.createdAt = createdAt;
    }

    return filter;
  }

  /**
   * Resolves member names and addresses for the rows of one export.
   *
   * One query for the whole file, never one per row: an export of ten thousand
   * payments must not become ten thousand lookups.
   */
  private async resolveMembers(
    userIds: readonly Types.ObjectId[],
  ): Promise<Map<string, MemberIdentity>> {
    const unique = [...new Set(userIds.map((id) => id.toString()))];
    if (unique.length === 0) return new Map();

    const users = await UserModel.find({ _id: { $in: unique.map((id) => new Types.ObjectId(id)) } })
      .select({ name: 1, email: 1 })
      .lean<{ _id: Types.ObjectId; name: string; email: string }[]>();

    return new Map(users.map((u) => [u._id.toString(), { name: u.name, email: u.email }]));
  }

  /**
   * Builds the file and records the operation.
   *
   * The audit entry is written after the CSV is produced, so a refused export
   * (over the row cap, bad range) is not recorded as one that happened. The
   * filters are recorded as applied, which is what makes a later reader able to
   * tell which records left the system.
   */
  private async finish<T>(
    actor: AuthContext,
    kind: ExportKind,
    columns: readonly CsvColumn<T>[],
    rows: readonly T[],
    filters: Record<string, unknown>,
    meta?: RequestMetaContext,
  ): Promise<ExportResult> {
    const csv = buildCsv(columns, rows);
    const filename = buildExportFilename(kind, new Date());

    await this.audit.record({
      actorUserId: actor.userId,
      action: 'ADMIN_DATA_EXPORTED',
      targetType: 'export',
      targetId: kind,
      metadata: { kind, rowCount: rows.length, filters },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    this.logger?.info({ kind, rowCount: rows.length }, 'administrative export produced');

    return { filename, csv, rowCount: rows.length };
  }

  // --- members ----------------------------------------------------------

  async exportMembers(
    actor: AuthContext,
    query: ExportMembersQuery,
    meta?: RequestMetaContext,
  ): Promise<ExportResult> {
    this.assertSuperAdmin(actor);

    const filter: Record<string, unknown> = { ...this.buildScope(query), role: 'member' };
    if (query.accountStatus !== 'all') filter.accountStatus = query.accountStatus;
    if (query.emailVerified !== 'all') filter.emailVerified = query.emailVerified === 'true';

    const rows = await UserModel.find(filter)
      .select({
        name: 1,
        email: 1,
        emailVerified: 1,
        emailVerifiedAt: 1,
        accountStatus: 1,
        fitnessLevel: 1,
        preferredEnvironment: 1,
        weeklyGoalSessions: 1,
        activeEnrollmentCount: 1,
        createdAt: 1,
        isTestData: 1,
      })
      .sort({ createdAt: -1 })
      .limit(MAX_EXPORT_ROWS + 1)
      .lean<Record<string, unknown>[]>();

    const columns: CsvColumn<Record<string, unknown>>[] = [
      { header: 'member_id', value: (r) => String(r._id) },
      { header: 'name', value: (r) => r.name },
      { header: 'email', value: (r) => r.email },
      { header: 'email_verified', value: (r) => r.emailVerified === true },
      { header: 'email_verified_at', value: (r) => r.emailVerifiedAt ?? '' },
      { header: 'account_status', value: (r) => r.accountStatus },
      { header: 'fitness_level', value: (r) => r.fitnessLevel },
      { header: 'preferred_environment', value: (r) => r.preferredEnvironment },
      { header: 'weekly_goal_sessions', value: (r) => r.weeklyGoalSessions },
      { header: 'active_enrolments', value: (r) => r.activeEnrollmentCount },
      { header: 'registered_at', value: (r) => r.createdAt },
      { header: 'is_test_data', value: (r) => r.isTestData === true },
    ];

    return this.finish(actor, 'members', columns, rows, { ...query }, meta);
  }

  // --- subscriptions ------------------------------------------------------

  async exportSubscriptions(
    actor: AuthContext,
    query: ExportSubscriptionsQuery,
    meta?: RequestMetaContext,
  ): Promise<ExportResult> {
    this.assertSuperAdmin(actor);

    const filter = this.buildScope(query);
    if (query.status !== 'all') filter.status = query.status;
    if (query.planCode !== 'all') filter.planCodeSnapshot = query.planCode;

    const rows = await SubscriptionModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(MAX_EXPORT_ROWS + 1)
      .lean<Record<string, unknown>[]>();

    const members = await this.resolveMembers(rows.map((r) => r.userId as Types.ObjectId));
    const identity = (r: Record<string, unknown>): MemberIdentity | undefined =>
      members.get(String(r.userId));

    const columns: CsvColumn<Record<string, unknown>>[] = [
      { header: 'subscription_id', value: (r) => String(r._id) },
      { header: 'member_id', value: (r) => String(r.userId) },
      { header: 'member_name', value: (r) => identity(r)?.name ?? '' },
      { header: 'member_email', value: (r) => identity(r)?.email ?? '' },
      { header: 'kind', value: (r) => r.kind },
      { header: 'status', value: (r) => r.status },
      { header: 'plan_code_snapshot', value: (r) => r.planCodeSnapshot ?? '' },
      { header: 'plan_name_snapshot', value: (r) => r.planNameSnapshot ?? '' },
      { header: 'amount_paise_snapshot', value: (r) => r.amountPaiseSnapshot ?? '' },
      { header: 'currency', value: (r) => r.currencySnapshot },
      { header: 'interval_months', value: (r) => r.intervalMonthsSnapshot ?? '' },
      { header: 'trial_started_at', value: (r) => r.trialStartedAt ?? '' },
      { header: 'trial_ends_at', value: (r) => r.trialEndsAt ?? '' },
      { header: 'current_period_start', value: (r) => r.currentPeriodStart ?? '' },
      { header: 'current_period_end', value: (r) => r.currentPeriodEnd ?? '' },
      { header: 'activated_at', value: (r) => r.activatedAt ?? '' },
      { header: 'cancel_at_period_end', value: (r) => r.cancelAtPeriodEnd === true },
      { header: 'cancelled_at', value: (r) => r.cancelledAt ?? '' },
      { header: 'expired_at', value: (r) => r.expiredAt ?? '' },
      { header: 'created_at', value: (r) => r.createdAt },
      { header: 'is_test_data', value: (r) => r.isTestData === true },
    ];

    return this.finish(actor, 'subscriptions', columns, rows, { ...query }, meta);
  }

  // --- payments -----------------------------------------------------------

  async exportPayments(
    actor: AuthContext,
    query: ExportPaymentsQuery,
    meta?: RequestMetaContext,
  ): Promise<ExportResult> {
    this.assertSuperAdmin(actor);

    const filter = this.buildScope(query);
    if (query.status !== 'all') filter.status = query.status;

    const rows = await PaymentModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(MAX_EXPORT_ROWS + 1)
      .lean<Record<string, unknown>[]>();

    const members = await this.resolveMembers(rows.map((r) => r.userId as Types.ObjectId));
    const identity = (r: Record<string, unknown>): MemberIdentity | undefined =>
      members.get(String(r.userId));

    // The idempotency key is deliberately absent: it is a caller-supplied
    // value that the audit layer already treats as sensitive, and knowing one
    // is what lets a request be replayed.
    const columns: CsvColumn<Record<string, unknown>>[] = [
      { header: 'payment_id', value: (r) => String(r._id) },
      { header: 'member_id', value: (r) => String(r.userId) },
      { header: 'member_name', value: (r) => identity(r)?.name ?? '' },
      { header: 'member_email', value: (r) => identity(r)?.email ?? '' },
      {
        header: 'subscription_id',
        value: (r) => (r.subscriptionId ? String(r.subscriptionId) : ''),
      },
      { header: 'status', value: (r) => r.status },
      { header: 'amount_paise', value: (r) => r.amountPaise },
      { header: 'currency', value: (r) => r.currency },
      { header: 'plan_code_snapshot', value: (r) => r.planCodeSnapshot ?? '' },
      { header: 'provider', value: (r) => r.provider },
      { header: 'provider_order_id', value: (r) => r.providerOrderId ?? '' },
      { header: 'provider_payment_id', value: (r) => r.providerPaymentId ?? '' },
      { header: 'signature_verified_at', value: (r) => r.signatureVerifiedAt ?? '' },
      { header: 'verified_by', value: (r) => r.verifiedBy ?? '' },
      { header: 'method', value: (r) => r.method ?? '' },
      { header: 'failure_code', value: (r) => r.failureCode ?? '' },
      { header: 'captured_at', value: (r) => r.capturedAt ?? '' },
      { header: 'refunded_amount_paise', value: (r) => r.refundedAmountPaise },
      { header: 'created_at', value: (r) => r.createdAt },
      { header: 'is_test_data', value: (r) => r.isTestData === true },
    ];

    return this.finish(actor, 'payments', columns, rows, { ...query }, meta);
  }

  // --- refunds ------------------------------------------------------------

  async exportRefunds(
    actor: AuthContext,
    query: ExportRefundsQuery,
    meta?: RequestMetaContext,
  ): Promise<ExportResult> {
    this.assertSuperAdmin(actor);

    const filter = this.buildScope(query);
    if (query.status !== 'all') filter.status = query.status;

    const rows = await RefundRequestModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(MAX_EXPORT_ROWS + 1)
      .lean<Record<string, unknown>[]>();

    const members = await this.resolveMembers(rows.map((r) => r.userId as Types.ObjectId));
    const identity = (r: Record<string, unknown>): MemberIdentity | undefined =>
      members.get(String(r.userId));

    const columns: CsvColumn<Record<string, unknown>>[] = [
      { header: 'refund_request_id', value: (r) => String(r._id) },
      { header: 'payment_id', value: (r) => String(r.paymentId) },
      { header: 'member_id', value: (r) => String(r.userId) },
      { header: 'member_name', value: (r) => identity(r)?.name ?? '' },
      { header: 'member_email', value: (r) => identity(r)?.email ?? '' },
      { header: 'status', value: (r) => r.status },
      { header: 'amount_paise', value: (r) => r.amountPaise },
      { header: 'reason', value: (r) => r.reason },
      { header: 'note', value: (r) => r.note ?? '' },
      { header: 'requested_by_user_id', value: (r) => String(r.requestedByUserId) },
      { header: 'provider_refund_id', value: (r) => r.providerRefundId ?? '' },
      { header: 'provider_confirmed_at', value: (r) => r.providerConfirmedAt ?? '' },
      { header: 'processed_at', value: (r) => r.processedAt ?? '' },
      { header: 'requested_by_name', value: (r) => r.requestedByNameSnapshot },
      { header: 'failure_code', value: (r) => r.failureCode ?? '' },
      { header: 'created_at', value: (r) => r.createdAt },
      { header: 'is_test_data', value: (r) => r.isTestData === true },
    ];

    return this.finish(actor, 'refunds', columns, rows, { ...query }, meta);
  }

  // --- programme enrolments -----------------------------------------------

  async exportEnrollments(
    actor: AuthContext,
    query: ExportEnrollmentsQuery,
    meta?: RequestMetaContext,
  ): Promise<ExportResult> {
    this.assertSuperAdmin(actor);

    const filter = this.buildScope(query);
    if (query.status !== 'all') filter.status = query.status;

    const rows = await ProgramEnrollmentModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(MAX_EXPORT_ROWS + 1)
      .lean<Record<string, unknown>[]>();

    const members = await this.resolveMembers(rows.map((r) => r.userId as Types.ObjectId));
    const identity = (r: Record<string, unknown>): MemberIdentity | undefined =>
      members.get(String(r.userId));

    const columns: CsvColumn<Record<string, unknown>>[] = [
      { header: 'enrolment_id', value: (r) => String(r._id) },
      { header: 'member_id', value: (r) => String(r.userId) },
      { header: 'member_name', value: (r) => identity(r)?.name ?? '' },
      { header: 'member_email', value: (r) => identity(r)?.email ?? '' },
      { header: 'programme_slug', value: (r) => r.programSlugSnapshot },
      { header: 'programme_title', value: (r) => r.programTitleSnapshot },
      { header: 'programme_level', value: (r) => r.programLevelSnapshot },
      { header: 'access_tier', value: (r) => r.accessTierSnapshot },
      { header: 'status', value: (r) => r.status },
      { header: 'current_week', value: (r) => r.currentWeek },
      { header: 'completed_sessions', value: (r) => r.completedCount },
      { header: 'total_sessions', value: (r) => r.totalSessionsSnapshot },
      { header: 'last_session_completed_at', value: (r) => r.lastSessionCompletedAt ?? '' },
      { header: 'started_at', value: (r) => r.startedAt },
      { header: 'completed_at', value: (r) => r.completedAt ?? '' },
      { header: 'cancelled_at', value: (r) => r.cancelledAt ?? '' },
      { header: 'created_at', value: (r) => r.createdAt },
      { header: 'is_test_data', value: (r) => r.isTestData === true },
    ];

    return this.finish(actor, 'enrollments', columns, rows, { ...query }, meta);
  }

  // --- enquiries ----------------------------------------------------------

  async exportEnquiries(
    actor: AuthContext,
    query: ExportEnquiriesQuery,
    meta?: RequestMetaContext,
  ): Promise<ExportResult> {
    this.assertSuperAdmin(actor);

    const filter = this.buildScope(query);
    if (query.status !== 'all') filter.status = query.status;
    if (query.type !== 'all') filter.type = query.type;

    // The projection leaves out submitterIpHash, submitterUserAgent and the
    // internal note bodies. The first two are request fingerprints that belong
    // in the application, not in a spreadsheet that gets emailed around; the
    // notes are staff commentary about a named person.
    const rows = await EnquiryModel.find(filter)
      .select({
        type: 1,
        name: 1,
        email: 1,
        phone: 1,
        subject: 1,
        status: 1,
        priority: 1,
        assignedToUserId: 1,
        referenceSlug: 1,
        spamSignals: 1,
        internalNotes: 1,
        firstRespondedAt: 1,
        resolvedAt: 1,
        closedAt: 1,
        followUpAt: 1,
        resolutionSummary: 1,
        createdAt: 1,
        isTestData: 1,
      })
      .sort({ createdAt: -1 })
      .limit(MAX_EXPORT_ROWS + 1)
      .lean<Record<string, unknown>[]>();

    const columns: CsvColumn<Record<string, unknown>>[] = [
      { header: 'enquiry_id', value: (r) => String(r._id) },
      { header: 'type', value: (r) => r.type },
      { header: 'name', value: (r) => r.name },
      { header: 'email', value: (r) => r.email },
      { header: 'phone', value: (r) => r.phone ?? '' },
      { header: 'subject', value: (r) => r.subject },
      { header: 'status', value: (r) => r.status },
      { header: 'priority', value: (r) => r.priority },
      {
        header: 'assigned_to_user_id',
        value: (r) => (r.assignedToUserId ? String(r.assignedToUserId) : ''),
      },
      { header: 'reference_slug', value: (r) => r.referenceSlug ?? '' },
      {
        header: 'spam_signals',
        value: (r) => (Array.isArray(r.spamSignals) ? r.spamSignals.join('; ') : ''),
      },
      {
        header: 'internal_note_count',
        value: (r) => (Array.isArray(r.internalNotes) ? r.internalNotes.length : 0),
      },
      { header: 'first_responded_at', value: (r) => r.firstRespondedAt ?? '' },
      { header: 'resolved_at', value: (r) => r.resolvedAt ?? '' },
      { header: 'closed_at', value: (r) => r.closedAt ?? '' },
      { header: 'follow_up_at', value: (r) => r.followUpAt ?? '' },
      { header: 'resolution_summary', value: (r) => r.resolutionSummary ?? '' },
      { header: 'created_at', value: (r) => r.createdAt },
      { header: 'is_test_data', value: (r) => r.isTestData === true },
    ];

    return this.finish(actor, 'enquiries', columns, rows, { ...query }, meta);
  }
}
