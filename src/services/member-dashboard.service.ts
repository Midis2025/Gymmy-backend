import { type ClientSession, Types } from 'mongoose';
import { runInMongoTransaction } from '@/lib/db/transaction';
import { toUserPublicDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import type {
  ListEnrollmentsQuery,
  ListMemberActivityQuery,
  UpdateEnrollmentInput,
} from '@/lib/validation/member.validation';
import { AuditLogModel } from '@/models/audit-log.model';
import { NutritionGuideModel } from '@/models/nutrition-guide.model';
import { MAX_ACTIVE_ENROLLMENTS, ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { ProgramModel } from '@/models/program.model';
import { UserModel } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';
import { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import { toProgramEnrollmentDto } from '@/services/catalogue.service';
import {
  defaultNullMembershipProvider,
  EntitlementService,
  type MembershipStateProvider,
} from '@/services/entitlement.service';
import type {
  MemberActivityItemDto,
  MemberOverviewDto,
  PaginationMeta,
  ProgramEnrollmentDetailDto,
  ProgramEnrollmentDto,
} from '@/types/api';

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

const SAFE_MEMBER_ACTIVITY_ACTIONS = new Set([
  'AUTH_REGISTER_SUCCESS',
  'AUTH_EMAIL_VERIFIED',
  'USER_PROFILE_UPDATED',
  'USER_EMAIL_CHANGED',
  'MEMBER_PROGRAM_ENROLLED',
  'MEMBER_ENROLLMENT_UPDATED',
]);

function describeActivityAction(action: string, targetId: string | null): string {
  switch (action) {
    case 'AUTH_REGISTER_SUCCESS':
      return 'Member account created';
    case 'AUTH_EMAIL_VERIFIED':
      return 'Email address verified';
    case 'USER_PROFILE_UPDATED':
      return 'Profile preferences updated';
    case 'USER_EMAIL_CHANGED':
      return 'Email address updated';
    case 'MEMBER_PROGRAM_ENROLLED':
      return targetId ? 'Enrolled in workout programme' : 'Enrolled in programme';
    case 'MEMBER_ENROLLMENT_UPDATED':
      return 'Programme enrolment status updated';
    default:
      return action;
  }
}

export class MemberDashboardService {
  constructor(
    private readonly entitlementService = new EntitlementService(),
    private readonly membershipProvider: MembershipStateProvider = defaultNullMembershipProvider,
    private readonly auditService = new AuditLogService(),
  ) {}

  async getOverview(userId: string): Promise<MemberOverviewDto> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }

    const userObjectId = new Types.ObjectId(userId);
    const now = new Date();

    const [user, resolvedEntitlement, membershipSnapshot] = await Promise.all([
      UserModel.findById(userObjectId).lean(),
      this.entitlementService.resolveForUser(userObjectId, now),
      this.membershipProvider.getMembershipSnapshot(userObjectId, now),
    ]);

    if (!user || user.accountStatus === 'deleted') {
      throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Authentication session is no longer valid.');
    }

    if (user.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }

    if (user.role !== 'member') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Member dashboard overview is restricted to member accounts.',
      );
    }

    const [
      enrollmentCounts,
      activeEnrollmentDocs,
      nutritionFreeCount,
      nutritionProtectedCount,
      recentAuditDocs,
      workoutsSummary,
    ] = await Promise.all([
      ProgramEnrollmentModel.aggregate<{ _id: string; count: number }>([
        { $match: { userId: userObjectId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      ProgramEnrollmentModel.find({ userId: userObjectId, status: 'active' })
        .sort({ updatedAt: -1 })
        .limit(MAX_ACTIVE_ENROLLMENTS)
        .lean(),
      NutritionGuideModel.countDocuments({ status: 'published', accessTier: 'free' }),
      NutritionGuideModel.countDocuments({
        status: 'published',
        accessTier: { $in: ['trial_or_paid', 'paid_only'] },
      }),
      AuditLogModel.find({
        actorUserId: userObjectId,
        action: { $in: Array.from(SAFE_MEMBER_ACTIVITY_ACTIONS) },
      })
        .sort({ createdAt: -1 })
        .limit(10)
        .select('action targetId createdAt')
        .lean(),
      this.readRealWorkoutsSummaryIfAvailable(userObjectId),
    ]);

    const statusCountMap = new Map<string, number>();
    for (const row of enrollmentCounts) {
      statusCountMap.set(row._id, row.count);
    }

    const activeCount = statusCountMap.get('active') ?? 0;
    const pausedCount = statusCountMap.get('paused') ?? 0;
    const completedCount = statusCountMap.get('completed') ?? 0;
    const cancelledCount = statusCountMap.get('cancelled') ?? 0;

    return {
      profile: toUserPublicDto(user),
      verification: {
        emailVerified: user.emailVerified,
        accountStatus: user.accountStatus,
        verificationRequired: !user.emailVerified || user.accountStatus === 'pending_verification',
      },
      entitlement: resolvedEntitlement.snapshot,
      membershipSummary: {
        state: resolvedEntitlement.snapshot.state,
        subscriptionStatus: membershipSnapshot.subscriptionStatus,
        trialUsed: membershipSnapshot.trialUsed,
        trialEndsAt: membershipSnapshot.trialEndsAt
          ? membershipSnapshot.trialEndsAt.toISOString()
          : null,
        currentPeriodEnd: membershipSnapshot.currentPeriodEnd
          ? membershipSnapshot.currentPeriodEnd.toISOString()
          : null,
        billingAvailable: false,
        scheduledPhase: 'Phase 5.6',
      },
      programsSummary: {
        activeCount,
        maxActiveAllowed: MAX_ACTIVE_ENROLLMENTS,
        pausedCount,
        completedCount,
        cancelledCount,
        activeEnrollments: activeEnrollmentDocs.map((doc) => toProgramEnrollmentDto(doc)),
      },
      nutritionSummary: {
        publishedCount: nutritionFreeCount + nutritionProtectedCount,
        freeCount: nutritionFreeCount,
        protectedCount: nutritionProtectedCount,
        canAccessProtectedContent: resolvedEntitlement.snapshot.canAccessProtectedNutrition,
      },
      workoutsSummary,
      recentActivity: recentAuditDocs.map((entry) => ({
        id: entry._id.toString(),
        type:
          entry.action.startsWith('MEMBER_PROGRAM') || entry.action.startsWith('MEMBER_ENROLLMENT')
            ? 'enrollment'
            : 'account',
        title: describeActivityAction(entry.action, entry.targetId),
        action: entry.action,
        occurredAt: entry.createdAt.toISOString(),
        referenceId: entry.targetId,
      })),
    };
  }

  /**
   * Workout summary for the member dashboard.
   *
   * Phase 5.5 replaced a collection-existence probe with a direct read of the
   * registered `WorkoutLog` model. The counts are reported under separate keys
   * so the dashboard never presents a self-reported manual total as evidence
   * of programme progress.
   */
  private async readRealWorkoutsSummaryIfAvailable(
    userId: Types.ObjectId,
  ): Promise<MemberOverviewDto['workoutsSummary']> {
    const [totalWorkouts, recentDocs] = await Promise.all([
      WorkoutLogModel.countDocuments({ userId }),
      WorkoutLogModel.find({ userId })
        .sort({ performedAt: -1 })
        .limit(5)
        .select('title category durationMinutes performedAt')
        .lean(),
    ]);

    return {
      available: true,
      scheduledPhase: null,
      totalWorkouts,
      recentWorkouts: recentDocs.map((doc) => ({
        id: doc._id.toString(),
        title: doc.title,
        category: doc.category,
        durationMinutes: doc.durationMinutes,
        performedAt: doc.performedAt.toISOString(),
      })),
    };
  }

  async listActivity(
    userId: string,
    query: ListMemberActivityQuery,
  ): Promise<{ items: MemberActivityItemDto[]; pagination: PaginationMeta }> {
    const resolved = await this.entitlementService.resolveForUser(userId);
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (resolved.role !== 'member') {
      throw new AppError(403, 'FORBIDDEN', 'Member activity is restricted to member accounts.');
    }

    const actions = Array.from(SAFE_MEMBER_ACTIVITY_ACTIONS).filter((action) => {
      if (query.type === 'enrollment') {
        return action.startsWith('MEMBER_PROGRAM') || action.startsWith('MEMBER_ENROLLMENT');
      }
      if (query.type === 'account') {
        return !action.startsWith('MEMBER_PROGRAM') && !action.startsWith('MEMBER_ENROLLMENT');
      }
      return true;
    });

    const filter = {
      actorUserId: new Types.ObjectId(userId),
      action: { $in: actions },
    };
    const skip = (query.page - 1) * query.limit;

    const [docs, totalItems] = await Promise.all([
      AuditLogModel.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(query.limit)
        .select('action targetId createdAt')
        .lean(),
      AuditLogModel.countDocuments(filter),
    ]);

    return {
      items: docs.map((entry) => ({
        id: entry._id.toString(),
        type:
          entry.action.startsWith('MEMBER_PROGRAM') || entry.action.startsWith('MEMBER_ENROLLMENT')
            ? 'enrollment'
            : 'account',
        title: describeActivityAction(entry.action, entry.targetId),
        action: entry.action,
        occurredAt: entry.createdAt.toISOString(),
        referenceId: entry.targetId,
      })),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.limit),
      },
    };
  }

  async listEnrollments(
    userId: string,
    query: ListEnrollmentsQuery,
  ): Promise<{
    enrollments: ProgramEnrollmentDto[];
    activeCount: number;
    maxActiveAllowed: number;
    pagination: PaginationMeta;
  }> {
    const resolved = await this.entitlementService.resolveForUser(userId);
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (resolved.role !== 'member') {
      throw new AppError(403, 'FORBIDDEN', 'Enrolments are restricted to member accounts.');
    }

    const userObjectId = new Types.ObjectId(userId);
    const filter: Record<string, unknown> = { userId: userObjectId };
    if (query.status !== 'all') {
      filter.status = query.status;
    }

    const skip = (query.page - 1) * query.limit;

    const [docs, totalItems, activeCount] = await Promise.all([
      ProgramEnrollmentModel.find(filter)
        .sort({ updatedAt: -1, _id: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean(),
      ProgramEnrollmentModel.countDocuments(filter),
      ProgramEnrollmentModel.countDocuments({ userId: userObjectId, status: 'active' }),
    ]);

    return {
      enrollments: docs.map((doc) => toProgramEnrollmentDto(doc)),
      activeCount,
      maxActiveAllowed: MAX_ACTIVE_ENROLLMENTS,
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.limit),
      },
    };
  }

  async getEnrollmentById(
    userId: string,
    enrollmentId: string,
  ): Promise<ProgramEnrollmentDetailDto> {
    if (!Types.ObjectId.isValid(enrollmentId)) {
      throw new AppError(400, 'INVALID_ENROLLMENT_ID', 'Enrollment identifier is invalid.');
    }

    const resolved = await this.entitlementService.resolveForUser(userId);
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (resolved.role !== 'member') {
      throw new AppError(403, 'FORBIDDEN', 'Enrolments are restricted to member accounts.');
    }

    const enrollment = await ProgramEnrollmentModel.findOne({
      _id: new Types.ObjectId(enrollmentId),
      userId: new Types.ObjectId(userId),
    }).lean();

    if (!enrollment) {
      throw new AppError(404, 'ENROLLMENT_NOT_FOUND', 'Programme enrolment not found.');
    }

    const program = await ProgramModel.findById(enrollment.programId)
      .select('summary durationWeeks sessionsPerWeek sessionLengthMinutes status accessTier')
      .lean();

    const programArchived = !program || program.status !== 'published';
    const isDraftProgram = program?.status === 'draft';
    const effectiveTier = program?.accessTier ?? enrollment.accessTierSnapshot;
    const decision = await this.entitlementService.checkProgramEnrollment(userId, effectiveTier);

    return {
      enrollment: toProgramEnrollmentDto(enrollment),
      programArchived,
      programPreview: {
        summary: program && !isDraftProgram ? program.summary : null,
        durationWeeks: program && !isDraftProgram ? program.durationWeeks : null,
        sessionsPerWeek: program && !isDraftProgram ? program.sessionsPerWeek : null,
        sessionLengthMinutes: program && !isDraftProgram ? program.sessionLengthMinutes : null,
        contentLocked: !decision.allowed,
        lockReason: decision.allowed ? null : decision.message,
      },
    };
  }

  private async claimActiveSlot(
    userObjectId: Types.ObjectId,
    session: ClientSession | undefined,
  ): Promise<void> {
    const claimedUser = await UserModel.findOneAndUpdate(
      {
        _id: userObjectId,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
        $or: [
          { activeEnrollmentCount: { $lt: MAX_ACTIVE_ENROLLMENTS } },
          { activeEnrollmentCount: { $exists: false } },
        ],
      },
      { $inc: { activeEnrollmentCount: 1 } },
      {
        returnDocument: 'after',
        ...(session ? { session } : {}),
      },
    ).lean();

    if (claimedUser) {
      return;
    }

    const currentUser = await UserModel.findById(
      userObjectId,
      'role accountStatus emailVerified activeEnrollmentCount',
      session ? { session } : undefined,
    ).lean();

    if (!currentUser || currentUser.accountStatus === 'deleted') {
      throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Authentication session is no longer valid.');
    }
    if (currentUser.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (currentUser.role !== 'member') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only member accounts can enrol in training programmes.',
      );
    }
    if (!currentUser.emailVerified || currentUser.accountStatus !== 'active') {
      throw new AppError(
        403,
        'EMAIL_VERIFICATION_REQUIRED',
        'Verify your email address before enrolling in any training programme.',
      );
    }

    const authoritativeActive = await ProgramEnrollmentModel.countDocuments(
      { userId: userObjectId, status: 'active' },
      session ? { session } : undefined,
    );

    if (authoritativeActive >= MAX_ACTIVE_ENROLLMENTS) {
      throw new AppError(
        409,
        'ENROLLMENT_LIMIT_REACHED',
        `You can have at most ${String(MAX_ACTIVE_ENROLLMENTS)} active programme enrolments at once.`,
      );
    }

    const reconciled = await UserModel.findOneAndUpdate(
      {
        _id: userObjectId,
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
        activeEnrollmentCount: currentUser.activeEnrollmentCount,
      },
      { $set: { activeEnrollmentCount: authoritativeActive + 1 } },
      {
        returnDocument: 'after',
        ...(session ? { session } : {}),
      },
    ).lean();

    if (!reconciled) {
      throw new AppError(
        409,
        'ENROLLMENT_LIMIT_REACHED',
        `You can have at most ${String(MAX_ACTIVE_ENROLLMENTS)} active programme enrolments at once.`,
      );
    }
  }

  async createEnrollment(
    userId: string,
    programId: string,
    ctx: RequestMetaContext,
  ): Promise<{ enrollment: ProgramEnrollmentDto }> {
    if (!Types.ObjectId.isValid(programId)) {
      throw new AppError(400, 'INVALID_PROGRAM_ID', 'Programme identifier is invalid.');
    }

    const program = await ProgramModel.findOne({
      _id: new Types.ObjectId(programId),
      status: 'published',
    }).lean();

    if (!program) {
      throw new AppError(404, 'PROGRAM_NOT_FOUND', 'Published workout programme not found.');
    }

    const decision = await this.entitlementService.checkProgramEnrollment(
      userId,
      program.accessTier,
    );
    if (!decision.allowed) {
      throw new AppError(decision.statusCode, decision.code, decision.message);
    }

    const userObjectId = new Types.ObjectId(userId);
    const now = new Date();

    const createdDoc = await runInMongoTransaction(async (session) => {
      const existingActive = await ProgramEnrollmentModel.findOne(
        {
          userId: userObjectId,
          programId: program._id,
          status: 'active',
        },
        null,
        session ? { session } : undefined,
      ).lean();

      if (existingActive) {
        throw new AppError(
          409,
          'ALREADY_ENROLLED',
          'You already have an active enrolment in this programme.',
        );
      }

      await this.claimActiveSlot(userObjectId, session);

      try {
        const created = await ProgramEnrollmentModel.create(
          [
            {
              userId: userObjectId,
              programId: program._id,
              programSlugSnapshot: program.slug,
              programTitleSnapshot: program.title,
              programLevelSnapshot: program.level,
              programCategorySnapshot: program.category,
              programEnvironmentSnapshot: program.environment,
              accessTierSnapshot: program.accessTier,
              totalSessionsSnapshot: program.sessions.length,
              status: 'active',
              currentWeek: 1,
              completedSessionKeys: [],
              completedCount: 0,
              lastSessionCompletedAt: null,
              startedAt: now,
              pausedAt: null,
              completedAt: null,
              cancelledAt: null,
            },
          ],
          session ? { session } : undefined,
        );
        const enrollment = created[0];
        if (!enrollment) {
          throw new AppError(500, 'ENROLLMENT_CREATION_FAILED', 'Unable to create enrolment.');
        }

        if (session) {
          const postCount = await ProgramEnrollmentModel.countDocuments(
            { userId: userObjectId, status: 'active' },
            { session },
          );
          if (postCount > MAX_ACTIVE_ENROLLMENTS) {
            throw new AppError(
              409,
              'ENROLLMENT_LIMIT_REACHED',
              `You can have at most ${String(MAX_ACTIVE_ENROLLMENTS)} active programme enrolments at once.`,
            );
          }
        }

        return enrollment.toObject();
      } catch (err) {
        if (!session) {
          await UserModel.updateOne(
            { _id: userObjectId, activeEnrollmentCount: { $gt: 0 } },
            { $inc: { activeEnrollmentCount: -1 } },
          );
        }
        if (isDuplicateKeyError(err)) {
          throw new AppError(
            409,
            'ALREADY_ENROLLED',
            'You already have an active enrolment in this programme.',
          );
        }
        throw err;
      }
    });

    await this.auditService.record({
      actorUserId: userObjectId,
      action: 'MEMBER_PROGRAM_ENROLLED',
      targetType: 'ProgramEnrollment',
      targetId: createdDoc._id.toString(),
      metadata: {
        programId: program._id.toString(),
        programSlug: program.slug,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return { enrollment: toProgramEnrollmentDto(createdDoc) };
  }

  async updateEnrollmentStatus(
    userId: string,
    enrollmentId: string,
    input: UpdateEnrollmentInput,
    ctx: RequestMetaContext,
  ): Promise<{ enrollment: ProgramEnrollmentDto }> {
    if (!Types.ObjectId.isValid(enrollmentId)) {
      throw new AppError(400, 'INVALID_ENROLLMENT_ID', 'Enrollment identifier is invalid.');
    }

    const resolved = await this.entitlementService.resolveForUser(userId);
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (resolved.role !== 'member') {
      throw new AppError(403, 'FORBIDDEN', 'Enrolments are restricted to member accounts.');
    }

    const userObjectId = new Types.ObjectId(userId);
    const enrollmentObjectId = new Types.ObjectId(enrollmentId);
    const existing = await ProgramEnrollmentModel.findOne({
      _id: enrollmentObjectId,
      userId: userObjectId,
    }).lean();

    if (!existing) {
      throw new AppError(404, 'ENROLLMENT_NOT_FOUND', 'Programme enrolment not found.');
    }

    if (existing.status === input.status) {
      return { enrollment: toProgramEnrollmentDto(existing) };
    }

    if (
      existing.status === 'completed' ||
      existing.status === 'archived' ||
      existing.status === 'cancelled'
    ) {
      throw new AppError(
        409,
        'INVALID_ENROLLMENT_TRANSITION',
        `Enrolment in status "${existing.status}" cannot be transitioned.`,
      );
    }

    const now = new Date();

    if (input.status === 'active') {
      const program = await ProgramModel.findOne({
        _id: existing.programId,
        status: 'published',
      }).lean();
      if (!program) {
        throw new AppError(
          409,
          'PROGRAM_UNAVAILABLE',
          'Programme is no longer published and cannot be resumed.',
        );
      }

      const decision = await this.entitlementService.checkProgramEnrollment(
        userId,
        program.accessTier,
      );
      if (!decision.allowed) {
        throw new AppError(decision.statusCode, decision.code, decision.message);
      }

      const updatedDoc = await runInMongoTransaction(async (session) => {
        await this.claimActiveSlot(userObjectId, session);

        try {
          const updated = await ProgramEnrollmentModel.findOneAndUpdate(
            {
              _id: enrollmentObjectId,
              userId: userObjectId,
              status: 'paused',
            },
            {
              $set: {
                status: 'active',
                pausedAt: null,
              },
            },
            {
              returnDocument: 'after',
              ...(session ? { session } : {}),
            },
          ).lean();

          if (!updated) {
            if (!session) {
              await UserModel.updateOne(
                { _id: userObjectId, activeEnrollmentCount: { $gt: 0 } },
                { $inc: { activeEnrollmentCount: -1 } },
              );
            }
            throw new AppError(
              409,
              'INVALID_ENROLLMENT_TRANSITION',
              'Enrolment status changed concurrently.',
            );
          }

          if (session) {
            const postCount = await ProgramEnrollmentModel.countDocuments(
              { userId: userObjectId, status: 'active' },
              { session },
            );
            if (postCount > MAX_ACTIVE_ENROLLMENTS) {
              throw new AppError(
                409,
                'ENROLLMENT_LIMIT_REACHED',
                `You can have at most ${String(MAX_ACTIVE_ENROLLMENTS)} active programme enrolments at once.`,
              );
            }
          }

          return updated;
        } catch (err) {
          if (
            !session &&
            !(err instanceof AppError && err.code === 'INVALID_ENROLLMENT_TRANSITION')
          ) {
            await UserModel.updateOne(
              { _id: userObjectId, activeEnrollmentCount: { $gt: 0 } },
              { $inc: { activeEnrollmentCount: -1 } },
            );
          }
          if (isDuplicateKeyError(err)) {
            throw new AppError(
              409,
              'ALREADY_ENROLLED',
              'You already have another active enrolment in this programme.',
            );
          }
          throw err;
        }
      });

      await this.auditService.record({
        actorUserId: userObjectId,
        action: 'MEMBER_ENROLLMENT_UPDATED',
        targetType: 'ProgramEnrollment',
        targetId: updatedDoc._id.toString(),
        metadata: { previousStatus: existing.status, nextStatus: 'active' },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });

      return { enrollment: toProgramEnrollmentDto(updatedDoc) };
    }

    // Active/paused -> paused/cancelled
    const nextStatus = input.status;
    const updatedDoc = await runInMongoTransaction(async (session) => {
      const updated = await ProgramEnrollmentModel.findOneAndUpdate(
        {
          _id: enrollmentObjectId,
          userId: userObjectId,
          status: existing.status,
        },
        {
          $set: {
            status: nextStatus,
            ...(nextStatus === 'paused' ? { pausedAt: now } : {}),
            ...(nextStatus === 'cancelled' ? { cancelledAt: now } : {}),
          },
        },
        {
          returnDocument: 'after',
          ...(session ? { session } : {}),
        },
      ).lean();

      if (!updated) {
        throw new AppError(
          409,
          'INVALID_ENROLLMENT_TRANSITION',
          'Enrolment status changed concurrently.',
        );
      }

      if (existing.status === 'active') {
        await UserModel.updateOne(
          { _id: userObjectId, activeEnrollmentCount: { $gt: 0 } },
          { $inc: { activeEnrollmentCount: -1 } },
          session ? { session } : undefined,
        );
      }

      return updated;
    });

    await this.auditService.record({
      actorUserId: userObjectId,
      action: 'MEMBER_ENROLLMENT_UPDATED',
      targetType: 'ProgramEnrollment',
      targetId: updatedDoc._id.toString(),
      metadata: { previousStatus: existing.status, nextStatus },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return { enrollment: toProgramEnrollmentDto(updatedDoc) };
  }
}
