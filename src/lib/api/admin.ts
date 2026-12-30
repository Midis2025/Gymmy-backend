import { apiRequest, setCsrfMemoryToken } from './client';
import type {
  TestDataDeletionPreviewDto,
  TestDataDeletionResultDto,
  TestDataSummaryDto,
  TestUserDto,
  ExportKind,
  PlatformAnalyticsDto,
  TestDataScope,
  AdminBillingAnalyticsDto,
  AdminMembershipPlanDto,
  AdminPaymentRowDto,
  AdminRefundRowDto,
  AdminSubscriptionRowDto,
  AdminTrialRowDto,
  RefundReason,
  AccountStatus,
  AdminAuditLogDto,
  AdminEnrollmentDto,
  AdminMemberActivityItemDto,
  AdminMemberAnalyticsDto,
  AdminMemberAuditLogDto,
  AdminMemberListItemDto,
  AdminMemberNoteDto,
  AdminMemberProfileDto,
  AdminMemberServiceRecordDto,
  AdminNutritionListItemDto,
  AdminPaymentDto,
  AdminProgramListItemDto,
  AdminSubscriptionDto,
  AdminWorkoutLogDto,
  ContentStatus,
  EnquiryAdminDto,
  EnquiryAnalyticsDto,
  EnquiryPriority,
  EnquiryStatus,
  EnquiryType,
  SubscriptionStatus,
  AdminInvitationDto,
  AdminOverviewDto,
  AdminUserDto,
  FitnessLevel,
  InvitationDeliveryDto,
  InvitationStatus,
  PaginationMeta,
  PreferredEnvironment,
  RuntimeContextDto,
  SetupStatusDto,
  UserPublicDto,
  UserRole,
} from './types';

