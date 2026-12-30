export type UserRole = 'member' | 'admin' | 'super_admin';
export type AccountStatus = 'active' | 'suspended' | 'pending_verification' | 'deleted';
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

export interface RuntimeContextDto {
  environment: 'development' | 'test' | 'production';
  databaseLabel: string;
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

// ---------------------------------------------------------------------------
// Phase 5.7 — Super Admin member management & admin CMS
//
// Mirrors of the server DTOs in `src/types/api.ts`. They are duplicated rather
// than imported so the browser bundle stays clear of the server type graph,
// which reaches into the Mongoose models.
// ---------------------------------------------------------------------------

export type MemberEntitlementState =
  | 'blocked'
  | 'not_member'
  | 'restricted'
  | 'free'
  | 'trialing'
  | 'active_paid'
  | 'past_due'
  | 'cancelled'
  | 'expired';

export type SubscriptionStatus =
  'pending' | 'trialing' | 'active' | 'past_due' | 'cancelled' | 'expired';

export type PaymentStatus =
  'created' | 'authorized' | 'captured' | 'failed' | 'refunded' | 'partially_refunded';

export type ContentStatus = 'draft' | 'published' | 'archived';

export interface AdminMemberAnalyticsDto {
  generatedAt: string;
  members: {
    total: number;
    verified: number;
    pendingVerification: number;
    active: number;
    suspended: number;
    deleted: number;
    registeredLast7Days: number;
    registeredLast30Days: number;
  };
  subscriptions: {
    trialing: number;
    activePaid: number;
    pastDue: number;
    cancelled: number;
    expired: number;
    pending: number;
    trialsEverStarted: number;
  };
  enrollments: {
    total: number;
    active: number;
    paused: number;
    completed: number;
    cancelled: number;
  };
  payments: {
    capturedCount: number;
    capturedAmountPaise: number;
    failedCount: number;
    refundedCount: number;
    refundedAmountPaise: number;
    pendingCount: number;
    currency: 'INR';
  };
  workouts: {
    manualLogged: number;
    programSessionsCompleted: number;
  };
  /** Tracked from Phase 5.8 onward; `tracked: false` means no enquiry data exists. */
  enquiries: {
    tracked: boolean;
    total: number | null;
    open: number | null;
  };
}

export interface AdminMemberListItemDto {
  id: string;
  name: string;
  email: string;
  registeredAt: string;
  isTestData: boolean;
  emailVerified: boolean;
  accountStatus: AccountStatus;
  lastActivityAt: string | null;
  membership: {
    status: string;
    planCode: string | null;
    planName: string | null;
    currentPeriodEnd: string | null;
    trialEndsAt: string | null;
  };
  trialUsed: boolean;
  enrollments: { active: number; total: number };
  payments: {
    capturedCount: number;
    capturedAmountPaise: number;
    lastPaymentStatus: string | null;
  };
}

export interface AdminMemberNoteDto {
  id: string;
  body: string;
  category: string;
  status: 'active' | 'archived';
  authorUserId: string;
  authorName: string;
  authorRole: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminMemberServiceRecordDto {
  kind: 'program_enrollment' | 'membership_subscription' | 'nutrition_entitlement';
  referenceId: string;
  title: string;
  stage:
    | 'viewed'
    | 'selected'
    | 'registered'
    | 'enrolled'
    | 'purchased'
    | 'active'
    | 'expired'
    | 'cancelled'
    | 'untracked';
  amountPaise: number | null;
  currency: 'INR' | null;
  occurredAt: string | null;
  status: string;
  note: string | null;
}

export interface AdminEntitlementSnapshotDto {
  state: MemberEntitlementState;
  emailVerified: boolean;
  canAccessBasicDashboard: boolean;
  canManageProfile: boolean;
  canLogManualWorkouts: boolean;
  canBrowsePublicPreviews: boolean;
  canRequestEmailChange: boolean;
  canStartTrial: boolean;
  canCheckout: boolean;
  canEnrollPrograms: boolean;
  canAccessPaidPrograms: boolean;
  canAccessProtectedNutrition: boolean;
}

export interface AdminSubscriptionDto {
  id: string;
  kind: 'trial_internal' | 'paid_order';
  status: SubscriptionStatus;
  planCode: string | null;
  planName: string | null;
  amountPaise: number | null;
  currency: 'INR';
  intervalMonths: number | null;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  activatedAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  expiredAt: string | null;
  createdAt: string;
}

export interface AdminPaymentDto {
  id: string;
  status: PaymentStatus;
  provider: 'razorpay';
  amountPaise: number;
  currency: 'INR';
  planCode: string | null;
  planName: string | null;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  method: string | null;
  failureCode: string | null;
  signatureVerified: boolean;
  capturedAt: string | null;
  refundedAmountPaise: number;
  refunds: Array<{
    providerRefundId: string;
    amountPaise: number;
    status: string;
    createdAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface AdminEnrollmentDto {
  id: string;
  programId: string;
  programSlug: string;
  programTitle: string;
  programLevel: string;
  programCategory: string;
  programEnvironment: string;
  accessTier: string;
  status: string;
  currentWeek: number;
  totalSessions: number;
  completedCount: number;
  completionPercent: number;
  lastSessionCompletedAt: string | null;
  startedAt: string;
  pausedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  updatedAt: string;
}

export interface AdminWorkoutLogDto {
  id: string;
  source: 'manual' | 'program_session';
  title: string;
  category: string;
  performedAt: string;
  durationMinutes: number;
  perceivedEffort: number | null;
  completed: boolean;
  notes: string | null;
  totalSets: number;
  totalReps: number;
  totalVolumeKg: number;
  countsTowardProgramProgress: boolean;
  program: {
    enrollmentId: string;
    programId: string;
    programSlug: string;
    programTitle: string;
    sessionKey: string;
  } | null;
  editable: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminMemberActivityItemDto {
  id: string;
  type: 'enrollment' | 'account';
  title: string;
  action: string;
  occurredAt: string;
  referenceId: string | null;
}

export interface AdminMemberAuditLogDto {
  id: string;
  action: string;
  actorUserId: string | null;
  targetType: string;
  targetId: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface AdminMemberProfileDto {
  account: AdminUserDto;
  verification: {
    emailVerified: boolean;
    emailVerifiedAt: string | null;
    accountStatus: AccountStatus;
    registeredAt: string;
    registrationSource: null;
    registrationSourceTracked: false;
    deletedAt: string | null;
  };
  entitlement: AdminEntitlementSnapshotDto;
  membership: {
    current: AdminSubscriptionDto | null;
    trialUsed: boolean;
    trialStartedAt: string | null;
    trialEndsAt: string | null;
  };
  programs: {
    activeCount: number;
    totalCount: number;
    maxActiveAllowed: number;
  };
  nutrition: {
    entitledGuideCount: number;
    freeGuideCount: number;
    protectedGuideCount: number;
    canAccessProtected: boolean;
    accessEventsTracked: false;
  };
  payments: {
    capturedCount: number;
    capturedAmountPaise: number;
    failedCount: number;
    refundedAmountPaise: number;
    currency: 'INR';
  };
  workouts: {
    manualCount: number;
    programSessionCount: number;
    totalDurationMinutes: number;
    lastWorkoutAt: string | null;
  };
  security: {
    activeSessionCount: number;
    lastLoginAt: string | null;
    lastLoginTracked: boolean;
    tokenVersion: number;
    passwordChangedAt: string | null;
  };
  notesCount: number;
}

export interface AdminProgramListItemDto {
  id: string;
  slug: string;
  title: string;
  category: string;
  level: string;
  environment: string;
  accessTier: string;
  status: string;
  sessionCount: number;
  enrollmentCount: number;
  sortOrder: number;
  publishedAt: string | null;
  updatedAt: string;
}

export interface AdminNutritionListItemDto {
  id: string;
  slug: string;
  title: string;
  category: string;
  accessTier: string;
  status: string;
  readTimeMinutes: number;
  sortOrder: number;
  publishedAt: string | null;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Phase 5.8 — Contact & enquiry workflows
// ---------------------------------------------------------------------------

export type EnquiryType = 'general' | 'program' | 'membership' | 'support';
export type EnquiryStatus = 'new' | 'open' | 'awaiting_member' | 'resolved' | 'closed' | 'spam';
export type EnquiryPriority = 'low' | 'normal' | 'high' | 'urgent';

export interface EnquiryInternalNoteDto {
  authorUserId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface EnquiryAdminDto {
  id: string;
  type: EnquiryType;
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  referenceSlug: string | null;
  status: EnquiryStatus;
  priority: EnquiryPriority;
  assignedToUserId: string | null;
  submittedByUserId: string | null;
  spamSignals: string[];
  internalNotes: EnquiryInternalNoteDto[];
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnquiryAnalyticsDto {
  tracked: true;
  total: number;
  open: number;
  byStatus: Record<EnquiryStatus, number>;
  byType: Record<EnquiryType, number>;
}

// --- Phase 6.1: billing administration ---------------------------------

export type MembershipPlanStatus = 'active' | 'archived';
export type RefundStatus = 'requested' | 'processing' | 'succeeded' | 'failed' | 'cancelled';
export type RefundReason =
  | 'duplicate_payment'
  | 'service_not_delivered'
  | 'member_request'
  | 'billing_error'
  | 'goodwill'
  | 'other';

export interface AdminMembershipPlanDto {
  id: string;
  code: string;
  name: string;
  description: string;
  amountPaise: number;
  currency: 'INR';
  intervalMonths: number;
  trialDays: number;
  features: string[];
  sortOrder: number;
  status: MembershipPlanStatus;
  razorpayPlanId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminSubscriptionRowDto {
  id: string;
  kind: 'trial_internal' | 'paid_order';
  status: SubscriptionStatus;
  planCode: string | null;
  planName: string | null;
  amountPaise: number | null;
  currency: 'INR';
  intervalMonths: number | null;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  activatedAt: string | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: string | null;
  expiredAt: string | null;
  createdAt: string;
  memberId: string;
  memberName: string | null;
  memberEmail: string | null;
  isTestData: boolean;
}

export interface AdminPaymentRowDto {
  id: string;
  status: PaymentStatus;
  provider: 'razorpay';
  amountPaise: number;
  currency: 'INR';
  planCode: string | null;
  planName: string | null;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  method: string | null;
  failureCode: string | null;
  signatureVerified: boolean;
  capturedAt: string | null;
  refundedAmountPaise: number;
  refunds: Array<{
    providerRefundId: string;
    amountPaise: number;
    status: string;
    createdAt: string;
  }>;
  createdAt: string;
  memberId: string;
  memberName: string | null;
  memberEmail: string | null;
  reconciled: boolean;
  verifiedBy: 'checkout_callback' | 'webhook' | null;
  refundableAmountPaise: number;
  isTestData: boolean;
}

export interface AdminRefundRowDto {
  id: string;
  paymentId: string;
  userId: string;
  subscriptionId: string | null;
  amountPaise: number;
  currency: 'INR';
  reason: RefundReason;
  note: string | null;
  status: RefundStatus;
  requestedByUserId: string;
  requestedByName: string;
  providerRefundId: string | null;
  providerConfirmedAt: string | null;
  failureCode: string | null;
  processedAt: string | null;
  isTestData: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminTrialRowDto {
  id: string;
  memberId: string;
  memberName: string | null;
  memberEmail: string | null;
  subscriptionId: string | null;
  source: 'internal_cardless' | 'razorpay_mandate';
  startedAt: string;
  endsAt: string;
  active: boolean;
  isTestData: boolean;
  createdAt: string;
}

export interface AdminBillingAnalyticsDto {
  currency: 'INR';
  range: { from: string | null; to: string | null };
  payments: {
    successful: number;
    failed: number;
    pending: number;
    unreconciled: number;
    grossPaise: number;
  };
  refunds: {
    requested: number;
    processing: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    confirmedPaise: number;
  };
  netPaise: number;
  subscriptions: {
    pending: number;
    trialing: number;
    active: number;
    pastDue: number;
    cancelled: number;
    expired: number;
  };
  planDistribution: Array<{ planCode: string; activeCount: number }>;
  providerVerified: boolean;
}

// --- Phase 6.4: platform analytics ---------------------------------------

export type TestDataScope = 'all' | 'exclude' | 'only';

export interface UnavailableMetricDto {
  metric: string;
  reason: string;
}

export interface PlatformAnalyticsDto {
  generatedAt: string;
  windowDays: number;
  windowStart: string;
  testDataScope: TestDataScope;
  members: {
    total: number;
    verified: number;
    pendingVerification: number;
    active: number;
    suspended: number;
    deleted: number;
    newInWindow: number;
    onTrial: number;
    paid: number;
  };
  membership: {
    subscriptionsByStatus: Record<string, number>;
    planDistribution: { planCode: string; count: number }[];
    renewals: number;
    cancellationsScheduled: number;
  };
  payments: {
    successful: number;
    failed: number;
    pending: number;
    grossPaise: number;
    refundedPaise: number;
    netPaise: number;
    currency: string;
    providerVerified: boolean;
  };
  programmes: {
    published: number;
    draft: number;
    activeEnrollments: number;
    completedEnrollments: number;
    popularity: { programSlug: string; programTitle: string; enrollments: number }[];
  };
  workouts: {
    totalLogs: number;
    logsInWindow: number;
    activeMembersInWindow: number;
    totalVolumeKgInWindow: number;
    weeklyActivity: { weekStart: string; logs: number; volumeKg: number }[];
  };
  enquiries: {
    total: number;
    pending: number;
    resolved: number;
    spam: number;
    overdue: number;
  };
  unavailableMetrics: UnavailableMetricDto[];
}

export type ExportKind =
  'members' | 'subscriptions' | 'payments' | 'refunds' | 'enrollments' | 'enquiries';

// --- Phase 6: synthetic test-data management ----------------------------

export interface TestDataSummaryDto {
  totalTestUsers: number;
  totalTestRecords: number;
  recordsByCollection: Record<string, number>;
  batches: { batchId: string | null; users: number; earliestCreatedAt: string | null }[];
  categories: { category: string | null; records: number }[];
  hasUnbatchedRecords: boolean;
}

export interface TestUserDto {
  id: string;
  name: string;
  email: string;
  accountStatus: string;
  emailVerified: boolean;
  fitnessLevel: string;
  preferredEnvironment: string;
  createdAt: string;
  testDataBatchId: string | null;
  testDataSeedSource: string | null;
  testDataCategory: string | null;
  isTestData: true;
  relatedRecords: Record<string, number>;
}

export interface TestDataDeletionPreviewDto {
  userIds: string[];
  userCount: number;
  recordsByCollection: Record<string, number>;
  totalRecords: number;
  refusals: { reason: string; count: number; userIds: string[] }[];
  transactional: boolean;
}

export interface TestDataDeletionResultDto extends TestDataDeletionPreviewDto {
  deletedUserCount: number;
  deletedRecordCount: number;
  completed: boolean;
}
