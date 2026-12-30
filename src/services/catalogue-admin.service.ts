import { Types } from 'mongoose';
import type { Logger } from 'pino';
import { AppError } from '@/lib/utils/AppError';
import { escapeRegex } from '@/lib/utils/regex';
import type {
  ChangeContentStatusInput,
  CreateNutritionGuideInput,
  CreateProgramInput,
  ListAdminContentQuery,
  UpdateNutritionGuideInput,
  UpdateProgramInput,
} from '@/lib/validation/cms.validation';
import { NutritionGuideModel, type INutritionGuide } from '@/models/nutrition-guide.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { ProgramModel, type IProgram } from '@/models/program.model';
import { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import type {
  AdminNutritionListItemDto,
  AdminProgramListItemDto,
  AuthContext,
  NutritionGuideDetailDto,
  PaginationMeta,
  ProgramDetailDto,
} from '@/types/api';

type LeanProgram = Omit<IProgram, '_id'> & { _id: Types.ObjectId };
type LeanGuide = Omit<INutritionGuide, '_id'> & { _id: Types.ObjectId };

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function paginate(page: number, limit: number, totalItems: number): PaginationMeta {
  return { page, limit, totalItems, totalPages: Math.max(1, Math.ceil(totalItems / limit)) };
}

/**
 * Programme and nutrition catalogue management.
 *
 * This writes to the **existing** `programs` and `nutrition_guides`
 * collections that the public catalogue reads, so a publish is visible on the
 * public API immediately — there is no second copy of the content to drift out
 * of sync. Every transition is audited, and content is archived rather than
 * deleted so published material cannot vanish from the record.
 *
 * It does not author content: the caller supplies the routines and guidance.
 */
export class CatalogueAdminService {
  constructor(
    private readonly auditLogService: AuditLogService = new AuditLogService(),
    private readonly logger?: Logger,
  ) {}

  private assertCanManage(actor: AuthContext): void {
    if (actor.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can manage catalogue content.');
    }
  }

  private assertCanRead(actor: AuthContext): void {
    if (actor.role !== 'super_admin' && actor.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', 'Administrative access is required.');
    }
  }

  private objectId(value: string, code: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new AppError(400, code, 'Identifier is invalid.');
    }
    return new Types.ObjectId(value);
  }

  // -------------------------------------------------------------------- programmes

  async listPrograms(
    actor: AuthContext,
    query: ListAdminContentQuery,
  ): Promise<{ programs: AdminProgramListItemDto[]; pagination: PaginationMeta }> {
    this.assertCanRead(actor);
    const filter: Record<string, unknown> = {};
    if (query.status !== 'all') filter.status = query.status;
    if (query.search) {
      const safe = new RegExp(escapeRegex(query.search), 'i');
      filter.$or = [{ title: safe }, { slug: safe }, { category: safe }];
    }

    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      ProgramModel.find(filter)
        .sort({ sortOrder: 1, updatedAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanProgram[]>(),
      ProgramModel.countDocuments(filter),
    ]);

    // One bounded aggregate for the page, not one count per row.
    const enrollmentRows = await ProgramEnrollmentModel.aggregate<{
      _id: Types.ObjectId;
      count: number;
    }>([
      { $match: { programId: { $in: docs.map((d) => d._id) } } },
      { $group: { _id: '$programId', count: { $sum: 1 } } },
    ]);
    const enrollmentMap = new Map(enrollmentRows.map((r) => [r._id.toString(), r.count]));

    return {
      programs: docs.map((doc) => ({
        id: doc._id.toString(),
        slug: doc.slug,
        title: doc.title,
        category: doc.category,
        level: doc.level,
        environment: doc.environment,
        accessTier: doc.accessTier,
        status: doc.status,
        sessionCount: doc.sessions.length,
        enrollmentCount: enrollmentMap.get(doc._id.toString()) ?? 0,
        sortOrder: doc.sortOrder,
        publishedAt: doc.publishedAt ? doc.publishedAt.toISOString() : null,
        updatedAt: doc.updatedAt.toISOString(),
      })),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  async getProgram(actor: AuthContext, programId: string): Promise<{ program: LeanProgram }> {
    this.assertCanRead(actor);
    const doc = await ProgramModel.findById(
      this.objectId(programId, 'INVALID_PROGRAM_ID'),
    ).lean<LeanProgram>();
    if (!doc) {
      throw new AppError(404, 'PROGRAM_NOT_FOUND', 'Programme not found.');
    }
    return { program: doc };
  }

  async createProgram(
    actor: AuthContext,
    input: CreateProgramInput,
    meta: RequestMetaContext,
  ): Promise<{ program: LeanProgram }> {
    this.assertCanManage(actor);
    try {
      const created = await ProgramModel.create({
        ...input,
        safetyNote: input.safetyNote ?? '',
        // Always a draft: publishing is a separate, audited decision.
        status: 'draft',
        publishedAt: null,
        createdByUserId: new Types.ObjectId(actor.userId),
      });
      await this.auditLogService.record({
        actorUserId: actor.userId,
        action: 'ADMIN_PROGRAM_CREATED',
        targetType: 'program',
        targetId: created._id.toString(),
        metadata: { slug: created.slug, accessTier: created.accessTier },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return { program: created.toObject() as LeanProgram };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(409, 'PROGRAM_SLUG_TAKEN', 'A programme with this slug already exists.');
      }
      throw err;
    }
  }

  async updateProgram(
    actor: AuthContext,
    programId: string,
    input: UpdateProgramInput,
    meta: RequestMetaContext,
  ): Promise<{ program: LeanProgram }> {
    this.assertCanManage(actor);
    const id = this.objectId(programId, 'INVALID_PROGRAM_ID');
    try {
      const updated = await ProgramModel.findOneAndUpdate(
        { _id: id },
        { $set: input },
        { returnDocument: 'after', runValidators: true },
      ).lean<LeanProgram>();
      if (!updated) {
        throw new AppError(404, 'PROGRAM_NOT_FOUND', 'Programme not found.');
      }
      await this.auditLogService.record({
        actorUserId: actor.userId,
        action: 'ADMIN_PROGRAM_UPDATED',
        targetType: 'program',
        targetId: id.toString(),
        metadata: { fields: Object.keys(input) },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return { program: updated };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(409, 'PROGRAM_SLUG_TAKEN', 'A programme with this slug already exists.');
      }
      throw err;
    }
  }

  /**
   * Publishes, unpublishes or archives a programme.
   *
   * Archiving is refused while members still hold active enrolments: removing
   * the catalogue entry under them would strand access that was legitimately
   * granted. Those enrolments must be resolved first.
   */
  async changeProgramStatus(
    actor: AuthContext,
    programId: string,
    input: ChangeContentStatusInput,
    meta: RequestMetaContext,
  ): Promise<{ program: LeanProgram }> {
    this.assertCanManage(actor);
    const id = this.objectId(programId, 'INVALID_PROGRAM_ID');

    const existing = await ProgramModel.findById(id).lean<LeanProgram>();
    if (!existing) {
      throw new AppError(404, 'PROGRAM_NOT_FOUND', 'Programme not found.');
    }

    if (input.status === 'published' && existing.sessions.length === 0) {
      throw new AppError(
        409,
        'PROGRAM_NOT_PUBLISHABLE',
        'A programme must contain at least one session before it can be published.',
      );
    }

    if (input.status === 'archived') {
      const activeEnrollments = await ProgramEnrollmentModel.countDocuments({
        programId: id,
        status: 'active',
      });
      if (activeEnrollments > 0) {
        throw new AppError(
          409,
          'PROGRAM_HAS_ACTIVE_ENROLLMENTS',
          `This programme still has ${activeEnrollments} active enrolment(s) and cannot be archived.`,
        );
      }
    }

    const updated = await ProgramModel.findOneAndUpdate(
      { _id: id },
      {
        $set: {
          status: input.status,
          publishedAt:
            input.status === 'published'
              ? (existing.publishedAt ?? new Date())
              : existing.publishedAt,
        },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanProgram>();
    if (!updated) {
      throw new AppError(404, 'PROGRAM_NOT_FOUND', 'Programme not found.');
    }

    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: `ADMIN_PROGRAM_${input.status.toUpperCase()}`,
      targetType: 'program',
      targetId: id.toString(),
      metadata: { from: existing.status, to: input.status, slug: existing.slug },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { program: updated };
  }

  // -------------------------------------------------------------------- nutrition

  async listNutritionGuides(
    actor: AuthContext,
    query: ListAdminContentQuery,
  ): Promise<{ guides: AdminNutritionListItemDto[]; pagination: PaginationMeta }> {
    this.assertCanRead(actor);
    const filter: Record<string, unknown> = {};
    if (query.status !== 'all') filter.status = query.status;
    if (query.search) {
      const safe = new RegExp(escapeRegex(query.search), 'i');
      filter.$or = [{ title: safe }, { slug: safe }];
    }

    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      NutritionGuideModel.find(filter)
        .sort({ sortOrder: 1, updatedAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanGuide[]>(),
      NutritionGuideModel.countDocuments(filter),
    ]);

    return {
      guides: docs.map((doc) => ({
        id: doc._id.toString(),
        slug: doc.slug,
        title: doc.title,
        category: doc.category,
        accessTier: doc.accessTier,
        status: doc.status,
        readTimeMinutes: doc.readTimeMinutes,
        sortOrder: doc.sortOrder,
        publishedAt: doc.publishedAt ? doc.publishedAt.toISOString() : null,
        updatedAt: doc.updatedAt.toISOString(),
      })),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  async getNutritionGuide(actor: AuthContext, guideId: string): Promise<{ guide: LeanGuide }> {
    this.assertCanRead(actor);
    const doc = await NutritionGuideModel.findById(
      this.objectId(guideId, 'INVALID_GUIDE_ID'),
    ).lean<LeanGuide>();
    if (!doc) {
      throw new AppError(404, 'NUTRITION_GUIDE_NOT_FOUND', 'Nutrition guide not found.');
    }
    return { guide: doc };
  }

  async createNutritionGuide(
    actor: AuthContext,
    input: CreateNutritionGuideInput,
    meta: RequestMetaContext,
  ): Promise<{ guide: LeanGuide }> {
    this.assertCanManage(actor);
    try {
      const created = await NutritionGuideModel.create({
        ...input,
        disclaimer: input.disclaimer ?? '',
        status: 'draft',
        publishedAt: null,
        createdByUserId: new Types.ObjectId(actor.userId),
      });
      await this.auditLogService.record({
        actorUserId: actor.userId,
        action: 'ADMIN_NUTRITION_GUIDE_CREATED',
        targetType: 'nutrition_guide',
        targetId: created._id.toString(),
        metadata: { slug: created.slug, accessTier: created.accessTier },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return { guide: created.toObject() as LeanGuide };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'NUTRITION_GUIDE_SLUG_TAKEN',
          'A nutrition guide with this slug already exists.',
        );
      }
      throw err;
    }
  }

  async updateNutritionGuide(
    actor: AuthContext,
    guideId: string,
    input: UpdateNutritionGuideInput,
    meta: RequestMetaContext,
  ): Promise<{ guide: LeanGuide }> {
    this.assertCanManage(actor);
    const id = this.objectId(guideId, 'INVALID_GUIDE_ID');
    try {
      const updated = await NutritionGuideModel.findOneAndUpdate(
        { _id: id },
        { $set: input },
        { returnDocument: 'after', runValidators: true },
      ).lean<LeanGuide>();
      if (!updated) {
        throw new AppError(404, 'NUTRITION_GUIDE_NOT_FOUND', 'Nutrition guide not found.');
      }
      await this.auditLogService.record({
        actorUserId: actor.userId,
        action: 'ADMIN_NUTRITION_GUIDE_UPDATED',
        targetType: 'nutrition_guide',
        targetId: id.toString(),
        metadata: { fields: Object.keys(input) },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      return { guide: updated };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'NUTRITION_GUIDE_SLUG_TAKEN',
          'A nutrition guide with this slug already exists.',
        );
      }
      throw err;
    }
  }

  async changeNutritionGuideStatus(
    actor: AuthContext,
    guideId: string,
    input: ChangeContentStatusInput,
    meta: RequestMetaContext,
  ): Promise<{ guide: LeanGuide }> {
    this.assertCanManage(actor);
    const id = this.objectId(guideId, 'INVALID_GUIDE_ID');

    const existing = await NutritionGuideModel.findById(id).lean<LeanGuide>();
    if (!existing) {
      throw new AppError(404, 'NUTRITION_GUIDE_NOT_FOUND', 'Nutrition guide not found.');
    }

    const updated = await NutritionGuideModel.findOneAndUpdate(
      { _id: id },
      {
        $set: {
          status: input.status,
          publishedAt:
            input.status === 'published'
              ? (existing.publishedAt ?? new Date())
              : existing.publishedAt,
        },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanGuide>();
    if (!updated) {
      throw new AppError(404, 'NUTRITION_GUIDE_NOT_FOUND', 'Nutrition guide not found.');
    }

    await this.auditLogService.record({
      actorUserId: actor.userId,
      action: `ADMIN_NUTRITION_GUIDE_${input.status.toUpperCase()}`,
      targetType: 'nutrition_guide',
      targetId: id.toString(),
      metadata: { from: existing.status, to: input.status, slug: existing.slug },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { guide: updated };
  }
}

export type { ProgramDetailDto, NutritionGuideDetailDto };