export interface LoginResponse {
  user: UserPublicDto;
  csrfToken: string;
  restrictedSession?: boolean;
  runtime?: RuntimeContextDto;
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

export async function getMeApi(
  signal?: AbortSignal,
): Promise<{ user: UserPublicDto; runtime?: RuntimeContextDto }> {
  return apiRequest<{ user: UserPublicDto; runtime?: RuntimeContextDto }>('/api/v1/auth/me', {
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

// ---------------------------------------------------------------------------
// Phase 5.7 — Super Admin member management
// ---------------------------------------------------------------------------

export interface ListAdminMembersParams {
  page?: number;
  limit?: number;
  search?: string;
  accountStatus?: AccountStatus | 'all';
  emailVerified?: 'all' | 'verified' | 'pending';
  subscriptionStatus?: SubscriptionStatus | 'none' | 'all';
  planCode?: 'monthly' | 'quarterly' | 'annual' | 'all';
  enrollmentStatus?: string;
  registeredFrom?: string;
  registeredTo?: string;
  sortBy?: 'createdAt' | 'name' | 'email' | 'updatedAt';
  sortOrder?: 'asc' | 'desc';
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    qs.set(key, String(value));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export async function listAdminMembersApi(
  params: ListAdminMembersParams,
  signal?: AbortSignal,
): Promise<{ members: AdminMemberListItemDto[]; pagination: PaginationMeta }> {
  const path = `/api/v1/admin/members${buildQuery({
    page: params.page,
    limit: params.limit,
    search: params.search?.trim(),
    accountStatus: params.accountStatus,
    emailVerified: params.emailVerified,
    subscriptionStatus: params.subscriptionStatus,
    planCode: params.planCode,
    enrollmentStatus: params.enrollmentStatus,
    registeredFrom: params.registeredFrom,
    registeredTo: params.registeredTo,
    sortBy: params.sortBy,
    sortOrder: params.sortOrder,
  })}`;
  return apiRequest<{ members: AdminMemberListItemDto[]; pagination: PaginationMeta }>(path, {
    method: 'GET',
    signal,
  });
}

export async function getAdminMemberAnalyticsApi(
  signal?: AbortSignal,
): Promise<{ analytics: AdminMemberAnalyticsDto }> {
  return apiRequest<{ analytics: AdminMemberAnalyticsDto }>(
    '/api/v1/admin/members/analytics/overview',
    { method: 'GET', signal },
  );
}

const memberBase = (memberId: string) => `/api/v1/admin/members/${encodeURIComponent(memberId)}`;

export async function getAdminMemberProfileApi(
  memberId: string,
  signal?: AbortSignal,
): Promise<{ member: AdminMemberProfileDto }> {
  return apiRequest<{ member: AdminMemberProfileDto }>(memberBase(memberId), {
    method: 'GET',
    signal,
  });
}

export async function updateAdminMemberProfileApi(
  memberId: string,
  input: {
    name?: string;
    fitnessLevel?: FitnessLevel;
    preferredEnvironment?: PreferredEnvironment;
    weeklyGoalSessions?: number;
  },
): Promise<{ member: AdminUserDto }> {
  return apiRequest<{ member: AdminUserDto }>(memberBase(memberId), {
    method: 'PATCH',
    body: input,
  });
}

export interface PagedParams {
  page?: number;
  limit?: number;
}

export async function listAdminMemberEnrollmentsApi(
  memberId: string,
  params: PagedParams = {},
  signal?: AbortSignal,
): Promise<{ enrollments: AdminEnrollmentDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ enrollments: AdminEnrollmentDto[]; pagination: PaginationMeta }>(
    `${memberBase(memberId)}/enrollments${buildQuery({ ...params })}`,
    { method: 'GET', signal },
  );
}

export async function listAdminMemberSubscriptionsApi(
  memberId: string,
  params: PagedParams = {},
  signal?: AbortSignal,
): Promise<{ subscriptions: AdminSubscriptionDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ subscriptions: AdminSubscriptionDto[]; pagination: PaginationMeta }>(
    `${memberBase(memberId)}/subscriptions${buildQuery({ ...params })}`,
    { method: 'GET', signal },
  );
}

export async function listAdminMemberPaymentsApi(
  memberId: string,
  params: PagedParams = {},
  signal?: AbortSignal,
): Promise<{ payments: AdminPaymentDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ payments: AdminPaymentDto[]; pagination: PaginationMeta }>(
    `${memberBase(memberId)}/payments${buildQuery({ ...params })}`,
    { method: 'GET', signal },
  );
}

export async function listAdminMemberWorkoutsApi(
  memberId: string,
  params: PagedParams & { source?: 'all' | 'manual' | 'program_session' } = {},
  signal?: AbortSignal,
): Promise<{
  workouts: AdminWorkoutLogDto[];
  pagination: PaginationMeta;
  summary: { manualCount: number; programSessionCount: number; totalDurationMinutes: number };
}> {
  return apiRequest<{
    workouts: AdminWorkoutLogDto[];
    pagination: PaginationMeta;
    summary: { manualCount: number; programSessionCount: number; totalDurationMinutes: number };
  }>(`${memberBase(memberId)}/workouts${buildQuery({ ...params })}`, { method: 'GET', signal });
}

export async function listAdminMemberServicesApi(
  memberId: string,
  signal?: AbortSignal,
): Promise<{ services: AdminMemberServiceRecordDto[]; untrackedConcepts: string[] }> {
  return apiRequest<{ services: AdminMemberServiceRecordDto[]; untrackedConcepts: string[] }>(
    `${memberBase(memberId)}/services`,
    { method: 'GET', signal },
  );
}

export async function listAdminMemberActivityApi(
  memberId: string,
  params: PagedParams = {},
  signal?: AbortSignal,
): Promise<{ items: AdminMemberActivityItemDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ items: AdminMemberActivityItemDto[]; pagination: PaginationMeta }>(
    `${memberBase(memberId)}/activity${buildQuery({ ...params })}`,
    { method: 'GET', signal },
  );
}

export async function listAdminMemberAuditLogsApi(
  memberId: string,
  params: PagedParams = {},
  signal?: AbortSignal,
): Promise<{ auditLogs: AdminMemberAuditLogDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ auditLogs: AdminMemberAuditLogDto[]; pagination: PaginationMeta }>(
    `${memberBase(memberId)}/audit-logs${buildQuery({ ...params })}`,
    { method: 'GET', signal },
  );
}

