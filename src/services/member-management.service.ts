import { Types } from 'mongoose';
import type { Logger } from 'pino';
import { AppError } from '@/lib/utils/AppError';
import { escapeRegex } from '@/lib/utils/regex';
import type {
  ChangeMemberStatusInput,
  CreateAdminNoteInput,
  ListAdminMembersQuery,
  ListMemberSubResourceQuery,
  ListMemberWorkoutsQuery,
  UpdateAdminMemberInput,
  UpdateAdminNoteInput,
} from '@/lib/validation/member-management.validation';
import { AdminNoteModel, type IAdminNote } from '@/models/admin-note.model';
import { AuditLogModel } from '@/models/audit-log.model';
import { ENQUIRY_STATUSES, EnquiryModel } from '@/models/enquiry.model';
import { NutritionGuideModel } from '@/models/nutrition-guide.model';
import { PaymentModel, type IPayment } from '@/models/payment.model';
import {
  MAX_ACTIVE_ENROLLMENTS,
  ProgramEnrollmentModel,
  type IProgramEnrollment,
} from '@/models/program-enrollment.model';
import { SessionModel } from '@/models/session.model';
import { SubscriptionModel, type ISubscription } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import { UserModel, type IUser } from '@/models/user.model';
import { WorkoutLogModel, type IWorkoutLog } from '@/models/workout-log.model';
import { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import { toPaymentDto, toSubscriptionDto } from '@/services/billing.service';
import { toProgramEnrollmentDto } from '@/services/catalogue.service';
import { EntitlementService } from '@/services/entitlement.service';
import type { VerificationIssuer } from '@/services/verification-oversight.service';
import { toWorkoutLogDto } from '@/services/workout.service';
import type {
  AdminMemberAnalyticsDto,
  AdminMemberListItemDto,
  AdminMemberNoteDto,
  AdminMemberProfileDto,
  AdminMemberServiceRecordDto,
  AdminUserDto,
  AuthContext,
  MemberActivityItemDto,
  PaginationMeta,
  PaymentDto,
  ProgramEnrollmentDto,
  SubscriptionDto,
  WorkoutLogDto,
} from '@/types/api';

/**
 * Upper bound on how many member ids a related-collection filter may resolve.
 *
 * Filtering the directory by subscription or enrolment state means asking the
 * related collection which members qualify. Capping that id set keeps the query
 * bounded: beyond the cap the caller is told to narrow the search rather than
 * being served a silently truncated page.
 */
const MAX_RELATED_FILTER_IDS = 5000;

/** Enquiry statuses that still need attention. */
const OPEN_ENQUIRY_STATUSES = ENQUIRY_STATUSES.filter(
  (s) => s === 'new' || s === 'open' || s === 'awaiting_member',
);

type LeanUser = Omit<IUser, '_id'> & { _id: Types.ObjectId };
type LeanSubscription = Omit<ISubscription, '_id'> & { _id: Types.ObjectId };
type LeanPayment = Omit<IPayment, '_id'> & { _id: Types.ObjectId };
type LeanEnrollment = Omit<IProgramEnrollment, '_id'> & { _id: Types.ObjectId };
type LeanWorkout = Omit<IWorkoutLog, '_id'> & { _id: Types.ObjectId };
type LeanNote = Omit<IAdminNote, '_id'> & { _id: Types.ObjectId };

const ENTITLING_STATUSES = ['trialing', 'active', 'past_due'] as const;

function toAdminUserDto(doc: LeanUser): AdminUserDto {
  return {
    id: doc._id.toString(),
    name: doc.name,
    email: doc.email,
    role: doc.role,
    accountStatus: doc.accountStatus,
    emailVerified: doc.emailVerified,
    fitnessLevel: doc.fitnessLevel,
    preferredEnvironment: doc.preferredEnvironment,
    weeklyGoalSessions: doc.weeklyGoalSessions,
    createdAt: doc.createdAt.toISOString(),
    passwordChangedAt: doc.passwordChangedAt ? doc.passwordChangedAt.toISOString() : null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function toAdminNoteDto(doc: LeanNote): AdminMemberNoteDto {
  return {
    id: doc._id.toString(),
    body: doc.body,
    category: doc.category,
    status: doc.status,
    authorUserId: doc.authorUserId.toString(),
    authorName: doc.authorNameSnapshot,
    authorRole: doc.authorRoleSnapshot,
    archivedAt: doc.archivedAt ? doc.archivedAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function paginate(page: number, limit: number, totalItems: number): PaginationMeta {
  return { page, limit, totalItems, totalPages: Math.max(1, Math.ceil(totalItems / limit)) };
}

/**
 * Super Admin member management.
 *
 * Two rules shape every read here:
 *
 * 1. **Business concepts stay separate.** Registered, enrolled, purchased,
 *    trialing and entitled are reported as distinct facts. Nothing is collapsed
 *    into one "status" that would read as more than the data supports.
 * 2. **Untracked is said out loud.** Where the schema does not record something
 *    — content reads, registration source, last login — the DTO carries an
 *    explicit `tracked: false` rather than a zero or a plausible guess.
 *
 * Writes are narrow by construction: the only mutable profile fields are the
 * four presentational ones, and nothing in this service can alter a payment,
 * subscription or verification state.
 */
export class MemberManagementService {
  constructor(
    private readonly auditLogService: AuditLogService = new AuditLogService(),
    private readonly entitlementService: EntitlementService = new EntitlementService(),
    private readonly logger?: Logger,
    /**
     * Supplied only by the routes that offer verification oversight. Absent,
     * the resend endpoint reports the capability as unavailable rather than
     * minting a token with no way to deliver it.
     */
    private readonly verificationIssuer?: VerificationIssuer,
  ) {}

  /**
   * Server-side authorisation.
   *
   * Member records are Super Admin territory (OD-01). This is enforced here as
   * well as in the route's `allowedRoles` so a future handler that forgets the
   * role list still cannot read member data.
   */
  private assertSuperAdmin(actor: AuthContext): void {
    if (actor.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can manage member records.');
    }
  }

  private async resolveMember(actor: AuthContext, memberId: string): Promise<LeanUser> {
    this.assertSuperAdmin(actor);
    if (!Types.ObjectId.isValid(memberId)) {
      throw new AppError(400, 'INVALID_MEMBER_ID', 'Member identifier is invalid.');
    }
    const member = await UserModel.findById(memberId).lean<LeanUser>();
    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    }
    if (member.role !== 'member') {
      // An administrator is not a member record; routing one through this
      // surface would blur the RBAC boundary the directory depends on.
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    }
    return member;
  }

  async getAnalyticsOverview(actor: AuthContext): Promise<AdminMemberAnalyticsDto> {
    this.assertSuperAdmin(actor);
    const now = new Date();
    const last7 = new Date(now.getTime() - 7 * 86_400_000);
    const last30 = new Date(now.getTime() - 30 * 86_400_000);

    const [
      memberStatusRows,
      verifiedCount,
      registered7,
      registered30,
      subscriptionRows,
      trialsEver,
      enrollmentRows,
      paymentRows,
      workoutRows,
      enquiryRows,
    ] = await Promise.all([
      UserModel.aggregate<{ _id: string; count: number }>([
        { $match: { role: 'member' } },
        { $group: { _id: '$accountStatus', count: { $sum: 1 } } },
      ]),
      UserModel.countDocuments({ role: 'member', emailVerified: true }),
      UserModel.countDocuments({ role: 'member', createdAt: { $gte: last7 } }),
      UserModel.countDocuments({ role: 'member', createdAt: { $gte: last30 } }),
      SubscriptionModel.aggregate<{ _id: string; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      TrialConsumptionModel.countDocuments({}),
      ProgramEnrollmentModel.aggregate<{ _id: string; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      PaymentModel.aggregate<{
        _id: string;
        count: number;
        amountPaise: number;
        refundedPaise: number;
      }>([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            amountPaise: { $sum: '$amountPaise' },
            refundedPaise: { $sum: '$refundedAmountPaise' },
          },
        },
      ]),
      WorkoutLogModel.aggregate<{ _id: string; count: number }>([
        { $group: { _id: '$source', count: { $sum: 1 } } },
      ]),
      EnquiryModel.aggregate<{ _id: string; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    const statusMap = new Map(memberStatusRows.map((r) => [r._id, r.count]));
    const subMap = new Map(subscriptionRows.map((r) => [r._id, r.count]));
    const enrollMap = new Map(enrollmentRows.map((r) => [r._id, r.count]));
    const payMap = new Map(paymentRows.map((r) => [r._id, r]));
    const workoutMap = new Map(workoutRows.map((r) => [r._id, r.count]));

    const totalMembers = memberStatusRows.reduce((sum, row) => sum + row.count, 0);
    const totalEnrollments = enrollmentRows.reduce((sum, row) => sum + row.count, 0);

    const captured = payMap.get('captured');
    const refunded = payMap.get('refunded');
    const partiallyRefunded = payMap.get('partially_refunded');

    return {
      generatedAt: now.toISOString(),
      members: {
        total: totalMembers,
        verified: verifiedCount,
        pendingVerification: statusMap.get('pending_verification') ?? 0,
        active: statusMap.get('active') ?? 0,
        suspended: statusMap.get('suspended') ?? 0,
        deleted: statusMap.get('deleted') ?? 0,
        registeredLast7Days: registered7,
        registeredLast30Days: registered30,
      },
      subscriptions: {
        trialing: subMap.get('trialing') ?? 0,
        activePaid: subMap.get('active') ?? 0,
        pastDue: subMap.get('past_due') ?? 0,
        cancelled: subMap.get('cancelled') ?? 0,
        expired: subMap.get('expired') ?? 0,
        pending: subMap.get('pending') ?? 0,
        trialsEverStarted: trialsEver,
      },
      enrollments: {
        total: totalEnrollments,
        active: enrollMap.get('active') ?? 0,
        paused: enrollMap.get('paused') ?? 0,
        completed: enrollMap.get('completed') ?? 0,
        cancelled: enrollMap.get('cancelled') ?? 0,
      },
      payments: {
        capturedCount: captured?.count ?? 0,
        capturedAmountPaise: captured?.amountPaise ?? 0,
        failedCount: payMap.get('failed')?.count ?? 0,
        refundedCount: (refunded?.count ?? 0) + (partiallyRefunded?.count ?? 0),
        refundedAmountPaise:
          (refunded?.refundedPaise ?? 0) + (partiallyRefunded?.refundedPaise ?? 0),
        pendingCount: (payMap.get('created')?.count ?? 0) + (payMap.get('authorized')?.count ?? 0),
        currency: 'INR',
      },
      workouts: {
        manualLogged: workoutMap.get('manual') ?? 0,
        programSessionsCompleted: workoutMap.get('program_session') ?? 0,
      },
      enquiries: {
        tracked: true,
        total: enquiryRows.reduce((sum, r) => sum + r.count, 0),
        open: OPEN_ENQUIRY_STATUSES.reduce(
          (sum, status) => sum + (enquiryRows.find((r) => r._id === status)?.count ?? 0),
          0,
        ),
      },
    };
  }

  /**
   * Resolves the member ids matching a related-collection filter.
   *
   * Returns `null` when the filter is inactive, so the caller can tell "no
   * filter" apart from "filter matched nobody".
   */
  private async resolveRelatedMemberIds(
    query: ListAdminMembersQuery,
  ): Promise<Types.ObjectId[] | null> {
    const idSets: Types.ObjectId[][] = [];

    if (query.subscriptionStatus !== 'all' && query.subscriptionStatus !== 'none') {
      const ids = await SubscriptionModel.distinct('userId', {
        status: query.subscriptionStatus,
      });
      idSets.push(ids as Types.ObjectId[]);
    }
    if (query.planCode !== 'all') {
      const ids = await SubscriptionModel.distinct('userId', {
        planCodeSnapshot: query.planCode,
      });
      idSets.push(ids as Types.ObjectId[]);
    }
    if (query.enrollmentStatus !== 'all') {
      const filter = query.enrollmentStatus === 'any' ? {} : { status: query.enrollmentStatus };
      const ids = await ProgramEnrollmentModel.distinct('userId', filter);
      idSets.push(ids as Types.ObjectId[]);
    }

    if (idSets.length === 0) {
      return null;
    }

    for (const set of idSets) {
      if (set.length > MAX_RELATED_FILTER_IDS) {
        throw new AppError(
          400,
          'FILTER_TOO_BROAD',
          'This filter matches too many members to resolve. Narrow the search and try again.',
        );
      }
    }

    // Intersect so multiple filters compose as AND, not OR.
    const first = idSets[0] ?? [];
    let intersection = first.map((id) => id.toString());
    for (const set of idSets.slice(1)) {
      const allowed = new Set(set.map((id) => id.toString()));
      intersection = intersection.filter((id) => allowed.has(id));
    }
    return intersection.map((id) => new Types.ObjectId(id));
  }

  async listMembers(
    actor: AuthContext,
    query: ListAdminMembersQuery,
  ): Promise<{ members: AdminMemberListItemDto[]; pagination: PaginationMeta }> {
    this.assertSuperAdmin(actor);

    const filter: Record<string, unknown> = { role: 'member' };
    if (query.accountStatus !== 'all') {
      filter.accountStatus = query.accountStatus;
    }
    if (query.emailVerified !== 'all') {
      filter.emailVerified = query.emailVerified === 'verified';
    }
    if (query.search) {
      const safe = new RegExp(escapeRegex(query.search), 'i');
      filter.$or = [{ name: safe }, { email: safe }];
    }
    if (query.registeredFrom || query.registeredTo) {
      const range: Record<string, Date> = {};
      if (query.registeredFrom) range.$gte = query.registeredFrom;
      if (query.registeredTo) range.$lte = query.registeredTo;
      filter.createdAt = range;
    }

    const relatedIds = await this.resolveRelatedMemberIds(query);
    if (relatedIds !== null) {
      filter._id = { $in: relatedIds };
    }

    const skip = (query.page - 1) * query.limit;
    const [users, totalItems] = await Promise.all([
      UserModel.find(filter)
        .sort({ [query.sortBy]: query.sortOrder === 'asc' ? 1 : -1, _id: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanUser[]>(),
      UserModel.countDocuments(filter),
    ]);

    if (users.length === 0) {
      return { members: [], pagination: paginate(query.page, query.limit, totalItems) };
    }

    // Related data is fetched for *this page only* — a fixed number of bounded
    // queries regardless of how many members exist. Never one query per row.
    const pageIds = users.map((u) => u._id);
    const [subscriptions, trials, enrollmentRows, paymentRows, lastActivityRows] =
      await Promise.all([
        SubscriptionModel.find({ userId: { $in: pageIds } })
          .sort({ createdAt: -1 })
          .lean<LeanSubscription[]>(),
        TrialConsumptionModel.find({ userId: { $in: pageIds } })
          .select('userId')
          .lean(),
        ProgramEnrollmentModel.aggregate<{
          _id: Types.ObjectId;
          total: number;
          active: number;
        }>([
          { $match: { userId: { $in: pageIds } } },
          {
            $group: {
              _id: '$userId',
              total: { $sum: 1 },
              active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } },
            },
          },
        ]),
        PaymentModel.aggregate<{
          _id: Types.ObjectId;
          capturedCount: number;
          capturedAmountPaise: number;
          lastStatus: string;
        }>([
          { $match: { userId: { $in: pageIds } } },
          { $sort: { createdAt: -1 } },
          {
            $group: {
              _id: '$userId',
              capturedCount: { $sum: { $cond: [{ $eq: ['$status', 'captured'] }, 1, 0] } },
              capturedAmountPaise: {
                $sum: { $cond: [{ $eq: ['$status', 'captured'] }, '$amountPaise', 0] },
              },
              lastStatus: { $first: '$status' },
            },
          },
        ]),
        AuditLogModel.aggregate<{ _id: Types.ObjectId; lastAt: Date }>([
          { $match: { actorUserId: { $in: pageIds } } },
          { $group: { _id: '$actorUserId', lastAt: { $max: '$createdAt' } } },
        ]),
      ]);

    const entitlingByUser = new Map<string, LeanSubscription>();
    const latestByUser = new Map<string, LeanSubscription>();
    for (const sub of subscriptions) {
      const key = sub.userId.toString();
      if (!latestByUser.has(key)) latestByUser.set(key, sub);
      if (
        !entitlingByUser.has(key) &&
        (ENTITLING_STATUSES as readonly string[]).includes(sub.status)
      ) {
        entitlingByUser.set(key, sub);
      }
    }
    const trialUserIds = new Set(trials.map((t) => t.userId.toString()));
    const enrollmentByUser = new Map(enrollmentRows.map((r) => [r._id.toString(), r]));
    const paymentByUser = new Map(paymentRows.map((r) => [r._id.toString(), r]));
    const activityByUser = new Map(lastActivityRows.map((r) => [r._id.toString(), r.lastAt]));

    const members = users.map((user): AdminMemberListItemDto => {
      const key = user._id.toString();
      const sub = entitlingByUser.get(key) ?? latestByUser.get(key) ?? null;
      const enrollment = enrollmentByUser.get(key);
      const payment = paymentByUser.get(key);
      return {
        id: key,
        name: user.name,
        email: user.email,
        registeredAt: user.createdAt.toISOString(),
        // Carried through so the directory can show synthetic members as
        // synthetic rather than leaving an administrator to guess.
        isTestData: user.isTestData === true,
        emailVerified: user.emailVerified,
        accountStatus: user.accountStatus,
        lastActivityAt: activityByUser.get(key)?.toISOString() ?? null,
        membership: {
          status: sub ? sub.status : 'none',
          planCode: sub?.planCodeSnapshot ?? null,
          planName: sub?.planNameSnapshot ?? null,
          currentPeriodEnd: sub?.currentPeriodEnd?.toISOString() ?? null,
          trialEndsAt: sub?.trialEndsAt?.toISOString() ?? null,
        },
        trialUsed: trialUserIds.has(key),
        enrollments: { active: enrollment?.active ?? 0, total: enrollment?.total ?? 0 },
        payments: {
          capturedCount: payment?.capturedCount ?? 0,
          capturedAmountPaise: payment?.capturedAmountPaise ?? 0,
          lastPaymentStatus: payment?.lastStatus ?? null,
        },
      };
    });

    return { members, pagination: paginate(query.page, query.limit, totalItems) };
  }

  async getMemberProfile(actor: AuthContext, memberId: string): Promise<AdminMemberProfileDto> {
    const member = await this.resolveMember(actor, memberId);
    const memberObjectId = member._id;

    const [
      resolvedEntitlement,
      currentSubscription,
      trial,
      enrollmentCounts,
      nutritionFree,
      nutritionProtected,
      paymentSummary,
      workoutSummary,
      lastWorkout,
      activeSessions,
      notesCount,
    ] = await Promise.all([
      this.entitlementService.resolveForUser(memberObjectId),
      SubscriptionModel.findOne({ userId: memberObjectId })
        .sort({ createdAt: -1 })
        .lean<LeanSubscription>(),
      TrialConsumptionModel.findOne({ userId: memberObjectId }).lean(),
      ProgramEnrollmentModel.aggregate<{ _id: null; total: number; active: number }>([
        { $match: { userId: memberObjectId } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } },
          },
        },
      ]),
      NutritionGuideModel.countDocuments({ status: 'published', accessTier: 'free' }),
      NutritionGuideModel.countDocuments({
        status: 'published',
        accessTier: { $in: ['trial_or_paid', 'paid_only'] },
      }),
      PaymentModel.aggregate<{
        _id: null;
        capturedCount: number;
        capturedAmountPaise: number;
        failedCount: number;
        refundedAmountPaise: number;
      }>([
        { $match: { userId: memberObjectId } },
        {
          $group: {
            _id: null,
            capturedCount: { $sum: { $cond: [{ $eq: ['$status', 'captured'] }, 1, 0] } },
            capturedAmountPaise: {
              $sum: { $cond: [{ $eq: ['$status', 'captured'] }, '$amountPaise', 0] },
            },
            failedCount: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
            refundedAmountPaise: { $sum: '$refundedAmountPaise' },
          },
        },
      ]),
      WorkoutLogModel.aggregate<{ _id: string; count: number; minutes: number }>([
        { $match: { userId: memberObjectId } },
        {
          $group: { _id: '$source', count: { $sum: 1 }, minutes: { $sum: '$durationMinutes' } },
        },
      ]),
      WorkoutLogModel.findOne({ userId: memberObjectId })
        .sort({ performedAt: -1 })
        .select('performedAt')
        .lean(),
      SessionModel.countDocuments({ userId: memberObjectId, revokedAt: null }),
      AdminNoteModel.countDocuments({ memberId: memberObjectId, status: 'active' }),
    ]);

    const workoutMap = new Map(workoutSummary.map((r) => [r._id, r]));
    const enrollment = enrollmentCounts[0];
    const payments = paymentSummary[0];

    return {
      account: toAdminUserDto(member),
      verification: {
        emailVerified: member.emailVerified,
        emailVerifiedAt: member.emailVerifiedAt ? member.emailVerifiedAt.toISOString() : null,
        accountStatus: member.accountStatus,
        registeredAt: member.createdAt.toISOString(),
        registrationSource: null,
        registrationSourceTracked: false,
        deletedAt: member.deletedAt ? member.deletedAt.toISOString() : null,
      },
      entitlement: resolvedEntitlement.snapshot,
      membership: {
        current: currentSubscription ? toSubscriptionDto(currentSubscription) : null,
        trialUsed: trial !== null,
        trialStartedAt: trial?.startedAt.toISOString() ?? null,
        trialEndsAt: trial?.endsAt.toISOString() ?? null,
      },
      programs: {
        activeCount: enrollment?.active ?? 0,
        totalCount: enrollment?.total ?? 0,
        maxActiveAllowed: MAX_ACTIVE_ENROLLMENTS,
      },
      nutrition: {
        entitledGuideCount: resolvedEntitlement.snapshot.canAccessProtectedNutrition
          ? nutritionFree + nutritionProtected
          : nutritionFree,
        freeGuideCount: nutritionFree,
        protectedGuideCount: nutritionProtected,
        canAccessProtected: resolvedEntitlement.snapshot.canAccessProtectedNutrition,
        accessEventsTracked: false,
      },
      payments: {
        capturedCount: payments?.capturedCount ?? 0,
        capturedAmountPaise: payments?.capturedAmountPaise ?? 0,
        failedCount: payments?.failedCount ?? 0,
        refundedAmountPaise: payments?.refundedAmountPaise ?? 0,
        currency: 'INR',
      },
      workouts: {
        manualCount: workoutMap.get('manual')?.count ?? 0,
        programSessionCount: workoutMap.get('program_session')?.count ?? 0,
        totalDurationMinutes: workoutSummary.reduce((sum, row) => sum + row.minutes, 0),
        lastWorkoutAt: lastWorkout?.performedAt?.toISOString() ?? null,
      },
      security: {
        activeSessionCount: activeSessions,
        // No login-timestamp column exists; the nearest honest signal is the
        // authentication audit trail, which the Activity tab already surfaces.
        lastLoginAt: null,
        lastLoginTracked: false,
        tokenVersion: member.tokenVersion,
        passwordChangedAt: member.passwordChangedAt ? member.passwordChangedAt.toISOString() : null,
      },
      notesCount: notesCount,
    };
  }

  async updateMember(
    actor: AuthContext,
    memberId: string,
    input: UpdateAdminMemberInput,
    meta: RequestMetaContext,
  ): Promise<{ member: AdminUserDto }> {
    const member = await this.resolveMember(actor, memberId);

    const updated = await UserModel.findOneAndUpdate(
      { _id: member._id, role: 'member' },
      { $set: input },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanUser>();
    if (!updated) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    }

    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_MEMBER_PROFILE_UPDATED',
      targetType: 'user',
      targetId: member._id.toString(),
      metadata: { fields: Object.keys(input) },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { member: toAdminUserDto(updated) };
  }

  async listMemberEnrollments(
    actor: AuthContext,
    memberId: string,
    query: ListMemberSubResourceQuery,
  ): Promise<{ enrollments: ProgramEnrollmentDto[]; pagination: PaginationMeta }> {
    const member = await this.resolveMember(actor, memberId);
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      ProgramEnrollmentModel.find({ userId: member._id })
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanEnrollment[]>(),
      ProgramEnrollmentModel.countDocuments({ userId: member._id }),
    ]);
    return {
      enrollments: docs.map((doc) => toProgramEnrollmentDto(doc)),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  async listMemberSubscriptions(
    actor: AuthContext,
    memberId: string,
    query: ListMemberSubResourceQuery,
  ): Promise<{ subscriptions: SubscriptionDto[]; pagination: PaginationMeta }> {
    const member = await this.resolveMember(actor, memberId);
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      SubscriptionModel.find({ userId: member._id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanSubscription[]>(),
      SubscriptionModel.countDocuments({ userId: member._id }),
    ]);
    return {
      subscriptions: docs.map((doc) => toSubscriptionDto(doc)),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  async listMemberPayments(
    actor: AuthContext,
    memberId: string,
    query: ListMemberSubResourceQuery,
  ): Promise<{ payments: PaymentDto[]; pagination: PaginationMeta }> {
    const member = await this.resolveMember(actor, memberId);
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      PaymentModel.find({ userId: member._id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanPayment[]>(),
      PaymentModel.countDocuments({ userId: member._id }),
    ]);
    return {
      payments: docs.map((doc) => toPaymentDto(doc)),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  async listMemberWorkouts(
    actor: AuthContext,
    memberId: string,
    query: ListMemberWorkoutsQuery,
  ): Promise<{
    workouts: WorkoutLogDto[];
    pagination: PaginationMeta;
    summary: { manualCount: number; programSessionCount: number; totalDurationMinutes: number };
  }> {
    const member = await this.resolveMember(actor, memberId);
    const filter: Record<string, unknown> = { userId: member._id };
    if (query.source !== 'all') {
      filter.source = query.source;
    }
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems, summaryRows] = await Promise.all([
      WorkoutLogModel.find(filter)
        .sort({ performedAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanWorkout[]>(),
      WorkoutLogModel.countDocuments(filter),
      WorkoutLogModel.aggregate<{ _id: string; count: number; minutes: number }>([
        { $match: { userId: member._id } },
        { $group: { _id: '$source', count: { $sum: 1 }, minutes: { $sum: '$durationMinutes' } } },
      ]),
    ]);
    const map = new Map(summaryRows.map((r) => [r._id, r]));
    return {
      workouts: docs.map((doc) => toWorkoutLogDto(doc)),
      pagination: paginate(query.page, query.limit, totalItems),
      summary: {
        manualCount: map.get('manual')?.count ?? 0,
        programSessionCount: map.get('program_session')?.count ?? 0,
        totalDurationMinutes: summaryRows.reduce((sum, row) => sum + row.minutes, 0),
      },
    };
  }

  /**
   * Assembles the "services & purchases" view.
   *
   * Each row names the concept it came from and the lifecycle stage the data
   * actually supports. Nutrition appears as an **entitlement** row, not as a
   * list of guides the member read — because reads are not recorded, and
   * presenting entitlement as consumption would be a false claim.
   */
  async listMemberServices(
    actor: AuthContext,
    memberId: string,
  ): Promise<{ services: AdminMemberServiceRecordDto[]; untrackedConcepts: string[] }> {
    const member = await this.resolveMember(actor, memberId);

    const [enrollments, subscriptions, payments, resolved, protectedGuides] = await Promise.all([
      ProgramEnrollmentModel.find({ userId: member._id })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean<LeanEnrollment[]>(),
      SubscriptionModel.find({ userId: member._id })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean<LeanSubscription[]>(),
      PaymentModel.find({ userId: member._id, status: 'captured' })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean<LeanPayment[]>(),
      this.entitlementService.resolveForUser(member._id),
      NutritionGuideModel.countDocuments({
        status: 'published',
        accessTier: { $in: ['trial_or_paid', 'paid_only'] },
      }),
    ]);

    const paymentBySubscription = new Map(
      payments.filter((p) => p.subscriptionId !== null).map((p) => [String(p.subscriptionId), p]),
    );

    const services: AdminMemberServiceRecordDto[] = [];

    for (const enrollment of enrollments) {
      services.push({
        kind: 'program_enrollment',
        referenceId: enrollment._id.toString(),
        title: enrollment.programTitleSnapshot,
        stage:
          enrollment.status === 'active'
            ? 'enrolled'
            : enrollment.status === 'cancelled'
              ? 'cancelled'
              : enrollment.status === 'completed'
                ? 'enrolled'
                : 'registered',
        // Enrolment is not a purchase: programme access comes from membership.
        amountPaise: null,
        currency: null,
        occurredAt: enrollment.startedAt.toISOString(),
        status: enrollment.status,
        note: 'Programme enrolment. Access is granted by membership entitlement, not by a separate purchase.',
      });
    }

    for (const subscription of subscriptions) {
      const payment = paymentBySubscription.get(subscription._id.toString());
      const stage: AdminMemberServiceRecordDto['stage'] =
        subscription.status === 'active'
          ? 'active'
          : subscription.status === 'trialing'
            ? 'selected'
            : subscription.status === 'cancelled'
              ? 'cancelled'
              : subscription.status === 'expired'
                ? 'expired'
                : subscription.status === 'pending'
                  ? 'selected'
                  : 'registered';
      services.push({
        kind: 'membership_subscription',
        referenceId: subscription._id.toString(),
        title: subscription.planNameSnapshot ?? 'Membership',
        stage: payment ? (subscription.status === 'active' ? 'active' : 'purchased') : stage,
        amountPaise: payment ? payment.amountPaise : subscription.amountPaiseSnapshot,
        currency: 'INR',
        occurredAt: (subscription.activatedAt ?? subscription.createdAt).toISOString(),
        status: subscription.status,
        note:
          subscription.kind === 'trial_internal'
            ? 'Cardless internal trial. No payment was taken.'
            : payment
              ? 'Paid membership with a verified captured payment.'
              : 'Checkout started; no verified payment is recorded against it.',
      });
    }

    services.push({
      kind: 'nutrition_entitlement',
      referenceId: `nutrition:${member._id.toString()}`,
      title: 'Protected nutrition guides',
      stage: resolved.snapshot.canAccessProtectedNutrition ? 'active' : 'untracked',
      amountPaise: null,
      currency: null,
      occurredAt: null,
      status: resolved.snapshot.canAccessProtectedNutrition ? 'entitled' : 'not_entitled',
      note: `Entitlement covers ${protectedGuides} protected guide(s). Per-guide reads are not recorded, so this is entitlement only — not evidence of consumption.`,
    });

    return {
      services,
      untrackedConcepts: [
        'nutrition_guide_reads',
        'programme_page_views',
        'service_selection_without_enrolment',
        'registration_source',
      ],
    };
  }

  async listMemberActivity(
    actor: AuthContext,
    memberId: string,
    query: ListMemberSubResourceQuery,
  ): Promise<{ items: MemberActivityItemDto[]; pagination: PaginationMeta }> {
    const member = await this.resolveMember(actor, memberId);
    const filter = { actorUserId: member._id };
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      AuditLogModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .select('action targetType targetId createdAt')
        .lean(),
      AuditLogModel.countDocuments(filter),
    ]);
    return {
      items: docs.map((doc) => ({
        id: doc._id.toString(),
        type:
          doc.action.startsWith('MEMBER_PROGRAM') || doc.action.startsWith('MEMBER_ENROLLMENT')
            ? ('enrollment' as const)
            : ('account' as const),
        title: doc.action,
        action: doc.action,
        occurredAt: doc.createdAt.toISOString(),
        referenceId: doc.targetId,
      })),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  /**
   * Audit entries *about* the member, whoever performed them.
   *
   * This differs from the activity feed: it includes administrative actions
   * taken against the account, which is exactly what an auditor needs.
   */
  async listMemberAuditLogs(
    actor: AuthContext,
    memberId: string,
    query: ListMemberSubResourceQuery,
  ): Promise<{
    auditLogs: Array<{
      id: string;
      action: string;
      actorUserId: string | null;
      targetType: string;
      targetId: string | null;
      createdAt: string;
    }>;
    pagination: PaginationMeta;
  }> {
    const member = await this.resolveMember(actor, memberId);
    const memberIdString = member._id.toString();
    const filter = {
      $or: [{ actorUserId: member._id }, { targetType: 'user', targetId: memberIdString }],
    };
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      AuditLogModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .select('action actorUserId targetType targetId createdAt')
        .lean(),
      AuditLogModel.countDocuments(filter),
    ]);
    return {
      auditLogs: docs.map((doc) => ({
        id: doc._id.toString(),
        action: doc.action,
        actorUserId: doc.actorUserId ? doc.actorUserId.toString() : null,
        targetType: doc.targetType,
        targetId: doc.targetId,
        createdAt: doc.createdAt.toISOString(),
      })),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  async listNotes(
    actor: AuthContext,
    memberId: string,
    query: ListMemberSubResourceQuery,
  ): Promise<{ notes: AdminMemberNoteDto[]; pagination: PaginationMeta }> {
    const member = await this.resolveMember(actor, memberId);
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      AdminNoteModel.find({ memberId: member._id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanNote[]>(),
      AdminNoteModel.countDocuments({ memberId: member._id }),
    ]);
    return {
      notes: docs.map((doc) => toAdminNoteDto(doc)),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  async createNote(
    actor: AuthContext,
    memberId: string,
    input: CreateAdminNoteInput,
    meta: RequestMetaContext,
  ): Promise<{ note: AdminMemberNoteDto }> {
    const member = await this.resolveMember(actor, memberId);

    const created = await AdminNoteModel.create({
      memberId: member._id,
      authorUserId: new Types.ObjectId(actor.userId),
      authorNameSnapshot: actor.user.name,
      authorRoleSnapshot: actor.role,
      category: input.category,
      body: input.body,
      status: 'active',
    });

    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_MEMBER_NOTE_CREATED',
      targetType: 'admin_note',
      targetId: created._id.toString(),
      // The note body itself is never copied into the audit metadata.
      metadata: { memberId: member._id.toString(), category: input.category },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { note: toAdminNoteDto(created.toObject() as LeanNote) };
  }

  async updateNote(
    actor: AuthContext,
    memberId: string,
    noteId: string,
    input: UpdateAdminNoteInput,
    meta: RequestMetaContext,
  ): Promise<{ note: AdminMemberNoteDto }> {
    const member = await this.resolveMember(actor, memberId);
    if (!Types.ObjectId.isValid(noteId)) {
      throw new AppError(400, 'INVALID_NOTE_ID', 'Note identifier is invalid.');
    }

    const patch: Record<string, unknown> = {};
    if (input.body !== undefined) patch.body = input.body;
    if (input.category !== undefined) patch.category = input.category;
    if (input.status !== undefined) {
      patch.status = input.status;
      // Archiving is reversible and always records who did it; notes are
      // never hard-deleted, so the trail cannot be erased.
      patch.archivedAt = input.status === 'archived' ? new Date() : null;
      patch.archivedByUserId =
        input.status === 'archived' ? new Types.ObjectId(actor.userId) : null;
    }

    const updated = await AdminNoteModel.findOneAndUpdate(
      { _id: new Types.ObjectId(noteId), memberId: member._id },
      { $set: patch },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanNote>();
    if (!updated) {
      throw new AppError(404, 'NOTE_NOT_FOUND', 'Administrative note not found.');
    }

    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_MEMBER_NOTE_UPDATED',
      targetType: 'admin_note',
      targetId: updated._id.toString(),
      metadata: { memberId: member._id.toString(), fields: Object.keys(input) },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { note: toAdminNoteDto(updated) };
  }
  // --- account status & verification oversight (Phase 6.2) --------------

  /**
   * Suspends or reactivates a member account.
   *
   * Suspension is not a label: it increments `tokenVersion` and revokes every
   * session, so an access token already in a browser stops working at its next
   * request rather than lasting out its lifetime. The two writes are ordered so
   * the token version lands first — if session revocation then failed, the
   * member would still be locked out, which is the safe direction to fail in.
   *
   * Only an account with role `member` reaches here: `resolveMember` turns an
   * administrator away with 404, so this route can never be used to suspend a
   * colleague or the Super Admin.
   */
  async changeMemberStatus(
    actor: AuthContext,
    memberId: string,
    input: ChangeMemberStatusInput,
    meta: RequestMetaContext,
  ): Promise<{ member: AdminUserDto }> {
    const member = await this.resolveMember(actor, memberId);

    if (member.accountStatus === 'deleted') {
      throw new AppError(
        409,
        'MEMBER_DELETED',
        'This account has been deleted and its status can no longer be changed.',
      );
    }
    if (member.accountStatus === input.accountStatus) {
      throw new AppError(
        409,
        'STATUS_UNCHANGED',
        `This account is already ${input.accountStatus}.`,
      );
    }
    /**
     * Reactivating an unverified account would hand it the `active` state the
     * verification flow is supposed to grant, so the two are kept apart: the
     * member finishes verification and the account becomes active on its own.
     */
    if (input.accountStatus === 'active' && !member.emailVerified) {
      throw new AppError(
        409,
        'EMAIL_NOT_VERIFIED',
        'This account has not verified its email address. Reactivating it here would bypass verification.',
      );
    }

    const update: Record<string, unknown> = { $set: { accountStatus: input.accountStatus } };
    if (input.accountStatus === 'suspended') {
      update.$inc = { tokenVersion: 1 };
    }

    const updated = await UserModel.findOneAndUpdate({ _id: member._id, role: 'member' }, update, {
      returnDocument: 'after',
      runValidators: true,
    }).lean<LeanUser>();
    if (!updated) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    }

    if (input.accountStatus === 'suspended') {
      await SessionModel.updateMany(
        { userId: member._id, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );
    }

    // `recordStrict` so a suspension that cannot be audited is not reported as
    // having happened: this is exactly the action a record must exist for.
    await this.auditLogService.recordStrict({
      actorUserId: actor.userId,
      action:
        input.accountStatus === 'suspended' ? 'ADMIN_MEMBER_SUSPENDED' : 'ADMIN_MEMBER_REACTIVATED',
      targetType: 'User',
      targetId: member._id.toString(),
      metadata: {
        previousStatus: member.accountStatus,
        newStatus: updated.accountStatus,
        ...(input.reason ? { reason: input.reason } : {}),
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { member: toAdminUserDto(updated) };
  }

  /**
   * Re-sends a member's email verification.
   *
   * Oversight, not override. This issues a fresh token to the address already on
   * the account; it cannot set `emailVerified`, change the address, or shorten
   * the flow. The member still has to click the link, which is the whole point
   * of verifying an address.
   *
   * The result reports honestly whether a message actually left: with no mail
   * provider configured it returns `delivered: false` and says why, rather than
   * letting an administrator believe a member was contacted.
   */
  async resendMemberVerification(
    actor: AuthContext,
    memberId: string,
    meta: RequestMetaContext,
  ): Promise<{
    delivered: boolean;
    channel: string;
    reason: string | null;
    expiresAt: string | null;
  }> {
    const member = await this.resolveMember(actor, memberId);

    if (member.emailVerified) {
      throw new AppError(
        409,
        'EMAIL_ALREADY_VERIFIED',
        'This member has already verified their email address.',
      );
    }
    if (member.accountStatus === 'deleted') {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    }

    if (!this.verificationIssuer) {
      throw new AppError(
        503,
        'VERIFICATION_RESEND_UNAVAILABLE',
        'Verification email resending is not available in this environment.',
      );
    }

    const issued = await this.verificationIssuer.issueForUser(member._id);

    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_MEMBER_VERIFICATION_RESENT',
      targetType: 'User',
      targetId: member._id.toString(),
      metadata: { delivered: issued.delivered, channel: issued.channel },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return {
      delivered: issued.delivered,
      channel: issued.channel,
      reason: issued.reason,
      expiresAt: issued.expiresAt ? issued.expiresAt.toISOString() : null,
    };
  }
}
