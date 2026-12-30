import type { Logger } from 'pino';
import { AppError } from '@/lib/utils/AppError';
import type { PlatformAnalyticsQuery, TestDataScope } from '@/lib/validation/analytics.validation';
import { EnquiryModel } from '@/models/enquiry.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { ProgramModel } from '@/models/program.model';
import { RefundRequestModel } from '@/models/refund-request.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { UserModel } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';
import type { AuthContext, PlatformAnalyticsDto, UnavailableMetricDto } from '@/types/api';

/**
 * Metrics the platform is asked about but does not persist.
 *
 * Each of these could be produced as a number that looks right and means
 * nothing. Naming them, with the reason, is the only honest answer: a reader
 * can then tell an absent event from an untracked one, and a later phase can
 * decide whether the field is worth adding.
 */
const UNAVAILABLE_METRICS: readonly UnavailableMetricDto[] = [
  {
    metric: 'member.lastLoginAt',
    reason:
      'No last-login timestamp is written on the user record. Session rows carry their own creation time, but a session is created by token refresh as well as by sign-in, so it is not a login count.',
  },
  {
    metric: 'member.registrationSource',
    reason: 'Registration does not record a channel, campaign or referrer on the user record.',
  },
  {
    metric: 'payments.providerSettledTotals',
    reason:
      'Razorpay credentials are not configured, so no settlement report has been reconciled. The payment figures here are this application\u2019s own records.',
  },
  {
    metric: 'enquiries.firstResponseTime',
    reason:
      'firstRespondedAt is set only when an administrator records a reply in the application; replies sent from a mailbox outside it are not captured.',
  },
];

/** Milliseconds in a day, for the rolling window. */
const DAY_MS = 86_400_000;

type CountByStatus = { _id: string | null; count: number };

/**
 * Platform-wide reporting.
 *
 * Every number returned is a count or a sum over persisted documents. There is
 * no estimation, no extrapolation and no default-to-zero for something the
 * schema cannot answer: an unanswerable figure is listed in
 * `unavailableMetrics` instead of being invented.
 *
 * Reads only. The service never writes, so it cannot corrupt the records it
 * reports on.
 */
export class PlatformAnalyticsService {
  constructor(private readonly logger?: Logger) {}

  private assertSuperAdmin(auth: AuthContext): void {
    if (auth.role !== 'super_admin') {
      throw new AppError(
        403,
        'SUPER_ADMIN_REQUIRED',
        'Platform analytics are restricted to Super Admins.',
      );
    }
  }

  /**
   * Translates the synthetic-data scope into a filter fragment.
   *
   * `exclude` has to match documents where the marker is absent as well as
   * those where it is explicitly false: the field was added in Phase 6 and
   * every record written before then has no marker at all.
   */
  static testDataFilter(scope: TestDataScope): Record<string, unknown> {
    if (scope === 'only') return { isTestData: true };
    if (scope === 'exclude') return { isTestData: { $ne: true } };
    return {};
  }

  async getAnalytics(
    auth: AuthContext,
    query: PlatformAnalyticsQuery,
  ): Promise<PlatformAnalyticsDto> {
    this.assertSuperAdmin(auth);

    const now = new Date();
    const windowStart = new Date(now.getTime() - query.windowDays * DAY_MS);
    const synthetic = PlatformAnalyticsService.testDataFilter(query.testData);

    const [members, membership, payments, programmes, workouts, enquiries] = await Promise.all([
      this.getMemberAnalytics(synthetic, windowStart),
      this.getMembershipAnalytics(synthetic),
      this.getPaymentAnalytics(synthetic),
      this.getProgrammeAnalytics(synthetic),
      this.getWorkoutAnalytics(synthetic, windowStart, now),
      this.getEnquiryAnalytics(synthetic, now),
    ]);

    return {
      generatedAt: now.toISOString(),
      windowDays: query.windowDays,
      windowStart: windowStart.toISOString(),
      testDataScope: query.testData,
      members,
      membership,
      payments,
      programmes,
      workouts,
      enquiries,
      unavailableMetrics: [...UNAVAILABLE_METRICS],
    };
  }

  // --- members ----------------------------------------------------------