export async function listAdminMemberNotesApi(
  memberId: string,
  params: PagedParams = {},
  signal?: AbortSignal,
): Promise<{ notes: AdminMemberNoteDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ notes: AdminMemberNoteDto[]; pagination: PaginationMeta }>(
    `${memberBase(memberId)}/notes${buildQuery({ ...params })}`,
    { method: 'GET', signal },
  );
}

export async function createAdminMemberNoteApi(
  memberId: string,
  input: { body: string; category?: string },
): Promise<{ note: AdminMemberNoteDto }> {
  return apiRequest<{ note: AdminMemberNoteDto }>(`${memberBase(memberId)}/notes`, {
    method: 'POST',
    body: input,
  });
}

export async function updateAdminMemberNoteApi(
  memberId: string,
  noteId: string,
  input: { body?: string; category?: string; status?: 'active' | 'archived' },
): Promise<{ note: AdminMemberNoteDto }> {
  return apiRequest<{ note: AdminMemberNoteDto }>(
    `${memberBase(memberId)}/notes/${encodeURIComponent(noteId)}`,
    { method: 'PATCH', body: input },
  );
}

// ---------------------------------------------------------------------------
// Phase 5.7 — Admin CMS (programmes & nutrition guides)
// ---------------------------------------------------------------------------

export interface ListAdminContentParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: ContentStatus | 'all';
}

export async function listAdminProgramsApi(
  params: ListAdminContentParams = {},
  signal?: AbortSignal,
): Promise<{ programs: AdminProgramListItemDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ programs: AdminProgramListItemDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/programs${buildQuery({ ...params, search: params.search?.trim() })}`,
    { method: 'GET', signal },
  );
}

export async function changeAdminProgramStatusApi(
  programId: string,
  status: ContentStatus,
): Promise<{ program: { _id: string; status: string } }> {
  return apiRequest<{ program: { _id: string; status: string } }>(
    `/api/v1/admin/programs/${encodeURIComponent(programId)}/status`,
    { method: 'PATCH', body: { status } },
  );
}

export async function listAdminNutritionGuidesApi(
  params: ListAdminContentParams = {},
  signal?: AbortSignal,
): Promise<{ guides: AdminNutritionListItemDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ guides: AdminNutritionListItemDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/nutrition${buildQuery({ ...params, search: params.search?.trim() })}`,
    { method: 'GET', signal },
  );
}

export async function changeAdminNutritionGuideStatusApi(
  guideId: string,
  status: ContentStatus,
): Promise<{ guide: { _id: string; status: string } }> {
  return apiRequest<{ guide: { _id: string; status: string } }>(
    `/api/v1/admin/nutrition/${encodeURIComponent(guideId)}/status`,
    { method: 'PATCH', body: { status } },
  );
}

export interface AdminProgramExerciseInput {
  name: string;
  sets: string;
  reps: string;
  restSeconds: number;
  coachingCue?: string | null;
}

export interface AdminProgramSessionInput {
  sessionKey: string;
  weekNumber: number;
  orderInWeek: number;
  title: string;
  category: string;
  estimatedMinutes: number;
  isFreePreview: boolean;
  exercises: AdminProgramExerciseInput[];
}

