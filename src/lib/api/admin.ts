import { apiRequest, setCsrfMemoryToken } from './client';
import type {
  AccountStatus,
  AdminAuditLogDto,
  AdminInvitationDto,
  AdminOverviewDto,
  AdminUserDto,
  FitnessLevel,
  InvitationDeliveryDto,
  InvitationStatus,
  PaginationMeta,
  PreferredEnvironment,
  SetupStatusDto,
  UserPublicDto,
  UserRole,
} from './types';

export interface LoginResponse {
  user: UserPublicDto;
  csrfToken: string;
}

export async function getSetupStatusApi(signal?: AbortSignal): Promise<SetupStatusDto> {
  return apiRequest<SetupStatusDto>('/api/v1/auth/setup-status', {
    method: 'GET',
    skipRefresh: true,
    signal,
  });
}

export async function initialSetupApi(input: {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}): Promise<LoginResponse> {
  const data = await apiRequest<LoginResponse>('/api/v1/auth/initial-setup', {
    method: 'POST',
    body: input,
    skipRefresh: true,
  });
  setCsrfMemoryToken(data.csrfToken);
  return data;
}

export async function loginApi(input: {
  email: string;
  password: string;
  rememberMe: boolean;
}): Promise<LoginResponse> {
  const data = await apiRequest<LoginResponse>('/api/v1/auth/login', {
    method: 'POST',
    body: input,
    skipRefresh: true,
  });
  setCsrfMemoryToken(data.csrfToken);
  return data;
}

export async function getMeApi(signal?: AbortSignal): Promise<{ user: UserPublicDto }> {
  return apiRequest<{ user: UserPublicDto }>('/api/v1/auth/me', {
    method: 'GET',
    signal,
  });
}

export async function logoutApi(): Promise<void> {
  try {
    await apiRequest<{ loggedOut: boolean }>('/api/v1/auth/logout', {
      method: 'POST',
      skipRefresh: true,
    });
  } finally {
    setCsrfMemoryToken(null);
  }
}

export async function logoutAllApi(): Promise<void> {
  try {
    await apiRequest<{ loggedOutAll: boolean }>('/api/v1/auth/logout-all', {
      method: 'POST',
    });
  } finally {
    setCsrfMemoryToken(null);
  }
}

export async function changePasswordApi(input: {
  currentPassword: string;
  newPassword: string;
  confirmNewPassword: string;
}): Promise<LoginResponse> {
  const data = await apiRequest<LoginResponse>('/api/v1/auth/change-password', {
    method: 'POST',
    body: input,
  });
  setCsrfMemoryToken(data.csrfToken);
  return data;
}

export async function verifyEmailApi(input: {
  token: string;
}): Promise<{ verified: true; message: string }> {
  return apiRequest<{ verified: true; message: string }>('/api/v1/auth/verify-email', {
    method: 'POST',
    body: input,
    skipRefresh: true,
  });
}

export async function resendVerificationApi(input: {
  email: string;
}): Promise<{ accepted: true; message: string }> {
  return apiRequest<{ accepted: true; message: string }>('/api/v1/auth/resend-verification', {
    method: 'POST',
    body: input,
    skipRefresh: true,
  });
}

export async function forgotPasswordApi(input: {
  email: string;
}): Promise<{ accepted: true; message: string }> {
  return apiRequest<{ accepted: true; message: string }>('/api/v1/auth/forgot-password', {
    method: 'POST',
    body: input,
    skipRefresh: true,
  });
}

export async function resetPasswordApi(input: {
  token: string;
  newPassword: string;
  confirmNewPassword: string;
}): Promise<{ reset: true; message: string }> {
  return apiRequest<{ reset: true; message: string }>('/api/v1/auth/reset-password', {
    method: 'POST',
    body: input,
    skipRefresh: true,
  });
}

export async function updateOwnProfileApi(input: {
  name?: string;
  fitnessLevel?: FitnessLevel;
  preferredEnvironment?: PreferredEnvironment;
  weeklyGoalSessions?: number;
}): Promise<{ user: UserPublicDto }> {
  return apiRequest<{ user: UserPublicDto }>('/api/v1/users/profile', {
    method: 'PATCH',
    body: input,
  });
}

export async function getAdminOverviewApi(signal?: AbortSignal): Promise<AdminOverviewDto> {
  return apiRequest<AdminOverviewDto>('/api/v1/admin/overview', {
    method: 'GET',
    signal,
  });
}

export interface ListUsersParams {
  page?: number;
  limit?: number;
  search?: string;
  role?: UserRole | '';
  status?: AccountStatus | '';
  sortBy?: 'createdAt' | 'name' | 'email';
  sortOrder?: 'asc' | 'desc';
}

