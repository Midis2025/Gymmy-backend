import mongoose, { Types } from 'mongoose';
import { hashPassword } from '@/lib/auth/password.utils';
import type { AppEnv } from '@/lib/config/env';
import { toAdminUserDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import { escapeRegex } from '@/lib/utils/regex';
import type {
  CreateAdminUserInput,
  ListAdminAuditLogsQuery,
  ListAdminUsersQuery,
  UpdateAdminUserInput,
  UpdateAdminUserStatusInput,
} from '@/lib/validation/admin.validation';
import { AuditLogModel, type IAuditLog } from '@/models/audit-log.model';
import { SessionModel } from '@/models/session.model';
import { UserModel, normalizeEmail, type IUser } from '@/models/user.model';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionRepository } from '@/repositories/session.repository';
import type {
  AdminAuditLogDto,
  AdminOverviewDto,
  AdminUserDto,
  AuthContext,
  PaginationMeta,
  RuntimeContextDto,
} from '@/types/api';

export function buildSafeRuntimeContext(env: Pick<AppEnv, 'NODE_ENV'>): RuntimeContextDto {
  if (env.NODE_ENV === 'production') {
    return {
      environment: 'production',
      databaseLabel: 'Production MongoDB',
    };
  }
  const dbName = mongoose.connection.db?.databaseName;
  return {
    environment: env.NODE_ENV,
    databaseLabel: dbName && dbName.length > 0 ? dbName : 'Not configured',
  };
}
import { AuditLogService } from './audit-log.service';
import type { RequestMetaContext } from './auth.service';

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function toAdminAuditLogDto(log: IAuditLog): AdminAuditLogDto {
  return {
    id: log._id.toString(),
    actorUserId: log.actorUserId ? log.actorUserId.toString() : null,
    action: log.action,
    targetType: log.targetType,
    targetId: log.targetId,
    metadata: log.metadata,
    ipAddress: log.ipAddress,
    createdAt: log.createdAt.toISOString(),
  };
}

function assertValidObjectId(id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) {
    throw new AppError(400, 'INVALID_USER_ID', 'Invalid user identifier.');
  }
  return new Types.ObjectId(id);
}

export interface AdminUserListResult {
  users: AdminUserDto[];
  pagination: PaginationMeta;
}

export interface AdminAuditLogListResult {
  auditLogs: AdminAuditLogDto[];
  pagination: PaginationMeta;
}

export class AdminService {
  constructor(
    private readonly sessionRepo = new SessionRepository(),
    private readonly recoveryRepo = new RefreshRecoveryRepository(),
    private readonly auditService = new AuditLogService(),
  ) {}

  async getOverview(
    actor: AuthContext,
    env?: Pick<AppEnv, 'NODE_ENV'>,
  ): Promise<AdminOverviewDto & { runtime?: RuntimeContextDto }> {
    const now = new Date();
    const isSuperAdmin = actor.role === 'super_admin';
    const recentRegFilter = isSuperAdmin
      ? { accountStatus: { $ne: 'deleted' as const } }
      : {
          role: { $in: ['admin' as const, 'super_admin' as const] },
          accountStatus: { $ne: 'deleted' as const },
        };
    let adminOperatorIds: Types.ObjectId[] | undefined;
    if (!isSuperAdmin) {
      adminOperatorIds = await UserModel.find({
        role: { $in: ['admin' as const, 'super_admin' as const] },
      }).distinct('_id');
    }

    const auditFilter = isSuperAdmin
      ? {}
      : {
          actorUserId: { $in: adminOperatorIds ?? [] },
          'metadata.targetRole': { $ne: 'member' },
          'metadata.role': { $ne: 'member' },
          'metadata.createdRole': { $ne: 'member' },
          'metadata.deletedRole': { $ne: 'member' },
        };

    const [
      totalUsers,
      activeUsers,
      suspendedUsers,
      pendingVerificationUsers,
      memberCount,
      adminCount,
      superAdminCount,
      activeSessionsCount,
      recentRegistrations,
      recentLogs,
    ] = await Promise.all([
      UserModel.countDocuments({}),
      UserModel.countDocuments({ accountStatus: 'active' }),
      UserModel.countDocuments({ accountStatus: 'suspended' }),
      UserModel.countDocuments({ accountStatus: 'pending_verification' }),
      UserModel.countDocuments({ role: 'member' }),
      UserModel.countDocuments({ role: 'admin' }),
      UserModel.countDocuments({ role: 'super_admin' }),
      SessionModel.countDocuments({
        rotationStatus: 'active',
        revokedAt: null,
        expiresAt: { $gt: now },
      }),
      UserModel.find(recentRegFilter).sort({ createdAt: -1 }).limit(5).lean(),
      AuditLogModel.find(auditFilter).sort({ createdAt: -1 }).limit(10).lean(),
    ]);

    return {
      metrics: {
        totalUsers,
        activeUsers,
        suspendedUsers,
        pendingVerificationUsers,
        activeSessionsCount,
        roles: {
          member: memberCount,
          admin: adminCount,
          super_admin: superAdminCount,
        },
      },
      recentRegistrations: recentRegistrations.map(toAdminUserDto),
      recentActivity: recentLogs.map(toAdminAuditLogDto),
      ...(env ? { runtime: buildSafeRuntimeContext(env) } : {}),
      // Every module listed here is now implemented. The key is retained so an
      // existing dashboard client keeps parsing, and each entry reports
      // `available: true` rather than being silently dropped.
      unsupportedModules: {
        subscriptions: { available: true, scheduledPhase: null },
        payments: { available: true, scheduledPhase: null },
        trials: { available: true, scheduledPhase: null },
        programs: { available: true, scheduledPhase: null },
        nutrition: { available: true, scheduledPhase: null },
        pricing: { available: true, scheduledPhase: null },
      },
    };
  }

