import type { ClientSession, Types } from 'mongoose';
import type { Logger } from 'pino';
import { AuditLogModel, sanitizeAuditMetadata } from '@/models/audit-log.model';

export interface AuditEventInput {
  actorUserId: Types.ObjectId | string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export class AuditLogService {
  constructor(private readonly logger?: Logger) {}

  async recordStrict(event: AuditEventInput, session?: ClientSession): Promise<void> {
    const sanitizedMetadata = event.metadata ? sanitizeAuditMetadata(event.metadata) : {};
    await AuditLogModel.create(
      [
        {
          actorUserId: event.actorUserId,
          action: event.action,
          targetType: event.targetType,
          targetId: event.targetId ?? null,
          metadata: sanitizedMetadata,
          ipAddress: event.ipAddress ?? null,
          userAgent: event.userAgent ?? null,
        },
      ],
      session ? { session } : undefined,
    );
  }

  async record(event: AuditEventInput): Promise<void> {
    try {
      await this.recordStrict(event);
    } catch (err) {
      this.logger?.error(
        {
          action: event.action,
          targetType: event.targetType,
          errorName: err instanceof Error ? err.name : 'AuditLogError',
        },
        'Failed to persist audit log event',
      );
    }
  }
}