export interface AdminProgramInput {
  slug: string;
  title: string;
  summary: string;
  category: string;
  tags: string[];
  level: 'Beginner' | 'Intermediate' | 'Advanced';
  environment: 'Gym' | 'Home' | 'Hybrid';
  durationWeeks: number;
  sessionsPerWeek: number;
  sessionLengthMinutes: number;
  equipment: string[];
  whoItIsFor: string[];
  highlights: string[];
  safetyNote?: string;
  weeklyStructure: Array<{ weekNumber: number; theme: string; summary: string }>;
  sessions: AdminProgramSessionInput[];
  accessTier: 'free' | 'trial_or_paid' | 'paid_only';
  sortOrder: number;
}

/** The server returns the stored document; only the fields the UI reads are typed. */
export interface AdminProgramRecord extends AdminProgramInput {
  _id: string;
  status: ContentStatus;
  publishedAt: string | null;
}

export async function getAdminProgramApi(
  programId: string,
  signal?: AbortSignal,
): Promise<{ program: AdminProgramRecord }> {
  return apiRequest<{ program: AdminProgramRecord }>(
    `/api/v1/admin/programs/${encodeURIComponent(programId)}`,
    { method: 'GET', signal },
  );
}

export async function createAdminProgramApi(
  input: AdminProgramInput,
): Promise<{ program: AdminProgramRecord }> {
  return apiRequest<{ program: AdminProgramRecord }>('/api/v1/admin/programs', {
    method: 'POST',
    body: input,
  });
}

export async function updateAdminProgramApi(
  programId: string,
  input: Partial<AdminProgramInput>,
): Promise<{ program: AdminProgramRecord }> {
  return apiRequest<{ program: AdminProgramRecord }>(
    `/api/v1/admin/programs/${encodeURIComponent(programId)}`,
    { method: 'PATCH', body: input },
  );
}

export interface AdminNutritionGuideInput {
  slug: string;
  title: string;
  category: string;
  readTimeMinutes: number;
  summary: string;
  keyTakeaways: string[];
  exampleMeals: Array<{ mealTime: string; title: string; description: string }>;
  guidancePoints: string[];
  disclaimer?: string;
  accessTier: 'free' | 'trial_or_paid' | 'paid_only';
  sortOrder: number;
}

export interface AdminNutritionGuideRecord extends AdminNutritionGuideInput {
  _id: string;
  status: ContentStatus;
  publishedAt: string | null;
}

export async function getAdminNutritionGuideApi(
  guideId: string,
  signal?: AbortSignal,
): Promise<{ guide: AdminNutritionGuideRecord }> {
  return apiRequest<{ guide: AdminNutritionGuideRecord }>(
    `/api/v1/admin/nutrition/${encodeURIComponent(guideId)}`,
    { method: 'GET', signal },
  );
}

export async function createAdminNutritionGuideApi(
  input: AdminNutritionGuideInput,
): Promise<{ guide: AdminNutritionGuideRecord }> {
  return apiRequest<{ guide: AdminNutritionGuideRecord }>('/api/v1/admin/nutrition', {
    method: 'POST',
    body: input,
  });
}

export async function updateAdminNutritionGuideApi(
  guideId: string,
  input: Partial<AdminNutritionGuideInput>,
): Promise<{ guide: AdminNutritionGuideRecord }> {
  return apiRequest<{ guide: AdminNutritionGuideRecord }>(
    `/api/v1/admin/nutrition/${encodeURIComponent(guideId)}`,
    { method: 'PATCH', body: input },
  );
}

// ---------------------------------------------------------------------------
// Phase 5.8 — Contact & enquiry workflows
// ---------------------------------------------------------------------------

export interface ListEnquiriesParams {
  page?: number;
  limit?: number;
  status?: EnquiryStatus | 'all' | 'unresolved';
  type?: EnquiryType | 'all';
  priority?: EnquiryPriority | 'all';
  assignedTo?: string;
  search?: string;
  sortOrder?: 'asc' | 'desc';
}

