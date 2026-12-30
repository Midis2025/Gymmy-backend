import { Types, type ClientSession } from 'mongoose';
import { SessionModel, type ISession } from '@/models/session.model';

export interface CreateSessionInput {
  sessionId?: Types.ObjectId;
  userId: Types.ObjectId;
  refreshTokenHash: string;
  familyId: string;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
}

export class SessionRepository {
  async create(input: CreateSessionInput): Promise<ISession> {
    const doc = await SessionModel.create({
      ...(input.sessionId ? { _id: input.sessionId } : {}),
      userId: input.userId,
      refreshTokenHash: input.refreshTokenHash,
      familyId: input.familyId,
      rotationStatus: 'active',
      expiresAt: input.expiresAt,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
    return doc.toObject();
  }

  async claimActiveForRotation(
    refreshTokenHash: string,
    replacedBySessionId: Types.ObjectId,
    now: Date,
    rotationLeaseExpiresAt: Date,
    rotationIdempotencyKeyHash: string | null = null,
  ): Promise<ISession | null> {
    return SessionModel.findOneAndUpdate(
      {
        refreshTokenHash,
        rotationStatus: 'active',
        revokedAt: null,
        expiresAt: { $gt: now },
      },
      {
        $set: {
          rotationStatus: 'rotating',
          rotationStartedAt: now,
          rotationLeaseExpiresAt,
          rotationIdempotencyKeyHash,
          revokedAt: now,
          replacedBySessionId,
        },
      },
      { returnDocument: 'before' },
    ).lean();
  }

  async claimStaleRotationForRecovery(
    sessionId: Types.ObjectId,
    replacedBySessionId: Types.ObjectId | null,
    now: Date,
    nextLeaseExpiresAt: Date,
  ): Promise<ISession | null> {
    return SessionModel.findOneAndUpdate(
      {
        _id: sessionId,
        rotationStatus: 'rotating',
        replacedBySessionId,
        $or: [{ rotationLeaseExpiresAt: { $lte: now } }, { rotationLeaseExpiresAt: null }],
      },
      {
        $set: {
          rotationStartedAt: now,
          rotationLeaseExpiresAt: nextLeaseExpiresAt,
        },
      },
      { returnDocument: 'before' },
    )
      .select('+rotationIdempotencyKeyHash')
      .lean();
  }

  async rebindStaleRotationForRetry(
    sessionId: Types.ObjectId,
    previousReplacedBySessionId: Types.ObjectId | null,
    nextReplacedBySessionId: Types.ObjectId,
    now: Date,
    nextLeaseExpiresAt: Date,
    nextIdempotencyKeyHash: string | null,
  ): Promise<ISession | null> {
    return SessionModel.findOneAndUpdate(
      {
        _id: sessionId,
        rotationStatus: 'rotating',
        replacedBySessionId: previousReplacedBySessionId,
      },
      {
        $set: {
          rotationStartedAt: now,
          rotationLeaseExpiresAt: nextLeaseExpiresAt,
          rotationIdempotencyKeyHash: nextIdempotencyKeyHash,
          revokedAt: now,
          replacedBySessionId: nextReplacedBySessionId,
        },
      },
      { returnDocument: 'after' },
    ).lean();
  }

  async completeRotation(
    sessionId: Types.ObjectId,
    replacedBySessionId: Types.ObjectId,
  ): Promise<boolean> {
    const result = await SessionModel.updateOne(
      {
        _id: sessionId,
        rotationStatus: 'rotating',
        replacedBySessionId,
      },
      {
        $set: {
          rotationStatus: 'rotated',
          rotationLeaseExpiresAt: null,
        },
      },
    );
    return result.modifiedCount === 1;
  }

  async rollbackClaim(
    sessionId: Types.ObjectId,
    replacedBySessionId: Types.ObjectId | null,
  ): Promise<void> {
    await SessionModel.updateOne(
      {
        _id: sessionId,
        rotationStatus: 'rotating',
        replacedBySessionId,
      },
      {
        $set: {
          rotationStatus: 'active',
          revokedAt: null,
          replacedBySessionId: null,
          rotationStartedAt: null,
          rotationLeaseExpiresAt: null,
          rotationIdempotencyKeyHash: null,
        },
      },
    );
  }

  async findByRefreshTokenHash(refreshTokenHash: string): Promise<ISession | null> {
    return SessionModel.findOne({ refreshTokenHash }).select('+rotationIdempotencyKeyHash').lean();
  }

  async findById(sessionId: string | Types.ObjectId): Promise<ISession | null> {
    if (!Types.ObjectId.isValid(sessionId)) {
      return null;
    }
    return SessionModel.findById(sessionId).lean();
  }

  async findByIdWithHash(sessionId: string | Types.ObjectId): Promise<ISession | null> {
    if (!Types.ObjectId.isValid(sessionId)) {
      return null;
    }
    return SessionModel.findById(sessionId).select('+refreshTokenHash').lean();
  }

  async findActiveById(
    sessionId: string | Types.ObjectId,
    userId: string | Types.ObjectId,
    now: Date,
  ): Promise<ISession | null> {
    if (!Types.ObjectId.isValid(sessionId) || !Types.ObjectId.isValid(userId)) {
      return null;
    }
    return SessionModel.findOne({
      _id: sessionId,
      userId,
      rotationStatus: 'active',
      revokedAt: null,
      expiresAt: { $gt: now },
    }).lean();
  }

  async revokeOrphanedSessionById(sessionId: Types.ObjectId, now: Date): Promise<ISession | null> {
    return SessionModel.findOneAndUpdate(
      {
        _id: sessionId,
        rotationStatus: 'active',
        revokedAt: null,
      },
      {
        $set: {
          rotationStatus: 'revoked',
          revokedAt: now,
          rotationLeaseExpiresAt: null,
        },
      },
      { returnDocument: 'after' },
    ).lean();
  }

  async revokeByRefreshTokenHash(refreshTokenHash: string, now: Date): Promise<ISession | null> {
    return SessionModel.findOneAndUpdate(
      {
        refreshTokenHash,
        revokedAt: null,
      },
      {
        $set: {
          rotationStatus: 'revoked',
          revokedAt: now,
          rotationLeaseExpiresAt: null,
        },
      },
      { returnDocument: 'before' },
    ).lean();
  }

  async revokeFamily(familyId: string, now: Date): Promise<number> {
    const result = await SessionModel.updateMany(
      {
        familyId,
        rotationStatus: { $in: ['active', 'rotating'] },
      },
      {
        $set: {
          rotationStatus: 'revoked',
          revokedAt: now,
          rotationLeaseExpiresAt: null,
        },
      },
    );
    return result.modifiedCount;
  }

  async listActiveByUserId(userId: string | Types.ObjectId, now: Date): Promise<ISession[]> {
    if (!Types.ObjectId.isValid(userId)) {
      return [];
    }
    return SessionModel.find({
      userId,
      rotationStatus: 'active',
      revokedAt: null,
      expiresAt: { $gt: now },
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
  }

  async revokeByIdForUser(
    sessionId: string | Types.ObjectId,
    userId: string | Types.ObjectId,
    now: Date,
  ): Promise<{ state: 'revoked' | 'already_revoked_or_expired' | 'not_found' }> {
    if (!Types.ObjectId.isValid(sessionId) || !Types.ObjectId.isValid(userId)) {
      return { state: 'not_found' };
    }
    const updated = await SessionModel.findOneAndUpdate(
      {
        _id: sessionId,
        userId,
        rotationStatus: 'active',
        revokedAt: null,
        expiresAt: { $gt: now },
      },
      {
        $set: {
          rotationStatus: 'revoked',
          revokedAt: now,
          rotationLeaseExpiresAt: null,
        },
      },
      { returnDocument: 'after' },
    ).lean();

    if (updated) {
      return { state: 'revoked' };
    }

    const existing = await SessionModel.findOne({ _id: sessionId, userId }).select('_id').lean();
    if (!existing) {
      return { state: 'not_found' };
    }
    return { state: 'already_revoked_or_expired' };
  }

  async revokeAllForUser(
    userId: string | Types.ObjectId,
    now: Date,
    session?: ClientSession,
  ): Promise<number> {
    const result = await SessionModel.updateMany(
      {
        userId,
        rotationStatus: { $in: ['active', 'rotating'] },
      },
      {
        $set: {
          rotationStatus: 'revoked',
          revokedAt: now,
          rotationLeaseExpiresAt: null,
        },
      },
      session ? { session } : undefined,
    );
    return result.modifiedCount;
  }
}