  private async getMemberAnalytics(
    synthetic: Record<string, unknown>,
    windowStart: Date,
  ): Promise<PlatformAnalyticsDto['members']> {
    const memberScope = { ...synthetic, role: 'member' as const };

    const [
      total,
      verified,
      pendingVerification,
      active,
      suspended,
      deleted,
      newInWindow,
      onTrial,
      paid,
    ] = await Promise.all([
      UserModel.countDocuments({ ...memberScope, accountStatus: { $ne: 'deleted' } }),
      UserModel.countDocuments({
        ...memberScope,
        emailVerified: true,
        accountStatus: { $ne: 'deleted' },
      }),
      UserModel.countDocuments({
        ...memberScope,
        emailVerified: false,
        accountStatus: { $ne: 'deleted' },
      }),
      UserModel.countDocuments({ ...memberScope, accountStatus: 'active' }),
      UserModel.countDocuments({ ...memberScope, accountStatus: 'suspended' }),
      UserModel.countDocuments({ ...memberScope, accountStatus: 'deleted' }),
      UserModel.countDocuments({
        ...memberScope,
        accountStatus: { $ne: 'deleted' },
        createdAt: { $gte: windowStart },
      }),
      SubscriptionModel.countDocuments({ ...synthetic, status: 'trialing' }),
      SubscriptionModel.countDocuments({ ...synthetic, status: 'active' }),
    ]);

    return {
      total,
      verified,
      pendingVerification,
      active,
      suspended,
      deleted,
      newInWindow,
      onTrial,
      paid,
    };
  }

  // --- membership -------------------------------------------------------

