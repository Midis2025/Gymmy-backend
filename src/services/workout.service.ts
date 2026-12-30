import { Types } from 'mongoose';
import type { Logger } from 'pino';
import { AppError } from '@/lib/utils/AppError';
import type {
  CompleteProgramSessionInput,
  CreateWorkoutInput,
  ListWorkoutsQuery,
  UpdateWorkoutInput,
  WorkoutProgressQuery,
} from '@/lib/validation/workout.validation';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import {
  deriveWorkoutTotals,
  WorkoutLogModel,
  type IWorkoutExercise,
  type IWorkoutLog,
} from '@/models/workout-log.model';
import { UserModel } from '@/models/user.model';
import { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import { EntitlementService } from '@/services/entitlement.service';
import type {
  MemberProgressDto,
  PaginationMeta,
  WorkoutExerciseProgressDto,
  WorkoutLogDto,
  WorkoutWeeklyPointDto,
} from '@/types/api';

const MS_PER_DAY = 86_400_000;
const MS_PER_WEEK = MS_PER_DAY * 7;

type LeanWorkout = Omit<IWorkoutLog, '_id'> & { _id: Types.ObjectId };

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

export function toWorkoutLogDto(doc: LeanWorkout): WorkoutLogDto {
  const isProgramSession = doc.source === 'program_session';
  return {
    id: doc._id.toString(),
    source: doc.source,
    title: doc.title,
    category: doc.category,
    performedAt: doc.performedAt.toISOString(),
    durationMinutes: doc.durationMinutes,
    perceivedEffort: doc.perceivedEffort,
    completed: doc.completed,
    notes: doc.notes,
    exercises: doc.exercises.map((exercise) => ({
      name: exercise.name,
      sets: exercise.sets.map((set) => ({
        reps: set.reps,
        weightKg: set.weightKg,
        distanceMeters: set.distanceMeters,
        durationSeconds: set.durationSeconds,
      })),
      notes: exercise.notes,
    })),
    totalSets: doc.totalSets,
    totalReps: doc.totalReps,
    totalVolumeKg: doc.totalVolumeKg,
    countsTowardProgramProgress: isProgramSession,
    program:
      isProgramSession && doc.enrollmentId && doc.programId && doc.sessionKey
        ? {
            enrollmentId: doc.enrollmentId.toString(),
            programId: doc.programId.toString(),
            programSlug: doc.programSlugSnapshot ?? '',
            programTitle: doc.programTitleSnapshot ?? '',
            sessionKey: doc.sessionKey,
          }
        : null,
    // Programme completions are evidence of a server-verified event, so they
    // are immutable from the member API. Only manual entries are editable.
    editable: !isProgramSession,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function buildPaginationMeta(page: number, limit: number, totalItems: number): PaginationMeta {
  return {
    page,
    limit,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / limit)),
  };
}

/** Monday 00:00:00 UTC of the week containing `date`. */
function startOfIsoWeekUtc(date: Date): Date {
  const utc = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0),
  );
  const dayIndex = (utc.getUTCDay() + 6) % 7; // Monday = 0
  utc.setUTCDate(utc.getUTCDate() - dayIndex);
  return utc;
}

function normalizeExercises(exercises: CreateWorkoutInput['exercises']): IWorkoutExercise[] {
  return exercises.map((exercise) => ({
    name: exercise.name,
    notes: exercise.notes ?? null,
    sets: exercise.sets.map((set) => ({
      reps: set.reps,
      weightKg: set.weightKg ?? null,
      distanceMeters: set.distanceMeters ?? null,
      durationSeconds: set.durationSeconds ?? null,
    })),
  }));
}

/**
 * Workout tracking and member progress.
 *
 * Every method derives ownership from the authenticated `userId` passed by the
 * route handler; no method accepts an owner from request input. Manual
 * statistics and programme-session statistics are produced from disjoint
 * queries and are never summed into a single figure.
 */
export class WorkoutService {
  constructor(
    private readonly entitlementService: EntitlementService = new EntitlementService(),
    private readonly auditLogService: AuditLogService = new AuditLogService(),
    private readonly logger?: Logger,
  ) {}

