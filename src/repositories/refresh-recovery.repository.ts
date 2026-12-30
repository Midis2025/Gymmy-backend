import type { ClientSession, Types } from 'mongoose';
import { RefreshRecoveryModel, type IRefreshRecovery } from '@/models/refresh-recovery.model';

export interface CreateRefreshRecoveryInput {
  userId: Types.ObjectId;
  sourceSessionId: Types.ObjectId;
  targetSessionId: Types.ObjectId;
  familyId: string;
  idempotencyKeyHash: string;
  encryptedCiphertext: string;
  encryptedIv: string;
  encryptedAuthTag: string;
  expiresAt: Date;
}

export class RefreshRecoveryRepository {
  async create(input: CreateRefreshRecoveryInput): Promise<void> {
    await RefreshRecoveryModel.create({
      userId: input.userId,
      sourceSessionId: input.sourceSessionId,
      targetSessionId: input.targetSessionId,
      familyId: input.familyId,
      idempotencyKeyHash: input.idempotencyKeyHash,
      encryptedCiphertext: input.encryptedCiphertext,
      encryptedIv: input.encryptedIv,
      encryptedAuthTag: input.encryptedAuthTag,
      expiresAt: input.expiresAt,
    });
  }

  async findValidBySourceAndKey(
    sourceSessionId: Types.ObjectId,
    idempotencyKeyHash: string,
    now: Date,
  ): Promise<IRefreshRecovery | null> {
    return RefreshRecoveryModel.findOne({
      sourceSessionId,
      idempotencyKeyHash,
      expiresAt: { $gt: now },
    })
      .select('+idempotencyKeyHash +encryptedCiphertext +encryptedIv +encryptedAuthTag')
      .lean();
  }

  async existsAnyForSourceSession(sourceSessionId: Types.ObjectId): Promise<boolean> {
    const doc = await RefreshRecoveryModel.findOne({ sourceSessionId }).select('_id').lean();
    return doc !== null;
  }

  async markRecovered(recoveryId: Types.ObjectId, now: Date): Promise<void> {
    await RefreshRecoveryModel.updateOne(
      { _id: recoveryId },
      {
        $inc: { recoveryCount: 1 },
        $set: { lastRecoveredAt: now },
      },
    );
  }

  async deleteBySourceSessionId(sourceSessionId: Types.ObjectId): Promise<number> {
    const result = await RefreshRecoveryModel.deleteMany({ sourceSessionId });
    return result.deletedCount;
  }

  async deleteByTargetSessionId(targetSessionId: Types.ObjectId): Promise<number> {
    const result = await RefreshRecoveryModel.deleteMany({ targetSessionId });
    return result.deletedCount;
  }

  async deleteByFamilyId(familyId: string): Promise<number> {
    const result = await RefreshRecoveryModel.deleteMany({ familyId });
    return result.deletedCount;
  }

  async deleteByUserId(userId: string | Types.ObjectId, session?: ClientSession): Promise<number> {
    const result = await RefreshRecoveryModel.deleteMany(
      { userId },
      session ? { session } : undefined,
    );
    return result.deletedCount;
  }
}
