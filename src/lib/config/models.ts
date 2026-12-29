import { AdminInvitationModel } from '@/models/admin-invitation.model';
import { AuditLogModel } from '@/models/audit-log.model';
import { RateLimitModel } from '@/models/rate-limit.model';
import { RefreshRecoveryModel } from '@/models/refresh-recovery.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';

export const registeredModels = {
  User: UserModel,
  Session: SessionModel,
  RefreshRecovery: RefreshRecoveryModel,
  AuditLog: AuditLogModel,
} as const;

export {
  AdminInvitationModel,
  AuditLogModel,
  RateLimitModel,
  RefreshRecoveryModel,
  SessionModel,
  UserModel,
};

/**
 * Synchronizes Mongoose schema indexes across all Phase 1 core collections.
 */
export async function ensureCoreIndexes(): Promise<void> {
  await Promise.all([
    UserModel.syncIndexes(),
    SessionModel.syncIndexes(),
    RefreshRecoveryModel.syncIndexes(),
    AuditLogModel.syncIndexes(),
    AdminInvitationModel.syncIndexes(),
    RateLimitModel.syncIndexes(),
  ]);
}