  private assertValidObjectId(value: string, code: string, message: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new AppError(400, code, message);
    }
    return new Types.ObjectId(value);
  }

  private async resolveOwner(userId: string): Promise<Types.ObjectId> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }
    // Rejects suspended, deleted and non-member accounts centrally.
    await this.entitlementService.assertCanAccessManualWorkouts(userId);
    return new Types.ObjectId(userId);
  }

  async listWorkouts(
    userId: string,
    query: ListWorkoutsQuery,
  ): Promise<{ workouts: WorkoutLogDto[]; pagination: PaginationMeta }> {
    const ownerId = await this.resolveOwner(userId);

    const filter: Record<string, unknown> = { userId: ownerId };
    if (query.source !== 'all') {
      filter.source = query.source;
    }
    if (query.category !== 'all') {
      filter.category = query.category;
    }
    if (query.from || query.to) {
      const range: Record<string, Date> = {};
      if (query.from) range.$gte = query.from;
      if (query.to) range.$lte = query.to;
      filter.performedAt = range;
    }

    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      WorkoutLogModel.find(filter)
        .sort({ performedAt: query.sortOrder === 'asc' ? 1 : -1, _id: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanWorkout[]>(),
      WorkoutLogModel.countDocuments(filter),
    ]);

    return {
      workouts: docs.map((doc) => toWorkoutLogDto(doc)),
      pagination: buildPaginationMeta(query.page, query.limit, totalItems),
    };
  }

  async getWorkoutById(userId: string, workoutId: string): Promise<WorkoutLogDto> {
    const ownerId = await this.resolveOwner(userId);
    const id = this.assertValidObjectId(
      workoutId,
      'INVALID_WORKOUT_ID',
      'Workout identifier is invalid.',
    );

    // Ownership is part of the query, so a foreign id is indistinguishable
    // from a missing one: the response cannot be used to probe for existence.
    const doc = await WorkoutLogModel.findOne({ _id: id, userId: ownerId }).lean<LeanWorkout>();
    if (!doc) {
      throw new AppError(404, 'WORKOUT_NOT_FOUND', 'Workout log not found.');
    }
    return toWorkoutLogDto(doc);
  }

  async createWorkout(
    userId: string,
    input: CreateWorkoutInput,
    meta: RequestMetaContext,
  ): Promise<WorkoutLogDto> {
    const ownerId = await this.resolveOwner(userId);

    const created = await WorkoutLogModel.create({
      userId: ownerId,
      source: 'manual',
      title: input.title,
      category: input.category,
      performedAt: input.performedAt,
      durationMinutes: input.durationMinutes,
      perceivedEffort: input.perceivedEffort ?? null,
      completed: input.completed,
      notes: input.notes ?? null,
      exercises: normalizeExercises(input.exercises),
      enrollmentId: null,
      programId: null,
      programSlugSnapshot: null,
      programTitleSnapshot: null,
      sessionKey: null,
    });

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_WORKOUT_CREATED',
      targetType: 'workout_log',
      targetId: created._id.toString(),
      metadata: { source: 'manual', category: created.category },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return toWorkoutLogDto(created.toObject() as LeanWorkout);
  }

  /**
   * Partial update of a manual workout.
   *
   * This writes through `findOneAndUpdate` with an explicit `$set` rather than
   * loading and calling `save()`. Mongoose re-asserts `immutable` paths during a
   * document save, and with `strict: 'throw'` that turns every legitimate edit
   * into a validation error on `source`. Building the update document keeps the
   * schema's immutability guarantees intact — `userId`, `source`, `enrollmentId`,
   * `programId` and `sessionKey` are simply never in the patch — while letting
   * mutable fields change. Totals are recomputed here because an update
   * pipeline does not run the document-level `pre('validate')` hook.
   */
  async updateWorkout(
    userId: string,
    workoutId: string,
    input: UpdateWorkoutInput,
    meta: RequestMetaContext,
  ): Promise<WorkoutLogDto> {
    const ownerId = await this.resolveOwner(userId);
    const id = this.assertValidObjectId(
      workoutId,
      'INVALID_WORKOUT_ID',
      'Workout identifier is invalid.',
    );

    const existing = await WorkoutLogModel.findOne({ _id: id, userId: ownerId })
      .select('source')
      .lean<{ _id: Types.ObjectId; source: string }>();
    if (!existing) {
      throw new AppError(404, 'WORKOUT_NOT_FOUND', 'Workout log not found.');
    }
    if (existing.source === 'program_session') {
      throw new AppError(
        409,
        'PROGRAM_SESSION_IMMUTABLE',
        'Programme session completions cannot be edited.',
      );
    }

    const patch: Record<string, unknown> = {};
    if (input.title !== undefined) patch.title = input.title;
    if (input.category !== undefined) patch.category = input.category;
    if (input.performedAt !== undefined) patch.performedAt = input.performedAt;
    if (input.durationMinutes !== undefined) patch.durationMinutes = input.durationMinutes;
    if (input.perceivedEffort !== undefined) patch.perceivedEffort = input.perceivedEffort ?? null;
    if (input.completed !== undefined) patch.completed = input.completed;
    if (input.notes !== undefined) patch.notes = input.notes ?? null;
    if (input.exercises !== undefined) {
      const exercises = normalizeExercises(input.exercises);
      const totals = deriveWorkoutTotals(exercises);
      patch.exercises = exercises;
      patch.totalSets = totals.totalSets;
      patch.totalReps = totals.totalReps;
      patch.totalVolumeKg = totals.totalVolumeKg;
    }

    const updated = await WorkoutLogModel.findOneAndUpdate(
      { _id: id, userId: ownerId, source: 'manual' },
      { $set: patch },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanWorkout>();

    if (!updated) {
      throw new AppError(404, 'WORKOUT_NOT_FOUND', 'Workout log not found.');
    }

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_WORKOUT_UPDATED',
      targetType: 'workout_log',
      targetId: updated._id.toString(),
      metadata: { fields: Object.keys(input) },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return toWorkoutLogDto(updated);
  }

  async deleteWorkout(
    userId: string,
    workoutId: string,
    meta: RequestMetaContext,
  ): Promise<{ deleted: true; id: string }> {
    const ownerId = await this.resolveOwner(userId);
    const id = this.assertValidObjectId(
      workoutId,
      'INVALID_WORKOUT_ID',
      'Workout identifier is invalid.',
    );

    const existing = await WorkoutLogModel.findOne({ _id: id, userId: ownerId })
      .select('source')
      .lean<{ _id: Types.ObjectId; source: string }>();
    if (!existing) {
      throw new AppError(404, 'WORKOUT_NOT_FOUND', 'Workout log not found.');
    }
    if (existing.source === 'program_session') {
      throw new AppError(
        409,
        'PROGRAM_SESSION_IMMUTABLE',
        'Programme session completions cannot be deleted.',
      );
    }

    await WorkoutLogModel.deleteOne({ _id: id, userId: ownerId, source: 'manual' });

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_WORKOUT_DELETED',
      targetType: 'workout_log',
      targetId: id.toString(),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { deleted: true, id: id.toString() };
  }

  /**
   * Marks one programme session complete.
   *
   * The enrolment update is conditional on the session key being absent, so
   * concurrent requests for the same key cannot double-count progress: the
   * second `updateOne` matches zero documents. The workout record carries a
   * unique `(enrollmentId, sessionKey)` index as the database-level backstop.
   */
  async completeProgramSession(
    userId: string,
    input: CompleteProgramSessionInput,
    meta: RequestMetaContext,
  ): Promise<{ workout: WorkoutLogDto; completedCount: number; totalSessions: number }> {
    const ownerId = await this.resolveOwner(userId);
    const enrollmentId = new Types.ObjectId(input.enrollmentId);

    const enrollment = await ProgramEnrollmentModel.findOne({
      _id: enrollmentId,
      userId: ownerId,
    }).lean();
    if (!enrollment) {
      throw new AppError(404, 'ENROLLMENT_NOT_FOUND', 'Programme enrolment not found.');
    }
    if (enrollment.status !== 'active') {
      throw new AppError(
        409,
        'ENROLLMENT_NOT_ACTIVE',
        'Only an active programme enrolment can record session completions.',
      );
    }
    if (enrollment.completedSessionKeys.includes(input.sessionKey)) {
      throw new AppError(
        409,
        'SESSION_ALREADY_COMPLETED',
        'This programme session is already recorded as complete.',
      );
    }

    const claimed = await ProgramEnrollmentModel.updateOne(
      {
        _id: enrollmentId,
        userId: ownerId,
        status: 'active',
        completedSessionKeys: { $ne: input.sessionKey },
      },
      {
        $addToSet: { completedSessionKeys: input.sessionKey },
        $inc: { completedCount: 1 },
        $set: { lastSessionCompletedAt: new Date() },
      },
    );

    if (claimed.modifiedCount !== 1) {
      throw new AppError(
        409,
        'SESSION_ALREADY_COMPLETED',
        'This programme session is already recorded as complete.',
      );
    }

    let created;
    try {
      created = await WorkoutLogModel.create({
        userId: ownerId,
        source: 'program_session',
        title: `${enrollment.programTitleSnapshot} — ${input.sessionKey}`.slice(0, 140),
        category: 'Strength',
        performedAt: new Date(),
        durationMinutes: input.durationMinutes,
        perceivedEffort: input.perceivedEffort ?? null,
        completed: true,
        notes: input.notes ?? null,
        exercises: [],
        enrollmentId,
        programId: enrollment.programId,
        programSlugSnapshot: enrollment.programSlugSnapshot,
        programTitleSnapshot: enrollment.programTitleSnapshot,
        sessionKey: input.sessionKey,
      });
    } catch (err) {
      // Roll the claim back so a failed write cannot leave the enrolment
      // reporting progress that has no corresponding record.
      await ProgramEnrollmentModel.updateOne(
        { _id: enrollmentId, userId: ownerId, completedSessionKeys: input.sessionKey },
        {
          $pull: { completedSessionKeys: input.sessionKey },
          $inc: { completedCount: -1 },
        },
      );
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'SESSION_ALREADY_COMPLETED',
          'This programme session is already recorded as complete.',
        );
      }
      this.logger?.error(
        { errorName: err instanceof Error ? err.name : 'WorkoutWriteError' },
        'Failed to persist programme session completion; enrolment claim rolled back',
      );
      throw err;
    }

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_PROGRAM_SESSION_COMPLETED',
      targetType: 'program_enrollment',
      targetId: enrollmentId.toString(),
      metadata: { sessionKey: input.sessionKey },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return {
      workout: toWorkoutLogDto(created.toObject() as LeanWorkout),
      completedCount: enrollment.completedCount + 1,
      totalSessions: enrollment.totalSessionsSnapshot,
    };
  }

  /**
   * Member progress statistics.
   *
   * Manual and programme figures are computed from separate `$match` stages
   * and returned under separate keys. Programme completion percentages come
   * from `program_enrollments`, which is the authoritative record, not from
   * counting workout rows.
   */
  async getProgress(userId: string, query: WorkoutProgressQuery): Promise<MemberProgressDto> {
    const ownerId = await this.resolveOwner(userId);
    const now = new Date();
    const weekStart = startOfIsoWeekUtc(now);
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const windowStart = new Date(weekStart.getTime() - (query.weeks - 1) * MS_PER_WEEK);

    const [sourceTotals, recentCounts, weeklyRows, exerciseRows, enrollments, user] =
      await Promise.all([
        WorkoutLogModel.aggregate<{
          _id: string;
          count: number;
          durationMinutes: number;
          volumeKg: number;
        }>([
          { $match: { userId: ownerId } },
          {
            $group: {
              _id: '$source',
              count: { $sum: 1 },
              durationMinutes: { $sum: '$durationMinutes' },
              volumeKg: { $sum: '$totalVolumeKg' },
            },
          },
        ]),
        WorkoutLogModel.aggregate<{ _id: { source: string; period: string }; count: number }>([
          { $match: { userId: ownerId, performedAt: { $gte: monthStart } } },
          {
            $facet: {
              week: [
                { $match: { performedAt: { $gte: weekStart } } },
                { $group: { _id: '$source', count: { $sum: 1 } } },
                { $project: { _id: { source: '$_id', period: 'week' }, count: 1 } },
              ],
              month: [
                { $group: { _id: '$source', count: { $sum: 1 } } },
                { $project: { _id: { source: '$_id', period: 'month' }, count: 1 } },
              ],
            },
          },
          { $project: { rows: { $concatArrays: ['$week', '$month'] } } },
          { $unwind: '$rows' },
          { $replaceRoot: { newRoot: '$rows' } },
        ]),
        WorkoutLogModel.aggregate<{
          _id: string;
          manualWorkouts: number;
          programSessions: number;
          durationMinutes: number;
          volumeKg: number;
        }>([
          { $match: { userId: ownerId, performedAt: { $gte: windowStart } } },
          {
            $group: {
              _id: {
                $dateToString: { format: '%Y-%m-%d', date: '$performedAt', timezone: 'UTC' },
              },
              manualWorkouts: {
                $sum: { $cond: [{ $eq: ['$source', 'manual'] }, 1, 0] },
              },
              programSessions: {
                $sum: { $cond: [{ $eq: ['$source', 'program_session'] }, 1, 0] },
              },
              durationMinutes: { $sum: '$durationMinutes' },
              volumeKg: { $sum: '$totalVolumeKg' },
            },
          },
        ]),
        WorkoutLogModel.aggregate<{
          _id: string;
          sessions: number;
          totalSets: number;
          totalReps: number;
          totalVolumeKg: number;
          bestSetWeightKg: number | null;
          lastPerformedAt: Date;
        }>([
          { $match: { userId: ownerId, 'exercises.0': { $exists: true } } },
          { $unwind: '$exercises' },
          {
            $group: {
              _id: '$exercises.name',
              sessions: { $sum: 1 },
              totalSets: { $sum: { $size: '$exercises.sets' } },
              totalReps: { $sum: { $sum: '$exercises.sets.reps' } },
              totalVolumeKg: {
                $sum: {
                  $sum: {
                    $map: {
                      input: '$exercises.sets',
                      as: 'set',
                      in: {
                        $multiply: [{ $ifNull: ['$$set.weightKg', 0] }, '$$set.reps'],
                      },
                    },
                  },
                },
              },
              bestSetWeightKg: { $max: { $max: '$exercises.sets.weightKg' } },
              lastPerformedAt: { $max: '$performedAt' },
            },
          },
          { $sort: { totalVolumeKg: -1, _id: 1 } },
          { $limit: 10 },
        ]),
        ProgramEnrollmentModel.find({ userId: ownerId })
          .sort({ updatedAt: -1 })
          .limit(20)
          .select(
            'programId programTitleSnapshot status completedCount totalSessionsSnapshot lastSessionCompletedAt',
          )
          .lean(),
        UserModel.findById(ownerId).select('weeklyGoalSessions').lean(),
      ]);

    const totalsBySource = new Map(sourceTotals.map((row) => [row._id, row]));
    const manualTotals = totalsBySource.get('manual');
    const programTotals = totalsBySource.get('program_session');

    let manualThisWeek = 0;
    let manualThisMonth = 0;
    let programThisWeek = 0;
    let programThisMonth = 0;
    for (const row of recentCounts) {
      const isManual = row._id.source === 'manual';
      if (row._id.period === 'week') {
        if (isManual) manualThisWeek = row.count;
        else programThisWeek = row.count;
      } else {
        if (isManual) manualThisMonth = row.count;
        else programThisMonth = row.count;
      }
    }

    // Collapse day buckets into ISO weeks so an empty week is still present
    // in the series. A chart must be able to show a gap as a gap.
    const weekBuckets = new Map<string, WorkoutWeeklyPointDto>();
    for (let i = 0; i < query.weeks; i++) {
      const start = new Date(windowStart.getTime() + i * MS_PER_WEEK);
      weekBuckets.set(start.toISOString(), {
        weekStart: start.toISOString(),
        manualWorkouts: 0,
        programSessions: 0,
        totalWorkouts: 0,
        durationMinutes: 0,
        volumeKg: 0,
      });
    }
    for (const row of weeklyRows) {
      const bucketKey = startOfIsoWeekUtc(new Date(`${row._id}T00:00:00.000Z`)).toISOString();
      const bucket = weekBuckets.get(bucketKey);
      if (!bucket) continue;
      bucket.manualWorkouts += row.manualWorkouts;
      bucket.programSessions += row.programSessions;
      bucket.totalWorkouts += row.manualWorkouts + row.programSessions;
      bucket.durationMinutes += row.durationMinutes;
      bucket.volumeKg = Math.round((bucket.volumeKg + row.volumeKg) * 100) / 100;
    }
    const weeklyTrend = Array.from(weekBuckets.values());

    const weeklyGoalSessions = user?.weeklyGoalSessions ?? 3;
    let activeWeeksInWindow = 0;
    let currentStreakWeeks = 0;
    let longestStreakWeeks = 0;
    let runningStreak = 0;
    let goalMetWeeks = 0;
    for (const point of weeklyTrend) {
      if (point.totalWorkouts > 0) {
        activeWeeksInWindow += 1;
        runningStreak += 1;
        longestStreakWeeks = Math.max(longestStreakWeeks, runningStreak);
      } else {
        runningStreak = 0;
      }
      if (point.totalWorkouts >= weeklyGoalSessions) {
        goalMetWeeks += 1;
      }
    }
    // The streak is measured backwards from the most recent week.
    for (let i = weeklyTrend.length - 1; i >= 0; i--) {
      const point = weeklyTrend[i];
      if (point && point.totalWorkouts > 0) currentStreakWeeks += 1;
      else break;
    }

    const manualCount = manualTotals?.count ?? 0;
    const manualDuration = manualTotals?.durationMinutes ?? 0;

    return {
      generatedAt: now.toISOString(),
      windowWeeks: query.weeks,
      manual: {
        totalWorkouts: manualCount,
        workoutsThisWeek: manualThisWeek,
        workoutsThisMonth: manualThisMonth,
        totalDurationMinutes: manualDuration,
        averageDurationMinutes:
          manualCount > 0 ? Math.round((manualDuration / manualCount) * 10) / 10 : 0,
        totalVolumeKg: Math.round((manualTotals?.volumeKg ?? 0) * 100) / 100,
      },
      programSessions: {
        totalCompleted: programTotals?.count ?? 0,
        completedThisWeek: programThisWeek,
        completedThisMonth: programThisMonth,
        totalDurationMinutes: programTotals?.durationMinutes ?? 0,
      },
      consistency: {
        weeklyGoalSessions,
        activeWeeksInWindow,
        currentStreakWeeks,
        longestStreakWeeks,
        goalAdherencePercent:
          query.weeks > 0 ? Math.round((goalMetWeeks / query.weeks) * 1000) / 10 : 0,
      },
      programCompletion: enrollments.map((enrollment) => ({
        enrollmentId: enrollment._id.toString(),
        programId: enrollment.programId.toString(),
        programTitle: enrollment.programTitleSnapshot,
        status: enrollment.status,
        completedCount: enrollment.completedCount,
        totalSessions: enrollment.totalSessionsSnapshot,
        completionPercent:
          enrollment.totalSessionsSnapshot > 0
            ? Math.round((enrollment.completedCount / enrollment.totalSessionsSnapshot) * 1000) / 10
            : 0,
        lastSessionCompletedAt: enrollment.lastSessionCompletedAt
          ? enrollment.lastSessionCompletedAt.toISOString()
          : null,
      })),
      exerciseProgress: exerciseRows.map((row): WorkoutExerciseProgressDto => ({
        name: row._id,
        sessions: row.sessions,
        totalSets: row.totalSets,
        totalReps: row.totalReps,
        totalVolumeKg: Math.round(row.totalVolumeKg * 100) / 100,
        bestSetWeightKg: row.bestSetWeightKg,
        lastPerformedAt: row.lastPerformedAt.toISOString(),
      })),
      weeklyTrend,
    };
  }
}

export { deriveWorkoutTotals };
