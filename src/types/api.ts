import type { InvitationStatus } from '@/models/admin-invitation.model';
import type {
  AccountStatus,
  FitnessLevel,
  PreferredEnvironment,
  UserRole,
} from '@/models/user.model';

export interface ApiMeta {
  requestId: string;
  timestamp: string;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiErrorResponse {
  success: false;
  error: ApiErrorDetail;
  meta: ApiMeta;
}

export interface UserPublicDto {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  accountStatus: AccountStatus;
  emailVerified: boolean;
  fitnessLevel: FitnessLevel;
  preferredEnvironment: PreferredEnvironment;
  weeklyGoalSessions: number;
  createdAt: string;
}

export interface AdminUserDto extends UserPublicDto {
  passwordChangedAt: string | null;
  updatedAt: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
}

export interface AdminAuditLogDto {
  id: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

export interface AdminOverviewDto {
  metrics: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    pendingVerificationUsers: number;
    activeSessionsCount: number;
    roles: {
      member: number;
      admin: number;
      super_admin: number;
    };
  };
  recentRegistrations: AdminUserDto[];
  recentActivity: AdminAuditLogDto[];
  unsupportedModules: {
    subscriptions: { available: false; scheduledPhase: string };
    payments: { available: false; scheduledPhase: string };
    trials: { available: false; scheduledPhase: string };
    programs: { available: false; scheduledPhase: string };
    nutrition: { available: false; scheduledPhase: string };
    pricing: { available: false; scheduledPhase: string };
  };
}

export interface AdminInvitationDto {
  id: string;
  name: string;
  email: string;
  role: 'admin';
  status: InvitationStatus | 'expired';
  invitedByUserId: string;
  acceptedUserId: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  lastSentAt: string;
  resendCount: number;
  createdAt: string;
}

export interface InvitationDeliveryDto {
  channel: 'resend' | 'local_dev_outbox' | 'unconfigured';
  configured: boolean;
  sent: boolean;
  accepted?: boolean;
  message: string;
  setupPath?: string;
}

export interface EmailDeliveryResult {
  channel: 'resend' | 'local_dev_outbox' | 'unconfigured';
  configured: boolean;
  /** True only when the provider accepted the request (e.g. HTTP 2xx); never implies guaranteed inbox delivery. */
  accepted: boolean;
  /** Alias preserved for UI/API compatibility with InvitationDeliveryDto; mirrors accepted. */
  sent: boolean;
  attempts: number;
  providerMessageId?: string;
  statusCode?: number;
  reason?: string;
  actionPath?: string;
}

export interface SetupStatusDto {
  setupRequired: boolean;
  superAdminExists: boolean;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  role: UserRole;
  user: UserPublicDto;
}
