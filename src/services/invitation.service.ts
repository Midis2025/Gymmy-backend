import mongoose, { Types } from 'mongoose';
import { hashPassword } from '@/lib/auth/password.utils';
import { generateInvitationToken, hashInvitationToken } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { toUserPublicDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import type {
  AcceptInvitationInput,
  CreateInvitationInput,
  ListInvitationsQuery,
} from '@/lib/validation/invitation.validation';
import { AdminInvitationModel, type IAdminInvitation } from '@/models/admin-invitation.model';
import { UserModel, normalizeEmail, type IUser } from '@/models/user.model';
import { AdminInvitationRepository } from '@/repositories/admin-invitation.repository';
import type {
  AdminInvitationDto,
  AuthContext,
  InvitationDeliveryDto,
  PaginationMeta,
  UserPublicDto,
} from '@/types/api';
import { AuditLogService } from './audit-log.service';
import type { RequestMetaContext } from './auth.service';
import { EmailService } from './email.service';
import { supportsReplicaSetTransactions } from './super-admin-bootstrap.service';

const INVITATION_TTL_MS = 48 * 60 * 60 * 1000;

function toInvitationDto(inv: IAdminInvitation, now: Date): AdminInvitationDto {
  const effectiveStatus = inv.status === 'pending' && inv.expiresAt <= now ? 'expired' : inv.status;
  return {
    id: inv._id.toString(),
    name: inv.name,
    email: inv.email,
    role: inv.role,
    status: effectiveStatus,
    invitedByUserId: inv.invitedByUserId.toString(),
    acceptedUserId: inv.acceptedUserId ? inv.acceptedUserId.toString() : null,
    expiresAt: inv.expiresAt.toISOString(),
    acceptedAt: inv.acceptedAt ? inv.acceptedAt.toISOString() : null,
    lastSentAt: inv.lastSentAt.toISOString(),
    resendCount: inv.resendCount,
    createdAt: inv.createdAt.toISOString(),
  };
}

export class InvitationService {
  constructor(
    private readonly env: AppEnv,
    private readonly invitationRepo = new AdminInvitationRepository(),
    private readonly auditService = new AuditLogService(),
    private readonly emailService = new EmailService(env),
  ) {}

  async listInvitations(query: ListInvitationsQuery): Promise<{
    invitations: AdminInvitationDto[];
    pagination: PaginationMeta;
  }> {
    const now = new Date();
    const filter: Record<string, unknown> = {};
    if (query.status === 'expired') {
      filter.status = 'pending';
      filter.expiresAt = { $lte: now };
    } else if (query.status === 'pending') {
      filter.status = 'pending';
      filter.expiresAt = { $gt: now };
    } else if (query.status) {
      filter.status = query.status;
    }

    const skip = (query.page - 1) * query.limit;
    const [items, totalItems] = await Promise.all([
      AdminInvitationModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean(),
      AdminInvitationModel.countDocuments(filter),
    ]);

    return {
      invitations: items.map((inv) => toInvitationDto(inv, now)),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / query.limit)),
      },
    };
  }

  async createInvitation(
    actor: AuthContext,
    input: CreateInvitationInput,
    ctx: RequestMetaContext,
  ): Promise<{ invitation: AdminInvitationDto; delivery: InvitationDeliveryDto }> {
    if (actor.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can invite administrators.');
    }

    const now = new Date();
    const normalizedEmail = normalizeEmail(input.email);

    const existingUser = await UserModel.findOne({ email: normalizedEmail }).select('_id').lean();
    if (existingUser) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
    }

    const existingInvite = await this.invitationRepo.findPendingByEmail(normalizedEmail, now);
    if (existingInvite) {
      throw new AppError(
        409,
        'INVITATION_ALREADY_EXISTS',
        'A pending invitation already exists for this email. Use resend instead.',
      );
    }

    const rawToken = generateInvitationToken();
    const tokenHash = hashInvitationToken(rawToken, this.env.REFRESH_TOKEN_SECRET);
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

    const created = await this.invitationRepo.create({
      name: input.name.trim(),
      email: normalizedEmail,
      tokenHash,
      invitedByUserId: actor.userId,
      expiresAt,
      now,
    });

    const delivery = await this.emailService.sendAdminInvitation({
      toEmail: normalizedEmail,
      toName: created.name,
      invitedByName: actor.user.name,
      rawToken,
      expiresAt,
    });

    await this.auditService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_INVITATION_CREATED',
      targetType: 'AdminInvitation',
      targetId: created._id.toString(),
      metadata: {
        invitedRole: 'admin',
        deliveryChannel: delivery.channel,
        deliverySent: delivery.sent,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return {
      invitation: toInvitationDto(created, now),
      delivery,
    };
  }

  async resendInvitation(
    actor: AuthContext,
    invitationId: string,
    ctx: RequestMetaContext,
  ): Promise<{ invitation: AdminInvitationDto; delivery: InvitationDeliveryDto }> {
    if (actor.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only a super_admin can resend invitations.');
    }

    if (!Types.ObjectId.isValid(invitationId)) {
      throw new AppError(400, 'INVALID_INVITATION_ID', 'Invalid invitation identifier.');
    }

    const existing = await this.invitationRepo.findById(invitationId);
    if (!existing) {
      throw new AppError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    }

    if (existing.status !== 'pending') {
      throw new AppError(409, 'INVITATION_NOT_PENDING', 'Only pending invitations can be resent.');
    }

    const now = new Date();
    const rawToken = generateInvitationToken();
    const nextTokenHash = hashInvitationToken(rawToken, this.env.REFRESH_TOKEN_SECRET);
    const nextExpiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

    const updated = await this.invitationRepo.rotateForResend(
      existing._id,
      nextTokenHash,
      nextExpiresAt,
      now,
    );
    if (!updated) {
      throw new AppError(409, 'INVITATION_NOT_PENDING', 'Invitation is no longer pending.');
    }

    const delivery = await this.emailService.sendAdminInvitation({
      toEmail: updated.email,
      toName: updated.name,
      invitedByName: actor.user.name,
      rawToken,
      expiresAt: nextExpiresAt,
    });

    await this.auditService.record({
      actorUserId: actor.userId,
      action: 'ADMIN_INVITATION_RESENT',
      targetType: 'AdminInvitation',
      targetId: updated._id.toString(),
      metadata: {
        resendCount: updated.resendCount,
        deliveryChannel: delivery.channel,
        deliverySent: delivery.sent,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    return {
      invitation: toInvitationDto(updated, now),
      delivery,
    };
  }

  async acceptInvitation(
    input: AcceptInvitationInput,
    ctx: RequestMetaContext,
  ): Promise<{ user: UserPublicDto; userDoc: IUser }> {
    const now = new Date();
    const tokenHash = hashInvitationToken(input.token, this.env.REFRESH_TOKEN_SECRET);

    const existing = await this.invitationRepo.findByTokenHash(tokenHash);
    if (!existing) {
      throw new AppError(400, 'INVALID_INVITATION_TOKEN', 'Invitation token is invalid.');
    }

    if (existing.status === 'accepted' || existing.status === 'revoked') {
      throw new AppError(
        409,
        'INVITATION_ALREADY_USED',
        'This invitation has already been used or revoked.',
      );
    }

    if (existing.expiresAt <= now) {
      throw new AppError(410, 'INVITATION_EXPIRED', 'This invitation has expired.');
    }

    const existingUser = await UserModel.findOne({ email: existing.email }).select('_id').lean();
    if (existingUser) {
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
    }

    const passwordHash = await hashPassword(input.password);
    const useTransaction = await supportsReplicaSetTransactions();

    if (useTransaction) {
      const dbSession = await mongoose.startSession();
      let createdUser: IUser | null = null;
      try {
        await dbSession.withTransaction(async () => {
          const claimed = await this.invitationRepo.claimPendingByTokenHash(
            tokenHash,
            now,
            dbSession,
          );
          if (!claimed) {
            throw new AppError(
              409,
              'INVITATION_ALREADY_USED',
              'This invitation is no longer available.',
            );
          }

          const doc = new UserModel({
            name: claimed.name,
            email: claimed.email,
            passwordHash,
            role: 'admin',
            accountStatus: 'active',
            emailVerified: true,
            emailVerifiedAt: now,
            passwordChangedAt: now,
            tokenVersion: 0,
          });
          await doc.save({ session: dbSession });

          const finalized = await this.invitationRepo.finalizeAccepted(
            claimed._id,
            doc._id,
            now,
            dbSession,
          );
          if (!finalized) {
            throw new AppError(
              409,
              'INVITATION_ALREADY_USED',
              'Failed to consume administrator invitation.',
            );
          }

          await this.auditService.recordStrict(
            {
              actorUserId: doc._id,
              action: 'ADMIN_INVITATION_ACCEPTED',
              targetType: 'AdminInvitation',
              targetId: claimed._id.toString(),
              metadata: {
                role: 'admin',
                invitedByUserId: claimed.invitedByUserId.toString(),
              },
              ipAddress: ctx.ipAddress,
              userAgent: ctx.userAgent,
            },
            dbSession,
          );

          createdUser = doc.toObject();
        });
      } finally {
        await dbSession.endSession();
      }

      if (!createdUser) {
        throw new AppError(500, 'INVITATION_ACCEPT_FAILED', 'Failed to accept invitation.');
      }

      return {
        user: toUserPublicDto(createdUser),
        userDoc: createdUser,
      };
    }

    // Standalone MongoDB atomic claim + compensating rollback
    const claimed = await this.invitationRepo.claimPendingByTokenHash(tokenHash, now);
    if (!claimed) {
      throw new AppError(
        409,
        'INVITATION_ALREADY_USED',
        'This invitation has already been used or expired.',
      );
    }

    let createdDoc;
    try {
      createdDoc = await UserModel.create({
        name: claimed.name,
        email: claimed.email,
        passwordHash,
        role: 'admin',
        accountStatus: 'active',
        emailVerified: true,
        emailVerifiedAt: now,
        passwordChangedAt: now,
        tokenVersion: 0,
      });
    } catch (err) {
      await this.invitationRepo.rollbackAccepting(claimed._id).catch(() => undefined);
      throw err;
    }

    await this.invitationRepo.finalizeAccepted(claimed._id, createdDoc._id, now);
    await this.auditService.record({
      actorUserId: createdDoc._id,
      action: 'ADMIN_INVITATION_ACCEPTED',
      targetType: 'AdminInvitation',
      targetId: claimed._id.toString(),
      metadata: {
        role: 'admin',
        invitedByUserId: claimed.invitedByUserId.toString(),
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    const userObj = createdDoc.toObject();
    return {
      user: toUserPublicDto(userObj),
      userDoc: userObj,
    };
  }
}
