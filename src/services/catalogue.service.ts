import { Types } from 'mongoose';
import { AppError } from '@/lib/utils/AppError';
import { escapeRegex } from '@/lib/utils/regex';
import type { ListNutritionQuery, ListProgramsQuery } from '@/lib/validation/catalogue.validation';
import { NutritionGuideModel, type INutritionGuide } from '@/models/nutrition-guide.model';
import { ProgramEnrollmentModel, type IProgramEnrollment } from '@/models/program-enrollment.model';
import { ProgramModel, type ContentAccessTier, type IProgram } from '@/models/program.model';
import { EntitlementService } from '@/services/entitlement.service';
import type {
  AuthContext,
  MemberNutritionSummaryDto,
  NutritionGuideDetailDto,
  NutritionGuideSummaryDto,
  PaginationMeta,
  ProgramDetailDto,
  ProgramEnrollmentDto,
  ProgramSessionDto,
  ProgramSummaryDto,
} from '@/types/api';

type LeanProgram = Omit<IProgram, never>;
type LeanGuide = Omit<INutritionGuide, never>;
type LeanEnrollment = Omit<IProgramEnrollment, never>;

export function toProgramEnrollmentDto(doc: LeanEnrollment): ProgramEnrollmentDto {
  const total = Math.max(0, doc.totalSessionsSnapshot);
  const completed = Math.max(0, doc.completedCount);
  const completionPercent = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;

  return {
    id: doc._id.toString(),
    programId: doc.programId.toString(),
    programSlug: doc.programSlugSnapshot,
    programTitle: doc.programTitleSnapshot,
    programLevel: doc.programLevelSnapshot,
    programCategory: doc.programCategorySnapshot,
    programEnvironment: doc.programEnvironmentSnapshot,
    accessTier: doc.accessTierSnapshot,
    status: doc.status,
    currentWeek: doc.currentWeek,
    totalSessions: total,
    completedCount: completed,
    completionPercent,
    lastSessionCompletedAt: doc.lastSessionCompletedAt
      ? doc.lastSessionCompletedAt.toISOString()
      : null,
    startedAt: doc.startedAt.toISOString(),
    pausedAt: doc.pausedAt ? doc.pausedAt.toISOString() : null,
    completedAt: doc.completedAt ? doc.completedAt.toISOString() : null,
    cancelledAt: doc.cancelledAt ? doc.cancelledAt.toISOString() : null,
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export function toProgramSummaryDto(doc: LeanProgram): ProgramSummaryDto {
  const previewSessionsCount = doc.sessions.filter((s) => s.isFreePreview).length;
  return {
    id: doc._id.toString(),
    slug: doc.slug,
    title: doc.title,
    summary: doc.summary,
    category: doc.category,
    tags: [...doc.tags],
    level: doc.level,
    environment: doc.environment,
    durationWeeks: doc.durationWeeks,
    sessionsPerWeek: doc.sessionsPerWeek,
    sessionLengthMinutes: doc.sessionLengthMinutes,
    equipment: [...doc.equipment],
    accessTier: doc.accessTier,
    totalSessions: doc.sessions.length,
    previewSessionsCount,
    publishedAt: doc.publishedAt ? doc.publishedAt.toISOString() : null,
  };
}

function toNutritionSummaryDto(doc: LeanGuide): NutritionGuideSummaryDto {
  return {
    id: doc._id.toString(),
    slug: doc.slug,
    title: doc.title,
    category: doc.category,
    readTimeMinutes: doc.readTimeMinutes,
    summary: doc.summary,
    accessTier: doc.accessTier,
    publishedAt: doc.publishedAt ? doc.publishedAt.toISOString() : null,
  };
}

function buildPaginationMeta(page: number, limit: number, totalItems: number): PaginationMeta {
  return {
    page,
    limit,
    totalItems,
    totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / limit),
  };
}

function resolveLockReason(
  auth: AuthContext | null,
  decisionCode: string | null,
  accessTier: ContentAccessTier,
): string | null {
  if (accessTier === 'free') {
    return null;
  }
  if (!auth) {
    return 'Sign in with a verified Gymmy membership to unlock full content.';
  }
  if (decisionCode === 'EMAIL_VERIFICATION_REQUIRED') {
    return 'Verify your email address to unlock protected content.';
  }
  if (decisionCode === 'FORBIDDEN') {
    return 'Protected member content requires an entitled member account.';
  }
  return 'An active trial or paid membership is required to unlock full content.';
}

export class CatalogueService {
  constructor(private readonly entitlementService = new EntitlementService()) {}

  async listPublishedPrograms(query: ListProgramsQuery): Promise<{
    programs: ProgramSummaryDto[];
    pagination: PaginationMeta;
  }> {
    const filter: Record<string, unknown> = { status: 'published' };
    if (query.level) filter.level = query.level;
    if (query.environment) filter.environment = query.environment;
    if (query.accessTier) filter.accessTier = query.accessTier;
    if (query.category) {
      filter.category = { $regex: new RegExp(`^${escapeRegex(query.category)}$`, 'i') };
    }
    if (query.q && query.q.length > 0) {
      const pattern = new RegExp(escapeRegex(query.q), 'i');
      filter.$or = [{ title: pattern }, { summary: pattern }, { category: pattern }];
    }

    const sortDir = query.sortOrder === 'desc' ? -1 : 1;
    const sortSpec: Record<string, 1 | -1> = { [query.sortBy]: sortDir, _id: 1 };
    const skip = (query.page - 1) * query.limit;

    const [docs, totalItems] = await Promise.all([
      ProgramModel.find(filter)
        .select(
          'slug title summary category tags level environment durationWeeks sessionsPerWeek sessionLengthMinutes equipment accessTier publishedAt sessions.isFreePreview',
        )
        .sort(sortSpec)
        .skip(skip)
        .limit(query.limit)
        .lean(),
      ProgramModel.countDocuments(filter),
    ]);

    return {
      programs: docs.map((doc) => toProgramSummaryDto(doc)),
      pagination: buildPaginationMeta(query.page, query.limit, totalItems),
    };
  }

  async getPublishedProgramBySlug(
    slug: string,
    auth: AuthContext | null,
  ): Promise<{ program: ProgramDetailDto }> {
    const program = await ProgramModel.findOne({
      slug: slug.trim().toLowerCase(),
      status: 'published',
    }).lean();

    if (!program) {
      throw new AppError(404, 'PROGRAM_NOT_FOUND', 'Workout programme not found.');
    }

    let hasFullAccess = program.accessTier === 'free';
    let decisionCode: string | null = null;

    if (!hasFullAccess && auth) {
      const decision = await this.entitlementService.checkProgramEnrollment(
        auth.userId,
        program.accessTier,
      );
      hasFullAccess = decision.allowed;
      if (!decision.allowed) {
        decisionCode = decision.code;
      }
    }

    let myActiveEnrollment: ProgramEnrollmentDto | null = null;
    if (auth && auth.role === 'member' && Types.ObjectId.isValid(auth.userId)) {
      const enrollmentDoc = await ProgramEnrollmentModel.findOne({
        userId: new Types.ObjectId(auth.userId),
        programId: program._id,
        status: 'active',
      }).lean();
      if (enrollmentDoc) {
        myActiveEnrollment = toProgramEnrollmentDto(enrollmentDoc);
      }
    }

    let lockedSessionCount = 0;
    const mappedSessions: ProgramSessionDto[] = program.sessions.map((session) => {
      const sessionUnlocked = hasFullAccess || session.isFreePreview;
      if (!sessionUnlocked) {
        lockedSessionCount += 1;
        return {
          sessionKey: session.sessionKey,
          weekNumber: session.weekNumber,
          orderInWeek: session.orderInWeek,
          title: session.title,
          category: session.category,
          estimatedMinutes: session.estimatedMinutes,
          isFreePreview: session.isFreePreview,
          exercisesLocked: true,
        };
      }
      return {
        sessionKey: session.sessionKey,
        weekNumber: session.weekNumber,
        orderInWeek: session.orderInWeek,
        title: session.title,
        category: session.category,
        estimatedMinutes: session.estimatedMinutes,
        isFreePreview: session.isFreePreview,
        exercises: session.exercises.map((ex) => ({
          name: ex.name,
          sets: ex.sets,
          reps: ex.reps,
          restSeconds: ex.restSeconds,
          coachingCue: ex.coachingCue ?? null,
        })),
        exercisesLocked: false,
      };
    });

    const summary = toProgramSummaryDto(program);
    const contentLocked = !hasFullAccess && lockedSessionCount > 0;

    return {
      program: {
        ...summary,
        whoItIsFor: [...program.whoItIsFor],
        highlights: [...program.highlights],
        safetyNote: program.safetyNote,
        weeklyStructure: program.weeklyStructure.map((w) => ({
          weekNumber: w.weekNumber,
          theme: w.theme,
          summary: w.summary,
        })),
        sessions: mappedSessions,
        contentLocked,
        lockReason: contentLocked
          ? resolveLockReason(auth, decisionCode, program.accessTier)
          : null,
        lockedSessionCount,
        myActiveEnrollment,
      },
    };
  }

  private buildNutritionFilter(query: ListNutritionQuery): Record<string, unknown> {
    const filter: Record<string, unknown> = { status: 'published' };
    if (query.category) filter.category = query.category;
    if (query.accessTier) filter.accessTier = query.accessTier;
    if (query.q && query.q.length > 0) {
      const pattern = new RegExp(escapeRegex(query.q), 'i');
      filter.$or = [{ title: pattern }, { summary: pattern }];
    }
    return filter;
  }

  async listPublishedNutritionPublic(query: ListNutritionQuery): Promise<{
    guides: NutritionGuideSummaryDto[];
    pagination: PaginationMeta;
  }> {
    const filter = this.buildNutritionFilter(query);
    const sortDir = query.sortOrder === 'desc' ? -1 : 1;
    const sortSpec: Record<string, 1 | -1> = { [query.sortBy]: sortDir, _id: 1 };
    const skip = (query.page - 1) * query.limit;

    const [docs, totalItems] = await Promise.all([
      NutritionGuideModel.find(filter)
        .select('slug title category readTimeMinutes summary accessTier publishedAt')
        .sort(sortSpec)
        .skip(skip)
        .limit(query.limit)
        .lean(),
      NutritionGuideModel.countDocuments(filter),
    ]);

    return {
      guides: docs.map((doc) => toNutritionSummaryDto(doc)),
      pagination: buildPaginationMeta(query.page, query.limit, totalItems),
    };
  }

  async getPublishedNutritionPublicBySlug(
    slug: string,
    auth: AuthContext | null,
  ): Promise<{ guide: NutritionGuideDetailDto }> {
    const guide = await NutritionGuideModel.findOne({
      slug: slug.trim().toLowerCase(),
      status: 'published',
    }).lean();

    if (!guide) {
      throw new AppError(404, 'GUIDE_NOT_FOUND', 'Nutrition guide not found.');
    }

    let hasFullAccess = guide.accessTier === 'free';
    let decisionCode: string | null = null;

    if (!hasFullAccess && auth) {
      const decision = await this.entitlementService.checkNutritionAccess(
        auth.userId,
        guide.accessTier,
      );
      hasFullAccess = decision.allowed;
      if (!decision.allowed) {
        decisionCode = decision.code;
      }
    }

    return {
      guide: {
        ...toNutritionSummaryDto(guide),
        disclaimer: guide.disclaimer,
        contentLocked: !hasFullAccess,
        lockReason: !hasFullAccess ? resolveLockReason(auth, decisionCode, guide.accessTier) : null,
        keyTakeaways: hasFullAccess ? [...guide.keyTakeaways] : null,
        exampleMeals: hasFullAccess
          ? guide.exampleMeals.map((m) => ({
              mealTime: m.mealTime,
              title: m.title,
              description: m.description,
            }))
          : null,
        guidancePoints: hasFullAccess ? [...guide.guidancePoints] : null,
      },
    };
  }

  async listMemberNutritionGuides(
    userId: string,
    query: ListNutritionQuery,
  ): Promise<{
    guides: MemberNutritionSummaryDto[];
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
      throw new AppError(
        403,
        'FORBIDDEN',
        'Member nutrition library access is restricted to member accounts.',
      );
    }

    const filter = this.buildNutritionFilter(query);
    const sortDir = query.sortOrder === 'desc' ? -1 : 1;
    const sortSpec: Record<string, 1 | -1> = { [query.sortBy]: sortDir, _id: 1 };
    const skip = (query.page - 1) * query.limit;

    const [docs, totalItems] = await Promise.all([
      NutritionGuideModel.find(filter)
        .select('slug title category readTimeMinutes summary accessTier publishedAt')
        .sort(sortSpec)
        .skip(skip)
        .limit(query.limit)
        .lean(),
      NutritionGuideModel.countDocuments(filter),
    ]);

    const guides: MemberNutritionSummaryDto[] = docs.map((doc) => {
      const unlocked =
        doc.accessTier === 'free' ||
        (doc.accessTier === 'trial_or_paid' && resolved.snapshot.canAccessProtectedNutrition) ||
        (doc.accessTier === 'paid_only' && resolved.snapshot.state === 'active_paid');

      const reason = unlocked
        ? null
        : !resolved.emailVerified
          ? 'Verify your email address to unlock protected nutrition guides.'
          : 'An active trial or paid membership is required to unlock protected nutrition guides.';

      return {
        ...toNutritionSummaryDto(doc),
        hasFullAccess: unlocked,
        lockReason: reason,
      };
    });

    return {
      guides,
      pagination: buildPaginationMeta(query.page, query.limit, totalItems),
    };
  }

  async getMemberNutritionGuideBySlug(
    userId: string,
    slug: string,
  ): Promise<{ guide: NutritionGuideDetailDto }> {
    const guide = await NutritionGuideModel.findOne({
      slug: slug.trim().toLowerCase(),
      status: 'published',
    }).lean();

    if (!guide) {
      throw new AppError(404, 'GUIDE_NOT_FOUND', 'Nutrition guide not found.');
    }

    const resolved = await this.entitlementService.resolveForUser(userId);
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (resolved.role !== 'member') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Protected member nutrition content requires a member account.',
      );
    }

    if (guide.accessTier !== 'free') {
      const decision = await this.entitlementService.checkNutritionAccess(userId, guide.accessTier);
      if (!decision.allowed) {
        throw new AppError(decision.statusCode, decision.code, decision.message);
      }
    }

    return {
      guide: {
        ...toNutritionSummaryDto(guide),
        disclaimer: guide.disclaimer,
        contentLocked: false,
        lockReason: null,
        keyTakeaways: [...guide.keyTakeaways],
        exampleMeals: guide.exampleMeals.map((m) => ({
          mealTime: m.mealTime,
          title: m.title,
          description: m.description,
        })),
        guidancePoints: [...guide.guidancePoints],
      },
    };
  }
}