export async function listAdminEnquiriesApi(
  params: ListEnquiriesParams = {},
  signal?: AbortSignal,
): Promise<{ enquiries: EnquiryAdminDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ enquiries: EnquiryAdminDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/enquiries${buildQuery({ ...params, search: params.search?.trim() })}`,
    { method: 'GET', signal },
  );
}

export async function getAdminEnquiryAnalyticsApi(
  signal?: AbortSignal,
): Promise<{ analytics: EnquiryAnalyticsDto }> {
  return apiRequest<{ analytics: EnquiryAnalyticsDto }>('/api/v1/admin/enquiries/analytics', {
    method: 'GET',
    signal,
  });
}

export async function updateAdminEnquiryApi(
  enquiryId: string,
  input: {
    status?: EnquiryStatus;
    priority?: EnquiryPriority;
    assignedToUserId?: string | null;
  },
): Promise<{ enquiry: EnquiryAdminDto }> {
  return apiRequest<{ enquiry: EnquiryAdminDto }>(
    `/api/v1/admin/enquiries/${encodeURIComponent(enquiryId)}`,
    { method: 'PATCH', body: input },
  );
}

export async function addAdminEnquiryNoteApi(
  enquiryId: string,
  input: { body: string },
): Promise<{ enquiry: EnquiryAdminDto }> {
  return apiRequest<{ enquiry: EnquiryAdminDto }>(
    `/api/v1/admin/enquiries/${encodeURIComponent(enquiryId)}/notes`,
    { method: 'POST', body: input },
  );
}

/**
 * Public contact submission.
 *
 * Takes no CSRF token and needs no session: the endpoint is CSRF-exempt because
 * an anonymous submitter has no state to protect.
 */
export async function submitContactEnquiryApi(input: {
  type: EnquiryType;
  name: string;
  email: string;
  phone?: string;
  subject: string;
  message: string;
  referenceSlug?: string;
}): Promise<{ enquiry: { id: string; type: EnquiryType; receivedAt: string; message: string } }> {
  return apiRequest<{
    enquiry: { id: string; type: EnquiryType; receivedAt: string; message: string };
  }>('/api/v1/contact', { method: 'POST', body: input, skipRefresh: true });
}

// --- Phase 6.1: billing administration ---------------------------------

export async function listAdminPlansApi(
  params: { status?: 'active' | 'archived' | 'all' } = {},
  signal?: AbortSignal,
): Promise<{ plans: AdminMembershipPlanDto[] }> {
  return apiRequest<{ plans: AdminMembershipPlanDto[] }>(
    `/api/v1/admin/pricing${buildQuery({ status: params.status })}`,
    { method: 'GET', signal },
  );
}

export async function createAdminPlanApi(input: {
  code: string;
  name: string;
  description: string;
  amountPaise: number;
  intervalMonths: number;
  trialDays?: number;
  features?: string[];
  sortOrder?: number;
}): Promise<{ plan: AdminMembershipPlanDto }> {
  return apiRequest<{ plan: AdminMembershipPlanDto }>('/api/v1/admin/pricing', {
    method: 'POST',
    body: input,
  });
}

export async function updateAdminPlanApi(
  planId: string,
  input: Partial<{
    name: string;
    description: string;
    amountPaise: number;
    intervalMonths: number;
    trialDays: number;
    features: string[];
    sortOrder: number;
  }>,
): Promise<{ plan: AdminMembershipPlanDto }> {
  return apiRequest<{ plan: AdminMembershipPlanDto }>(
    `/api/v1/admin/pricing/${encodeURIComponent(planId)}`,
    { method: 'PATCH', body: input },
  );
}

export async function changeAdminPlanStatusApi(
  planId: string,
  status: 'active' | 'archived',
): Promise<{ plan: AdminMembershipPlanDto }> {
  return apiRequest<{ plan: AdminMembershipPlanDto }>(
    `/api/v1/admin/pricing/${encodeURIComponent(planId)}/status`,
    { method: 'PATCH', body: { status } },
  );
}

export async function listAdminSubscriptionsApi(
  params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: string;
    planCode?: string;
    kind?: string;
  },
  signal?: AbortSignal,
): Promise<{ items: AdminSubscriptionRowDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ items: AdminSubscriptionRowDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/subscriptions${buildQuery({ ...params, search: params.search?.trim() })}`,
    { method: 'GET', signal },
  );
}

