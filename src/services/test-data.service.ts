import mongoose, { Types, type PipelineStage } from 'mongoose';
import type { Logger } from 'pino';
import { AppError } from '@/lib/utils/AppError';
import type {
  DeleteTestUsersInput,
  ListTestUsersQuery,
  PreviewDeletionInput,
} from '@/lib/validation/test-data.validation';
import { AdminNoteModel } from '@/models/admin-note.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { RefundRequestModel } from '@/models/refund-request.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import { UserModel } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';
import type { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import type { AuthContext, PaginationMeta } from '@/types/api';

export interface TestUserDto {
  id: string;
  name: string;
  email: string;
  accountStatus: string;
  emailVerified: boolean;
  fitnessLevel: string;
  preferredEnvironment: string;
  createdAt: string;
  testDataBatchId: string | null;
  testDataSeedSource: string | null;
  testDataCategory: string | null;
  /** Always true. Present so the UI never has to infer it. */
  isTestData: true;
  relatedRecords: Record<string, number>;
}

export interface TestDataSummaryDto {
  totalTestUsers: number;
  totalTestRecords: number;
  recordsByCollection: Record<string, number>;
  batches: { batchId: string | null; users: number; earliestCreatedAt: string | null }[];
  categories: { category: string | null; records: number }[];
  /** True when at least one synthetic record exists outside a known batch. */
  hasUnbatchedRecords: boolean;
}

export interface DeletionPreviewDto {
  userIds: string[];
  userCount: number;
  recordsByCollection: Record<string, number>;
  totalRecords: number;
  /** Records selected that this endpoint refuses to delete, with the reason. */
  refusals: { reason: string; count: number; userIds: string[] }[];
  transactional: boolean;
}

export interface DeletionResultDto extends DeletionPreviewDto {
  deletedUserCount: number;
  deletedRecordCount: number;
  completed: boolean;
}

/**
 * Collections that hold synthetic records owned by a member.
 *
 * Order matters for the non-transactional path: children before parents, so a
 * run interrupted halfway leaves orphaned *users*, which the next run finds and
 * finishes, rather than orphaned records with no user to attribute them to.
 */
/**
 * The narrow surface this service needs from a model.
 *
 * Declared structurally so the list below can hold models of different
 * document types without the compiler trying to intersect eight unrelated
 * filter types into one.
 */
interface OwnedCollectionEntry {
  readonly key: string;
  readonly field: string;
  readonly model: {
    deleteMany(
      filter: Record<string, unknown>,
      options?: Record<string, unknown>,
    ): PromiseLike<{ deletedCount: number }>;
    countDocuments(filter: Record<string, unknown>): PromiseLike<number>;
    aggregate<T>(pipeline: PipelineStage[]): PromiseLike<T[]>;
  };
}

const OWNED_COLLECTIONS: readonly OwnedCollectionEntry[] = [
  { key: 'adminNotes', model: AdminNoteModel, field: 'memberId' },
  { key: 'workoutLogs', model: WorkoutLogModel, field: 'userId' },
  { key: 'programEnrollments', model: ProgramEnrollmentModel, field: 'userId' },
  { key: 'refundRequests', model: RefundRequestModel, field: 'userId' },
  { key: 'payments', model: PaymentModel, field: 'userId' },
  { key: 'trialConsumptions', model: TrialConsumptionModel, field: 'userId' },
  { key: 'subscriptions', model: SubscriptionModel, field: 'userId' },
  { key: 'enquiries', model: EnquiryModel, field: 'submittedByUserId' },
];

/**
 * Management and deletion of synthetic development data.
 *
 * The whole design rests on one rule: **the marker is read from the server's own
 * copy of the record, never from the request.** A caller names ids; the service
 * loads those records, keeps only the ones whose stored `isTestData` is exactly
 * `true`, and reports the rest as refusals. A genuine member cannot be deleted
 * through this endpoint even if the caller insists they are synthetic, because
 * the caller is never asked.
 *
 * Two further protections sit on top:
 *
 * - **Only members.** The selection filter demands `role: 'member'`, so no
 *   administrator and in particular no Super Admin can be reached from here at
 *   all \u2014 not even a synthetic one.
 * - **Nothing shared.** Membership plans, programmes, nutrition guides and
 *   every other catalogue document are untouched. A synthetic member referring
 *   to a real plan is a reference, not ownership.
 *
 * Deletion runs in a transaction where the deployment supports one. A
 * standalone mongod has no transactions, so the fallback deletes children
 * before parents and reports what it managed; nothing is left in a state that
 * hides work still to do.
 */
export class TestDataService {
  constructor(
    private readonly audit: AuditLogService,
    private readonly logger?: Logger,
  ) {}

  private assertSuperAdmin(auth: AuthContext): void {
    if (auth.role !== 'super_admin') {
      throw new AppError(
        403,
        'SUPER_ADMIN_REQUIRED',
        'Test-data management is restricted to Super Admins.',
      );
    }
  }

  /** The only selector that may ever reach a deletion. */
  private syntheticMemberFilter(ids?: Types.ObjectId[]): Record<string, unknown> {
    const filter: Record<string, unknown> = { isTestData: true, role: 'member' };
    if (ids) filter._id = { $in: ids };
    return filter;
  }

  async getSummary(auth: AuthContext): Promise<TestDataSummaryDto> {
    this.assertSuperAdmin(auth);

    const [totalTestUsers, batches, counts] = await Promise.all([
      UserModel.countDocuments(this.syntheticMemberFilter()),
      UserModel.aggregate<{ _id: string | null; users: number; earliest: Date }>([
        { $match: { isTestData: true } },
        {
          $group: {
            _id: '$testDataBatchId',
            users: { $sum: 1 },
            earliest: { $min: '$createdAt' },
          },
        },
        { $sort: { users: -1 } },
      ]),
      this.countByCollection(),
    ]);

    const categories = await UserModel.aggregate<{ _id: string | null; records: number }>([
      { $match: { isTestData: true } },
      { $group: { _id: '$testDataCategory', records: { $sum: 1 } } },
      { $sort: { records: -1 } },
    ]);

    const recordsByCollection = { users: totalTestUsers, ...counts };
    const totalTestRecords = Object.values(recordsByCollection).reduce((a, b) => a + b, 0);

    return {
      totalTestUsers,
      totalTestRecords,
      recordsByCollection,
      batches: batches.map((b) => ({
        batchId: b._id,
        users: b.users,
        earliestCreatedAt: b.earliest ? new Date(b.earliest).toISOString() : null,
      })),
      categories: categories.map((c) => ({ category: c._id, records: c.records })),
      hasUnbatchedRecords: batches.some((b) => b._id === null),
    };
  }

  async listTestUsers(
    auth: AuthContext,
    query: ListTestUsersQuery,
  ): Promise<{ users: TestUserDto[]; pagination: PaginationMeta }> {
    this.assertSuperAdmin(auth);

    const filter = this.syntheticMemberFilter();
    if (query.category !== 'all') filter.testDataCategory = query.category;
    if (query.search) {
      // Anchored, escaped, and applied only within the synthetic set.
      const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { email: { $regex: escaped, $options: 'i' } },
      ];
    }

    const totalItems = await UserModel.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(totalItems / query.limit));
    const page = Math.min(query.page, totalPages);

    const users = await UserModel.find(filter)
      .select({
        name: 1,
        email: 1,
        accountStatus: 1,
        emailVerified: 1,
        fitnessLevel: 1,
        preferredEnvironment: 1,
        createdAt: 1,
        testDataBatchId: 1,
        testDataSeedSource: 1,
        testDataCategory: 1,
      })
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * query.limit)
      .limit(query.limit)
      .lean<Record<string, unknown>[]>();

    const ids = users.map((u) => u._id as Types.ObjectId);
    const perUser = await this.countPerUser(ids);

    return {
      users: users.map((u) => ({
        id: String(u._id),
        name: String(u.name),
        email: String(u.email),
        accountStatus: String(u.accountStatus),
        emailVerified: u.emailVerified === true,
        fitnessLevel: String(u.fitnessLevel),
        preferredEnvironment: String(u.preferredEnvironment),
        createdAt: new Date(u.createdAt as Date).toISOString(),
        testDataBatchId: (u.testDataBatchId as string | null) ?? null,
        testDataSeedSource: (u.testDataSeedSource as string | null) ?? null,
        testDataCategory: (u.testDataCategory as string | null) ?? null,
        isTestData: true,
        relatedRecords: perUser.get(String(u._id)) ?? {},
      })),
      pagination: { page, limit: query.limit, totalItems, totalPages },
    };
  }

  /**
   * Resolves a selection into exactly the records that will be deleted.
   *
   * This is what the UI shows before asking for confirmation, and it is
   * computed by the same code path the deletion uses, so the preview cannot
   * disagree with the outcome.
   */
  async previewDeletion(
    auth: AuthContext,
    input: PreviewDeletionInput,
  ): Promise<DeletionPreviewDto> {
    this.assertSuperAdmin(auth);
    return this.resolveSelection(input);
  }

  private async resolveSelection(input: PreviewDeletionInput): Promise<DeletionPreviewDto> {
    const refusals: { reason: string; count: number; userIds: string[] }[] = [];
    let ids: Types.ObjectId[];

    if (input.all) {
      const all = await UserModel.find(this.syntheticMemberFilter())
        .select({ _id: 1 })
        .lean<{ _id: Types.ObjectId }[]>();
      ids = all.map((u) => u._id);
    } else {
      const requested = (input.userIds ?? []).map((id) => new Types.ObjectId(id));
      // Only records the server itself holds as synthetic members survive this.
      const eligible = await UserModel.find(this.syntheticMemberFilter(requested))
        .select({ _id: 1 })
        .lean<{ _id: Types.ObjectId }[]>();
      ids = eligible.map((u) => u._id);

      /**
       * The refused ids are named, so an operator who selected many rows can see
       * exactly which of them were held back rather than only how many. The
       * reason stays deliberately undifferentiated: telling a caller whether an
       * id was absent, unmarked or not a member would answer a question about
       * genuine records that this endpoint has no business answering.
       */
      const eligibleSet = new Set(ids.map((id) => id.toString()));
      const refusedIds = requested.map((id) => id.toString()).filter((id) => !eligibleSet.has(id));
      if (refusedIds.length > 0) {
        refusals.push({
          reason:
            'NOT_A_SYNTHETIC_MEMBER: the record is absent, is not marked as test data on the server, or is not a member account. Nothing was altered.',
          count: refusedIds.length,
          userIds: refusedIds,
        });
      }
    }

    const recordsByCollection = await this.countByCollection(ids, input.all === true);
    const totalRecords = Object.values(recordsByCollection).reduce((a, b) => a + b, 0);

    return {
      userIds: ids.map((id) => id.toString()),
      userCount: ids.length,
      recordsByCollection,
      totalRecords,
      refusals,
      transactional: this.supportsTransactions(),
    };
  }

  async deleteTestUsers(
    auth: AuthContext,
    input: DeleteTestUsersInput,
    meta?: RequestMetaContext,
  ): Promise<DeletionResultDto> {
    this.assertSuperAdmin(auth);

    const selection = await this.resolveSelection({
      ...(input.userIds ? { userIds: input.userIds } : {}),
      ...(input.all ? { all: input.all } : {}),
    });

    if (selection.userCount === 0) {
      // Not an error: the caller may be retrying something already done. But
      // refusals are reported so a mis-aimed request is never silent.
      await this.recordAudit(auth, selection, 0, 0, true, meta);
      return { ...selection, deletedUserCount: 0, deletedRecordCount: 0, completed: true };
    }

    const ids = selection.userIds.map((id) => new Types.ObjectId(id));
    const scopeAll = input.all === true;

    let deletedRecordCount = 0;
    let deletedUserCount = 0;
    let completed = false;

    if (this.supportsTransactions()) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          deletedRecordCount = 0;
          for (const entry of OWNED_COLLECTIONS) {
            const result = await entry.model.deleteMany(
              this.ownedRecordFilter(entry, ids, scopeAll),
              { session },
            );
            deletedRecordCount += result.deletedCount;
          }
          const users = await UserModel.deleteMany(this.syntheticMemberFilter(ids), { session });
          deletedUserCount = users.deletedCount;
        });
        completed = true;
      } finally {
        await session.endSession();
      }
    } else {
      // Children first, then the users. An interruption leaves users whose
      // records are gone; the next run removes them, so the recovery direction
      // is always "finish the job", never "resurrect a half-deleted member".
      for (const entry of OWNED_COLLECTIONS) {
        const result = await entry.model.deleteMany(this.ownedRecordFilter(entry, ids, scopeAll));
        deletedRecordCount += result.deletedCount;
      }
      const users = await UserModel.deleteMany(this.syntheticMemberFilter(ids));
      deletedUserCount = users.deletedCount;
      completed = true;
    }

    await this.recordAudit(auth, selection, deletedUserCount, deletedRecordCount, completed, meta);

    this.logger?.warn(
      { deletedUserCount, deletedRecordCount, actorUserId: auth.userId },
      'synthetic test data deleted',
    );

    return { ...selection, deletedUserCount, deletedRecordCount, completed };
  }

  // --- helpers ----------------------------------------------------------

  private supportsTransactions(): boolean {
    // A replica set or mongos reports a topology that supports sessions; a
    // standalone mongod does not. Checking rather than assuming is what makes
    // the same code correct in development and in Atlas.
    const client = mongoose.connection.getClient();
    try {
      const topology = (client as unknown as { topology?: { hasSessionSupport?: () => boolean } })
        .topology;
      if (topology?.hasSessionSupport) return topology.hasSessionSupport();
    } catch {
      return false;
    }
    return false;
  }

  /**
   * The filter for one collection's synthetic records in a given selection.
   *
   * Used by both the preview count and the deletion, so what an operator
   * confirms cannot differ from what is removed.
   *
   * When the selection is "everything", an ownerless synthetic record is
   * included: a contact-form enquiry carries no member when the sender was not
   * signed in, and leaving those behind would mean the summary counts records
   * that "delete all" never removes.
   */
  private ownedRecordFilter(
    entry: OwnedCollectionEntry,
    ids: Types.ObjectId[] | undefined,
    scopeAll: boolean,
  ): Record<string, unknown> {
    const filter: Record<string, unknown> = { isTestData: true };
    if (!ids) return filter;
    filter.$or = scopeAll
      ? [{ [entry.field]: { $in: ids } }, { [entry.field]: null }]
      : [{ [entry.field]: { $in: ids } }];
    return filter;
  }

  private async countByCollection(
    ids?: Types.ObjectId[],
    scopeAll = false,
  ): Promise<Record<string, number>> {
    const entries = await Promise.all(
      OWNED_COLLECTIONS.map(async (entry) => {
        const count = await entry.model.countDocuments(
          this.ownedRecordFilter(entry, ids, scopeAll),
        );
        return [entry.key, count] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  /** One query per collection for a whole page, never one per row. */
  private async countPerUser(
    ids: readonly Types.ObjectId[],
  ): Promise<Map<string, Record<string, number>>> {
    const result = new Map<string, Record<string, number>>();
    if (ids.length === 0) return result;

    const grouped = await Promise.all(
      OWNED_COLLECTIONS.map(async (entry) => {
        const rows = await entry.model.aggregate<{ _id: Types.ObjectId; count: number }>([
          { $match: { isTestData: true, [entry.field]: { $in: [...ids] } } },
          { $group: { _id: `$${entry.field}`, count: { $sum: 1 } } },
        ]);
        return [entry.key, rows] as const;
      }),
    );

    for (const [key, rows] of grouped) {
      for (const row of rows) {
        if (!row._id) continue;
        const id = row._id.toString();
        const bucket = result.get(id) ?? {};
        bucket[key] = row.count;
        result.set(id, bucket);
      }
    }
    return result;
  }

  private async recordAudit(
    auth: AuthContext,
    selection: DeletionPreviewDto,
    deletedUserCount: number,
    deletedRecordCount: number,
    completed: boolean,
    meta?: RequestMetaContext,
  ): Promise<void> {
    await this.audit.recordStrict({
      actorUserId: auth.userId,
      action: 'ADMIN_TEST_DATA_DELETED',
      targetType: 'test_data',
      targetId: selection.userCount === 1 ? (selection.userIds[0] ?? null) : null,
      metadata: {
        requestedUserCount: selection.userCount,
        deletedUserCount,
        deletedRecordCount,
        refusedCount: selection.refusals.reduce((sum, r) => sum + r.count, 0),
        transactional: selection.transactional,
        completed,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });
  }
}