  private async getMembershipAnalytics(
    synthetic: Record<string, unknown>,
  ): Promise<PlatformAnalyticsDto['membership']> {
    const [byStatus, byPlan, renewalRows, cancellationsScheduled] = await Promise.all([
      SubscriptionModel.aggregate<CountByStatus>([
        { $match: synthetic },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      SubscriptionModel.aggregate<CountByStatus>([
        { $match: synthetic },
        { $group: { _id: '$planCodeSnapshot', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      // A renewal is a second or later settled payment against the same
      // subscription. Counting captured payments and subtracting the first one
      // per subscription is the only definition the records support: there is
      // no renewal event of its own.
      PaymentModel.aggregate<{ _id: null; renewals: number }>([
        {
          $match: {
            ...synthetic,
            subscriptionId: { $ne: null },
            status: { $in: ['captured', 'partially_refunded', 'refunded'] },
          },
        },
        { $group: { _id: '$subscriptionId', payments: { $sum: 1 } } },
        { $group: { _id: null, renewals: { $sum: { $subtract: ['$payments', 1] } } } },
      ]),
      SubscriptionModel.countDocuments({ ...synthetic, cancelAtPeriodEnd: true }),
    ]);

    const subscriptionsByStatus: Record<string, number> = {};
    for (const row of byStatus) {
      subscriptionsByStatus[row._id ?? 'unknown'] = row.count;
    }

    return {
      subscriptionsByStatus,
      planDistribution: byPlan.map((row) => ({
        planCode: row._id ?? 'none',
        count: row.count,
      })),
      renewals: renewalRows[0]?.renewals ?? 0,
      cancellationsScheduled,
    };
  }

  // --- payments ---------------------------------------------------------

  private async getPaymentAnalytics(
    synthetic: Record<string, unknown>,
  ): Promise<PlatformAnalyticsDto['payments']> {
    const [byStatus, refundRows] = await Promise.all([
      PaymentModel.aggregate<{ _id: string; count: number; amountPaise: number }>([
        { $match: synthetic },
        { $group: { _id: '$status', count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } },
      ]),
      // Only a provider-confirmed refund reduces the net. A requested or
      // processing refund has taken no money out yet.
      RefundRequestModel.aggregate<{ _id: null; amountPaise: number }>([
        { $match: { ...synthetic, status: 'succeeded' } },
        { $group: { _id: null, amountPaise: { $sum: '$amountPaise' } } },
      ]),
    ]);

    const index = new Map(byStatus.map((row) => [row._id, row]));
    const settledStatuses = ['captured', 'partially_refunded', 'refunded'] as const;

    // Gross counts every payment the provider settled. A later refund is a
    // separate event, not a retroactive un-capture, so it is subtracted once
    // from the net rather than removed from the gross.
    let successful = 0;
    let grossPaise = 0;
    for (const status of settledStatuses) {
      const row = index.get(status);
      successful += row?.count ?? 0;
      grossPaise += row?.amountPaise ?? 0;
    }

    const failed = index.get('failed')?.count ?? 0;
    const pending = (index.get('created')?.count ?? 0) + (index.get('authorized')?.count ?? 0);
    const refundedPaise = refundRows[0]?.amountPaise ?? 0;

    return {
      successful,
      failed,
      pending,
      grossPaise,
      refundedPaise,
      netPaise: grossPaise - refundedPaise,
      currency: 'INR',
      providerVerified: false,
    };
  }

  // --- programmes -------------------------------------------------------

  private async getProgrammeAnalytics(
    synthetic: Record<string, unknown>,
  ): Promise<PlatformAnalyticsDto['programmes']> {
    // Programmes are shared catalogue content: they carry no synthetic marker,
    // so the scope applies to enrolments only.
    const [published, draft, activeEnrollments, completedEnrollments, popularity] =
      await Promise.all([
        ProgramModel.countDocuments({ status: 'published' }),
        ProgramModel.countDocuments({ status: 'draft' }),
        ProgramEnrollmentModel.countDocuments({ ...synthetic, status: 'active' }),
        ProgramEnrollmentModel.countDocuments({ ...synthetic, status: 'completed' }),
        ProgramEnrollmentModel.aggregate<{
          _id: string;
          title: string;
          enrollments: number;
        }>([
          { $match: synthetic },
          {
            $group: {
              _id: '$programSlugSnapshot',
              title: { $first: '$programTitleSnapshot' },
              enrollments: { $sum: 1 },
            },
          },
          { $sort: { enrollments: -1, _id: 1 } },
          { $limit: 10 },
        ]),
      ]);

    return {
      published,
      draft,
      activeEnrollments,
      completedEnrollments,
      popularity: popularity.map((row) => ({
        programSlug: row._id,
        programTitle: row.title,
        enrollments: row.enrollments,
      })),
    };
  }

  // --- workouts ---------------------------------------------------------

  private async getWorkoutAnalytics(
    synthetic: Record<string, unknown>,
    windowStart: Date,
    now: Date,
  ): Promise<PlatformAnalyticsDto['workouts']> {
    const windowMatch = { ...synthetic, performedAt: { $gte: windowStart, $lte: now } };

    const [totalLogs, windowRows, activeMemberIds, weekly] = await Promise.all([
      WorkoutLogModel.countDocuments(synthetic),
      WorkoutLogModel.aggregate<{ _id: null; logs: number; volumeKg: number }>([
        { $match: windowMatch },
        { $group: { _id: null, logs: { $sum: 1 }, volumeKg: { $sum: '$totalVolumeKg' } } },
      ]),
      WorkoutLogModel.distinct('userId', windowMatch),
      WorkoutLogModel.aggregate<{ _id: string; logs: number; volumeKg: number }>([
        { $match: windowMatch },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m-%d', date: '$performedAt', timezone: 'UTC' },
            },
            logs: { $sum: 1 },
            volumeKg: { $sum: '$totalVolumeKg' },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    // Days are grouped into ISO weeks in the application rather than with
    // $isoWeek, so a window that spans a year boundary does not collapse two
    // different week ones into a single bucket.
    const buckets = new Map<string, { logs: number; volumeKg: number }>();
    for (const day of weekly) {
      const date = new Date(`${day._id}T00:00:00.000Z`);
      const dayOfWeek = (date.getUTCDay() + 6) % 7; // Monday = 0
      const weekStart = new Date(date.getTime() - dayOfWeek * DAY_MS).toISOString().slice(0, 10);
      const existing = buckets.get(weekStart) ?? { logs: 0, volumeKg: 0 };
      existing.logs += day.logs;
      existing.volumeKg += day.volumeKg;
      buckets.set(weekStart, existing);
    }

    return {
      totalLogs,
      logsInWindow: windowRows[0]?.logs ?? 0,
      activeMembersInWindow: activeMemberIds.length,
      totalVolumeKgInWindow: windowRows[0]?.volumeKg ?? 0,
      weeklyActivity: [...buckets.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([weekStart, value]) => ({
          weekStart,
          logs: value.logs,
          volumeKg: value.volumeKg,
        })),
    };
  }

  // --- enquiries --------------------------------------------------------

  private async getEnquiryAnalytics(
    synthetic: Record<string, unknown>,
    now: Date,
  ): Promise<PlatformAnalyticsDto['enquiries']> {
    const [total, pending, resolved, spam, overdue] = await Promise.all([
      EnquiryModel.countDocuments(synthetic),
      EnquiryModel.countDocuments({
        ...synthetic,
        status: { $in: ['new', 'open', 'awaiting_member'] },
      }),
      EnquiryModel.countDocuments({ ...synthetic, status: 'resolved' }),
      EnquiryModel.countDocuments({ ...synthetic, status: 'spam' }),
      EnquiryModel.countDocuments({
        ...synthetic,
        followUpAt: { $lt: now },
        status: { $nin: ['resolved', 'closed', 'spam'] },
      }),
    ]);

    return { total, pending, resolved, spam, overdue };
  }
}