export async function listAdminPaymentsApi(
  params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: string;
    planCode?: string;
    reconciliation?: string;
  },
  signal?: AbortSignal,
): Promise<{ items: AdminPaymentRowDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ items: AdminPaymentRowDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/payments${buildQuery({ ...params, search: params.search?.trim() })}`,
    { method: 'GET', signal },
  );
}

export async function listAdminRefundsApi(
  params: { page?: number; limit?: number; status?: string },
  signal?: AbortSignal,
): Promise<{ items: AdminRefundRowDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ items: AdminRefundRowDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/refunds${buildQuery(params)}`,
    { method: 'GET', signal },
  );
}

/**
 * Asks for a refund. The server decides whether one happens.
 *
 * `idempotencyKey` is generated per press so a double-click or a retry after a
 * timeout returns the original outcome instead of refunding twice.
 */
export async function createAdminRefundApi(input: {
  paymentId: string;
  amountPaise: number;
  reason: RefundReason;
  note?: string;
  idempotencyKey: string;
}): Promise<{ refund: AdminRefundRowDto }> {
  return apiRequest<{ refund: AdminRefundRowDto }>('/api/v1/admin/refunds', {
    method: 'POST',
    body: input,
  });
}

export async function cancelAdminRefundApi(
  refundId: string,
  note?: string,
): Promise<{ refund: AdminRefundRowDto }> {
  return apiRequest<{ refund: AdminRefundRowDto }>(
    `/api/v1/admin/refunds/${encodeURIComponent(refundId)}`,
    { method: 'PATCH', body: { status: 'cancelled', ...(note ? { note } : {}) } },
  );
}