  async listUsers(actor: AuthContext, query: ListAdminUsersQuery): Promise<AdminUserListResult> {
    const filter: Record<string, unknown> = {};
    const searchTerm = query.search ?? query.q;
    const statusFilter = query.accountStatus ?? query.status;

    if (actor.role !== 'super_admin') {
      if (query.role === 'member') {
        throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can access member records.');
      }
      filter.role = query.role ?? { $in: ['admin', 'super_admin'] };
    } else if (query.role) {
      filter.role = query.role;
    }

    if (statusFilter) {
      filter.accountStatus = statusFilter;
    } else {
      filter.accountStatus = { $ne: 'deleted' };
    }
    if (searchTerm && searchTerm.length > 0) {
      const safeRegex = new RegExp(escapeRegex(searchTerm), 'i');
      filter.$or = [{ name: safeRegex }, { email: safeRegex }];
    }

    const skip = (query.page - 1) * query.limit;
    const sortDirection = query.sortOrder === 'asc' ? 1 : -1;

    const [users, totalItems] = await Promise.all([
      UserModel.find(filter)
        .sort({ [query.sortBy]: sortDirection })
        .skip(skip)
        .limit(query.limit)
        .lean(),
      UserModel.countDocuments(filter),
    ]);

    const totalPages = Math.max(1, Math.ceil(totalItems / query.limit));

    return {
      users: users.map(toAdminUserDto),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages,
      },
    };
  }

  async getUserById(actor: AuthContext, rawUserId: string): Promise<AdminUserDto> {
    const userId = assertValidObjectId(rawUserId);
    const user = await UserModel.findById(userId).lean();
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }
    if (actor.role !== 'super_admin' && user.role === 'member') {
      throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can view member records.');
    }
    return toAdminUserDto(user);
  }

  async createUser(
    actor: AuthContext,
    input: CreateAdminUserInput,
    ctx: RequestMetaContext,
  ): Promise<AdminUserDto> {
    if (actor.role !== 'super_admin') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only a super_admin can create accounts through this endpoint.',
      );
    }

    const normalizedEmail = normalizeEmail(input.email);
    const existing = await UserModel.findOne({ email: normalizedEmail }).select('_id').lean();
    if (existing) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
    }

    const passwordHash = await hashPassword(input.password);
    const emailVerified = input.emailVerified ?? input.accountStatus === 'active';

    let created: IUser;
    try {
      const doc = await UserModel.create({
        name: input.name.trim(),
        email: normalizedEmail,
        passwordHash,
        role: input.role,
        accountStatus: input.accountStatus,
        emailVerified,
        fitnessLevel: input.fitnessLevel,
        preferredEnvironment: input.preferredEnvironment,
        weeklyGoalSessions: input.weeklyGoalSessions,
      });
      created = doc.toObject();
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'EMAIL_ALREADY_EXISTS',
          'An account with this email already exists.',
        );
      }
      throw err;
    }

    await this.auditService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_USER_CREATED',
      targetType: 'User',
      targetId: created._id.toString(),
      metadata: {
        createdRole: created.role,
        accountStatus: created.accountStatus,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return toAdminUserDto(created);
  }

  private assertCanModifyTarget(actor: AuthContext, target: IUser, changingRole: boolean): void {
    if (actor.role === 'admin') {
      throw new AppError(
        403,
        'FORBIDDEN',
        target.role === 'member'
          ? 'Only a super_admin can modify or change status of member accounts.'
          : 'Administrators cannot modify admin or super_admin accounts.',
      );
    }

    if (changingRole && target._id.toString() === actor.userId) {
      throw new AppError(
        403,
        'SELF_ACTION_FORBIDDEN',
        'Administrators cannot modify their own role.',
      );
    }

    if (changingRole && target.role === 'super_admin') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Super-admin role cannot be altered through HTTP endpoints.',
      );
    }
  }

  async updateUser(
    actor: AuthContext,
    rawUserId: string,
    input: UpdateAdminUserInput,
    ctx: RequestMetaContext,
  ): Promise<AdminUserDto> {
    const targetId = assertValidObjectId(rawUserId);
    const target = await UserModel.findById(targetId).lean();
    if (!target) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const roleChanging = input.role !== undefined && input.role !== target.role;
    this.assertCanModifyTarget(actor, target, input.role !== undefined);

    const setFields: Record<string, unknown> = {};
    if (input.name !== undefined) setFields.name = input.name.trim();
    if (input.fitnessLevel !== undefined) setFields.fitnessLevel = input.fitnessLevel;
    if (input.preferredEnvironment !== undefined) {
      setFields.preferredEnvironment = input.preferredEnvironment;
    }
    if (input.weeklyGoalSessions !== undefined) {
      setFields.weeklyGoalSessions = input.weeklyGoalSessions;
    }
    if (input.role !== undefined) setFields.role = input.role;

    const updateQuery: Record<string, unknown> = { $set: setFields };
    if (roleChanging) {
      updateQuery.$inc = { tokenVersion: 1 };
    }

    const updated = await UserModel.findByIdAndUpdate(targetId, updateQuery, {
      returnDocument: 'after',
      runValidators: true,
    }).lean();

    if (!updated) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    if (roleChanging) {
      const now = new Date();
      await this.sessionRepo.revokeAllForUser(targetId, now);
      await this.recoveryRepo.deleteByUserId(targetId);
    }

    await this.auditService.record({
      actorUserId: actor.userId,
      action: roleChanging ? 'ADMIN_USER_ROLE_UPDATED' : 'ADMIN_USER_UPDATED',
      targetType: 'User',
      targetId: targetId.toString(),
      metadata: {
        updatedFields: Object.keys(setFields),
        ...(roleChanging ? { previousRole: target.role, newRole: updated.role } : {}),
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return toAdminUserDto(updated);
  }

  async updateUserStatus(
    actor: AuthContext,
    rawUserId: string,
    input: UpdateAdminUserStatusInput,
    ctx: RequestMetaContext,
  ): Promise<AdminUserDto> {
    const targetId = assertValidObjectId(rawUserId);
    const target = await UserModel.findById(targetId).lean();
    if (!target) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    this.assertCanModifyTarget(actor, target, false);

    if (target.role === 'super_admin' && input.accountStatus === 'suspended') {
      const activeSuperAdmins = await UserModel.countDocuments({
        role: 'super_admin',
        accountStatus: 'active',
      });
      if (activeSuperAdmins <= 1) {
        throw new AppError(
          409,
          'LAST_SUPER_ADMIN_PROTECTED',
          'Cannot suspend the last active super_admin account.',
        );
      }
    }

    if (target._id.toString() === actor.userId) {
      throw new AppError(
        403,
        'SELF_ACTION_FORBIDDEN',
        'Administrators cannot modify their own account status.',
      );
    }

    const now = new Date();
    const updateQuery: Record<string, unknown> = {
      $set: { accountStatus: input.accountStatus },
    };
    if (input.accountStatus === 'suspended') {
      updateQuery.$inc = { tokenVersion: 1 };
    }

    const updated = await UserModel.findByIdAndUpdate(targetId, updateQuery, {
      returnDocument: 'after',
      runValidators: true,
    }).lean();

    if (!updated) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    if (input.accountStatus === 'suspended') {
      await this.sessionRepo.revokeAllForUser(targetId, now);
      await this.recoveryRepo.deleteByUserId(targetId);
    }

    await this.auditService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_USER_STATUS_UPDATED',
      targetType: 'User',
      targetId: targetId.toString(),
      metadata: {
        previousStatus: target.accountStatus,
        newStatus: updated.accountStatus,
        targetRole: updated.role,
        ...(input.reason ? { reason: input.reason } : {}),
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return toAdminUserDto(updated);
  }

  async deleteUser(
    actor: AuthContext,
    rawUserId: string,
    ctx: RequestMetaContext,
  ): Promise<{ deleted: true; id: string }> {
    if (actor.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can delete user accounts.');
    }

    const targetId = assertValidObjectId(rawUserId);
    const target = await UserModel.findById(targetId).lean();
    if (!target) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    if (target.role === 'super_admin') {
      const superAdminCount = await UserModel.countDocuments({
        role: 'super_admin',
        accountStatus: 'active',
      });
      if (superAdminCount <= 1) {
        throw new AppError(
          409,
          'LAST_SUPER_ADMIN_PROTECTED',
          'Cannot delete the last active super_admin account.',
        );
      }
      throw new AppError(
        403,
        'FORBIDDEN',
        'Super-admin accounts cannot be deleted through HTTP endpoints.',
      );
    }

    if (target._id.toString() === actor.userId) {
      throw new AppError(
        403,
        'SELF_ACTION_FORBIDDEN',
        'Administrators cannot delete their own account.',
      );
    }

    const now = new Date();
    await this.sessionRepo.revokeAllForUser(targetId, now);
    await this.recoveryRepo.deleteByUserId(targetId);
    await UserModel.deleteOne({ _id: targetId });

    await this.auditService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_USER_DELETED',
      targetType: 'User',
      targetId: targetId.toString(),
      metadata: {
        deletedRole: target.role,
        previousStatus: target.accountStatus,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return { deleted: true, id: targetId.toString() };
  }

  async listAuditLogs(
    actor: AuthContext,
    query: ListAdminAuditLogsQuery,
  ): Promise<AdminAuditLogListResult> {
    const filter: Record<string, unknown> = {};
    if (query.action) {
      filter.action = query.action;
    }
    if (query.targetType) {
      filter.targetType = query.targetType;
    }
    if (query.actorUserId) {
      filter.actorUserId = new Types.ObjectId(query.actorUserId);
    }
    if (actor.role !== 'super_admin') {
      const restrictedActions = [
        'USER_PROFILE_UPDATED',
        'USER_EMAIL_CHANGE_REQUESTED',
        'USER_EMAIL_CHANGED',
        'USER_ACCOUNT_DELETED',
        'USER_ACCOUNT_DELETION_FAILED',
        'USER_ACCOUNT_DELETION_BLOCKED',
      ];
      const operatorIds = await UserModel.find({
        role: { $in: ['admin' as const, 'super_admin' as const] },
      }).distinct('_id');

      if (query.actorUserId) {
        const isOperator = operatorIds.some((id) => id.toString() === query.actorUserId);
        if (!isOperator) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'Regular administrators cannot access member audit logs.',
          );
        }
      } else {
        filter.actorUserId = { $in: operatorIds };
      }

      filter['metadata.targetRole'] = { $ne: 'member' };
      filter['metadata.role'] = { $ne: 'member' };
      filter['metadata.createdRole'] = { $ne: 'member' };
      filter['metadata.deletedRole'] = { $ne: 'member' };
      if (query.action) {
        if (restrictedActions.includes(query.action)) {
          return {
            auditLogs: [],
            pagination: { page: query.page, limit: query.limit, totalItems: 0, totalPages: 1 },
          };
        }
      } else {
        filter.action = { $nin: restrictedActions };
      }
    }

    const skip = (query.page - 1) * query.limit;
    const [logs, totalItems] = await Promise.all([
      AuditLogModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
      AuditLogModel.countDocuments(filter),
    ]);

    const totalPages = Math.max(1, Math.ceil(totalItems / query.limit));

    return {
      auditLogs: logs.map(toAdminAuditLogDto),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages,
      },
    };
  }
}
