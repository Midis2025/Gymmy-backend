import type { ClientSession, Types } from 'mongoose';
import { AdminInvitationModel, type IAdminInvitation } from '@/models/admin-invitation.model';

export interface CreateInvitationRecordInput {
  name: string;
  email: string;
  tokenHash: string;
  invitedByUserId: Types.ObjectId | string;
  expiresAt: Date;
  now: Date;
}

export class AdminInvitationRepository {
  async create(input: CreateInvitationRecordInput): Promise<IAdminInvitation> {
    const doc = await AdminInvitationModel.create({
      name: input.name,
      email: input.email,
      role: 'admin',
      tokenHash: input.tokenHash,
      status: 'pending',
      invitedByUserId: input.invitedByUserId,
      expiresAt: input.expiresAt,
      lastSentAt: input.now,
      resendCount: 0,
    });
    return doc.toObject();
  }

  async findPendingByEmail(email: string, now: Date): Promise<IAdminInvitation | null> {
    return AdminInvitationModel.findOne({
      email,
      status: 'pending',
      expiresAt: { $gt: now },
    }).lean();
  }

  async findById(id: string | Types.ObjectId): Promise<IAdminInvitation | null> {
    return AdminInvitationModel.findById(id).lean();
  }

  async findByTokenHash(tokenHash: string): Promise<IAdminInvitation | null> {
    return AdminInvitationModel.findOne({ tokenHash }).select('+tokenHash').lean();
  }

  async claimPendingByTokenHash(
    tokenHash: string,
    now: Date,
    session?: ClientSession,
  ): Promise<IAdminInvitation | null> {
    return AdminInvitationModel.findOneAndUpdate(
      {
        tokenHash,
        status: 'pending',
        expiresAt: { $gt: now },
      },
      {
        $set: {
          status: 'accepting',
        },
      },
      {
        returnDocument: 'before',
        ...(session ? { session } : {}),
      },
    ).lean();
  }

  async finalizeAccepted(
    invitationId: Types.ObjectId,
    acceptedUserId: Types.ObjectId,
    now: Date,
    session?: ClientSession,
  ): Promise<IAdminInvitation | null> {
    return AdminInvitationModel.findOneAndUpdate(
      {
        _id: invitationId,
        status: 'accepting',
      },
      {
        $set: {
          status: 'accepted',
          acceptedUserId,
          acceptedAt: now,
        },
      },
      {
        returnDocument: 'after',
        ...(session ? { session } : {}),
      },
    ).lean();
  }

  async rollbackAccepting(invitationId: Types.ObjectId): Promise<void> {
    await AdminInvitationModel.updateOne(
      { _id: invitationId, status: 'accepting' },
      { $set: { status: 'pending' } },
    );
  }

  async rotateForResend(
    invitationId: Types.ObjectId,
    nextTokenHash: string,
    nextExpiresAt: Date,
    now: Date,
  ): Promise<IAdminInvitation | null> {
    return AdminInvitationModel.findOneAndUpdate(
      {
        _id: invitationId,
        status: 'pending',
      },
      {
        $set: {
          tokenHash: nextTokenHash,
          expiresAt: nextExpiresAt,
          lastSentAt: now,
        },
        $inc: { resendCount: 1 },
      },
      { returnDocument: 'after' },
    ).lean();
  }
}
