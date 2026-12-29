export type UserRole = 'member' | 'admin' | 'super_admin';
export type AccountStatus = 'active' | 'suspended' | 'pending_verification';
export type FitnessLevel = 'Beginner' | 'Intermediate' | 'Advanced';
export type PreferredEnvironment = 'Gym' | 'Home' | 'Hybrid';
export type InvitationStatus = 'pending' | 'accepting' | 'accepted' | 'revoked' | 'expired';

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
  recentRegistrations?: AdminUserDto[];
  recentActivity: AdminAuditLogDto[];
  unsupportedModules: {
    subscriptions: { available: false; scheduledPhase: string };
    payments: { available: false; scheduledPhase: string };
    trials: { available: false; scheduledPhase: string };
    programs: { available: false; scheduledPhase: string };
    nutrition?: { available: false; scheduledPhase: string };
    pricing?: { available: false; scheduledPhase: string };
  };
}

export interface AdminInvitationDto {
  id: string;
  name: string;
  email: string;
  role: 'admin';
  status: InvitationStatus;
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
  message: string;
  setupPath?: string;
}

export interface SetupStatusDto {
  setupRequired: boolean;
  superAdminExists: boolean;
}

export interface ApiMeta {
  requestId: string;
  timestamp: string;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: Array<{ field?: string; message: string }>;
  };
  meta?: ApiMeta;
}