export async function listAdminTrialsApi(
  params: { page?: number; limit?: number; search?: string; state?: string },
  signal?: AbortSignal,
): Promise<{ items: AdminTrialRowDto[]; pagination: PaginationMeta }> {
  return apiRequest<{ items: AdminTrialRowDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/trials${buildQuery({ ...params, search: params.search?.trim() })}`,
    { method: 'GET', signal },
  );
}

export async function getAdminBillingAnalyticsApi(
  signal?: AbortSignal,
): Promise<{ analytics: AdminBillingAnalyticsDto }> {
  return apiRequest<{ analytics: AdminBillingAnalyticsDto }>('/api/v1/admin/billing/analytics', {
    method: 'GET',
    signal,
  });
}

// --- Phase 6.2: member account status & verification oversight ---------

export async function changeAdminMemberStatusApi(
  memberId: string,
  accountStatus: 'active' | 'suspended',
  reason?: string,
): Promise<{ member: AdminUserDto }> {
  return apiRequest<{ member: AdminUserDto }>(
    `/api/v1/admin/members/${encodeURIComponent(memberId)}/status`,
    { method: 'PATCH', body: { accountStatus, ...(reason ? { reason } : {}) } },
  );
}

/**
 * Re-sends the member's verification email.
 *
 * The response says whether anything actually left, so the caller can tell the
 * administrator the truth rather than implying the member was contacted.
 */
export async function resendAdminMemberVerificationApi(memberId: string): Promise<{
  delivered: boolean;
  channel: string;
  reason: string | null;
  expiresAt: string | null;
}> {
  return apiRequest<{
    delivered: boolean;
    channel: string;
    reason: string | null;
    expiresAt: string | null;
  }>(`/api/v1/admin/members/${encodeURIComponent(memberId)}/resend-verification`, {
    method: 'POST',
    body: {},
  });
}

// --- Phase 6.4: platform analytics and secure exports -------------------

export async function getPlatformAnalyticsApi(
  params: { windowDays?: number; testData?: TestDataScope } = {},
  signal?: AbortSignal,
): Promise<{ analytics: PlatformAnalyticsDto }> {
  const search = new URLSearchParams();
  if (params.windowDays !== undefined) search.set('windowDays', String(params.windowDays));
  if (params.testData) search.set('testData', params.testData);
  const query = search.toString();
  return apiRequest<{ analytics: PlatformAnalyticsDto }>(
    `/api/v1/admin/analytics${query ? `?${query}` : ''}`,
    { method: 'GET', signal },
  );
}

export interface ExportDownloadResult {
  filename: string;
  rowCount: number | null;
  blob: Blob;
}

/**
 * Fetches an export as a file rather than as parsed JSON.
 *
 * The response body is a CSV, so it cannot go through `apiRequest`, which
 * expects the standard envelope. An error, however, still arrives as that
 * envelope, so a failed download is read as JSON and surfaced with the
 * server's own message instead of a generic one.
 */
export async function downloadAdminExportApi(
  kind: ExportKind,
  params: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<ExportDownloadResult> {
  const search = new URLSearchParams(params);
  const query = search.toString();
  const res = await fetch(`/api/v1/admin/exports/${kind}${query ? `?${query}` : ''}`, {
    method: 'GET',
    credentials: 'include',
    signal,
  });

  if (!res.ok) {
    let message = `Export failed with status ${String(res.status)}.`;
    try {
      const json = (await res.json()) as { error?: { message?: string } };
      if (json.error?.message) message = json.error.message;
    } catch {
      // The body was not the standard envelope; the status-based message stands.
    }
    throw new Error(message);
  }

  const disposition = res.headers.get('Content-Disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const rowCountHeader = res.headers.get('X-Export-Row-Count');

  return {
    filename: match?.[1] ?? `gymmy-${kind}.csv`,
    rowCount: rowCountHeader === null ? null : Number(rowCountHeader),
    blob: await res.blob(),
  };
}

// --- Phase 6: synthetic test-data management ----------------------------

export async function getTestDataSummaryApi(
  signal?: AbortSignal,
): Promise<{ summary: TestDataSummaryDto }> {
  return apiRequest<{ summary: TestDataSummaryDto }>('/api/v1/admin/test-data', {
    method: 'GET',
    signal,
  });
}

export async function listTestUsersApi(
  params: { search?: string; page?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<{ users: TestUserDto[]; pagination: PaginationMeta }> {
  const search = new URLSearchParams();
  if (params.search) search.set('search', params.search);
  if (params.page !== undefined) search.set('page', String(params.page));
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  const query = search.toString();
  return apiRequest<{ users: TestUserDto[]; pagination: PaginationMeta }>(
    `/api/v1/admin/test-data/users${query ? `?${query}` : ''}`,
    { method: 'GET', signal },
  );
}

export async function previewTestDataDeletionApi(
  input: { userIds?: string[]; all?: true },
  signal?: AbortSignal,
): Promise<{ preview: TestDataDeletionPreviewDto }> {
  return apiRequest<{ preview: TestDataDeletionPreviewDto }>('/api/v1/admin/test-data/preview', {
    method: 'POST',
    body: input,
    signal,
  });
}

export async function deleteTestDataApi(
  input: { userIds?: string[]; all?: true },
  signal?: AbortSignal,
): Promise<{ result: TestDataDeletionResultDto }> {
  return apiRequest<{ result: TestDataDeletionResultDto }>('/api/v1/admin/test-data/delete', {
    method: 'POST',
    // The confirmation phrase is required by the server; the UI collects it
    // from an explicit dialog rather than sending it implicitly.
    body: { ...input, confirm: 'DELETE TEST DATA' },
    signal,
  });
}