export async function listAdminUsersApi(
  params: ListUsersParams,
  signal?: AbortSignal,
): Promise<{ users: AdminUserDto[]; pagination: PaginationMeta }> {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.search && params.search.trim().length > 0) qs.set('search', params.search.trim());
  if (params.role) qs.set('role', params.role);
  if (params.status) qs.set('status', params.status);
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortOrder) qs.set('sortOrder', params.sortOrder);

  const queryString = qs.toString();
  const path = queryString ? `/api/v1/admin/users?${queryString}` : '/api/v1/admin/users';
  return apiRequest<{ users: AdminUserDto[]; pagination: PaginationMeta }>(path, {
    method: 'GET',
    signal,
  });
}

export async function getAdminUserDetailApi(
  userId: string,
  signal?: AbortSignal,
): Promise<{ user: AdminUserDto }> {
  return apiRequest<{ user: AdminUserDto }>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, {
    method: 'GET',
    signal,
  });
}

export async function createAdminUserApi(input: {
  name: string;
  email: string;
  password: string;
  role: 'member' | 'admin';
  accountStatus: 'active' | 'pending_verification';
}): Promise<{ user: AdminUserDto }> {
  return apiRequest<{ user: AdminUserDto }>('/api/v1/admin/users', {
    method: 'POST',
    body: input,
  });
}

export async function updateAdminUserApi(
  userId: string,
  input: {
    name?: string;
    role?: 'member' | 'admin';
    fitnessLevel?: FitnessLevel;
    preferredEnvironment?: PreferredEnvironment;
    weeklyGoalSessions?: number;
  },
): Promise<{ user: AdminUserDto }> {
  return apiRequest<{ user: AdminUserDto }>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: input,
  });
}

export async function updateAdminUserStatusApi(
  userId: string,
  input: { accountStatus: 'active' | 'suspended'; reason?: string },
): Promise<{ user: AdminUserDto }> {
  return apiRequest<{ user: AdminUserDto }>(
    `/api/v1/admin/users/${encodeURIComponent(userId)}/status`,
    {
      method: 'PATCH',
      body: input,
    },
  );
}

export async function deleteAdminUserApi(userId: string): Promise<{ deleted: true; id: string }> {
  return apiRequest<{ deleted: true; id: string }>(
    `/api/v1/admin/users/${encodeURIComponent(userId)}`,
    { method: 'DELETE' },
  );
}

export interface ListAuditLogsParams {
  page?: number;
  limit?: number;
  action?: string;
  targetType?: string;
  actorUserId?: string;
}

export async function listAdminAuditLogsApi(
  params: ListAuditLogsParams,
  signal?: AbortSignal,
): Promise<{ auditLogs: AdminAuditLogDto[]; pagination: PaginationMeta }> {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.action && params.action.trim().length > 0) qs.set('action', params.action.trim());
  if (params.targetType && params.targetType.trim().length > 0) {
    qs.set('targetType', params.targetType.trim());
  }
  if (params.actorUserId && params.actorUserId.trim().length > 0) {
    qs.set('actorUserId', params.actorUserId.trim());
  }

  const queryString = qs.toString();
  const path = queryString ? `/api/v1/admin/audit-logs?${queryString}` : '/api/v1/admin/audit-logs';
  return apiRequest<{ auditLogs: AdminAuditLogDto[]; pagination: PaginationMeta }>(path, {
    method: 'GET',
    signal,
  });
}

export async function listAdminInvitationsApi(
  params: { page?: number; limit?: number; status?: InvitationStatus | '' },
  signal?: AbortSignal,
): Promise<{ invitations: AdminInvitationDto[]; pagination: PaginationMeta }> {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.status) qs.set('status', params.status);

  const queryString = qs.toString();
  const path = queryString
    ? `/api/v1/admin/invitations?${queryString}`
    : '/api/v1/admin/invitations';
  return apiRequest<{ invitations: AdminInvitationDto[]; pagination: PaginationMeta }>(path, {
    method: 'GET',
    signal,
  });
}

export async function createAdminInvitationApi(input: {
  name: string;
  email: string;
}): Promise<{ invitation: AdminInvitationDto; delivery: InvitationDeliveryDto }> {
  return apiRequest<{ invitation: AdminInvitationDto; delivery: InvitationDeliveryDto }>(
    '/api/v1/admin/invitations',
    {
      method: 'POST',
      body: input,
    },
  );
}

export async function resendAdminInvitationApi(
  invitationId: string,
): Promise<{ invitation: AdminInvitationDto; delivery: InvitationDeliveryDto }> {
  return apiRequest<{ invitation: AdminInvitationDto; delivery: InvitationDeliveryDto }>(
    `/api/v1/admin/invitations/${encodeURIComponent(invitationId)}/resend`,
    {
      method: 'POST',
    },
  );
}

export async function acceptAdminInvitationApi(input: {
  token: string;
  password: string;
  confirmPassword: string;
}): Promise<LoginResponse> {
  const data = await apiRequest<LoginResponse>('/api/v1/admin/invitations/accept', {
    method: 'POST',
    body: input,
    skipRefresh: true,
  });
  setCsrfMemoryToken(data.csrfToken);
  return data;
}
