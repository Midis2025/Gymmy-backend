import type { InvitationStatus } from '@/models/admin-invitation.model';
import type { NutritionCategory } from '@/models/nutrition-guide.model';
import type { EnquiryPriority, EnquiryStatus, EnquiryType } from '@/models/enquiry.model';
import type { EnrollmentStatus } from '@/models/program-enrollment.model';
import type { ContentAccessTier, ProgramEnvironment, ProgramLevel } from '@/models/program.model';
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
  /**
   * Module availability, reported per module.
   *
   * Phase 6 implemented every module listed here, so each now reports
   * `available: true` with a null schedule. The key keeps its original name so
   * an already-deployed dashboard client keeps parsing the payload; the shape
   * widened from a literal `false` to a boolean rather than being removed.
   */
  unsupportedModules: Record<
    'subscriptions' | 'payments' | 'trials' | 'programs' | 'nutrition' | 'pricing',
    { available: boolean; scheduledPhase: string | null }
  >;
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

export interface RuntimeContextDto {
  environment: 'development' | 'test' | 'production';
  databaseLabel: string;
}

export type MemberEntitlementState =
  | 'restricted'
  | 'free'
  | 'trialing'
  | 'active_paid'
  | 'past_due'
  | 'cancelled'
  | 'expired'
  | 'blocked'
  | 'not_member';

export interface EntitlementSnapshotDto {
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

export interface SessionItemDto {
  id: string;
  isCurrent: boolean;
  deviceLabel: string;
  ipAddressMasked: string | null;
  userAgent: string | null;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
}

export interface ProgramSummaryDto {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: string;
  tags: string[];
  level: ProgramLevel;
  environment: ProgramEnvironment;
  durationWeeks: number;
  sessionsPerWeek: number;
  sessionLengthMinutes: number;
  equipment: string[];
  accessTier: ContentAccessTier;
  totalSessions: number;
  previewSessionsCount: number;
  publishedAt: string | null;
}

export interface ProgramExerciseDto {
  name: string;
  sets: string;
  reps: string;
  restSeconds: number;
  coachingCue?: string | null;
}

export interface ProgramSessionDto {
  sessionKey: string;
  weekNumber: number;
  orderInWeek: number;
  title: string;
  category: string;
  estimatedMinutes: number;
  isFreePreview: boolean;
  exercises?: ProgramExerciseDto[];
  exercisesLocked?: boolean;
}

export interface ProgramDetailDto extends ProgramSummaryDto {
  whoItIsFor: string[];
  highlights: string[];
  safetyNote: string;
  weeklyStructure: Array<{
    weekNumber: number;
    theme: string;
    summary: string;
  }>;
  sessions: ProgramSessionDto[];
  contentLocked: boolean;
  lockReason: string | null;
  lockedSessionCount: number;
  myActiveEnrollment: ProgramEnrollmentDto | null;
}

export interface NutritionGuideSummaryDto {
  id: string;
  slug: string;
  title: string;
  category: NutritionCategory;
  readTimeMinutes: number;
  summary: string;
  accessTier: ContentAccessTier;
  publishedAt: string | null;
}

export interface NutritionGuideDetailDto extends NutritionGuideSummaryDto {
  disclaimer: string;
  contentLocked: boolean;
  lockReason: string | null;
  keyTakeaways: string[] | null;
  exampleMeals: Array<{
    mealTime: string;
    title: string;
    description: string;
  }> | null;
  guidancePoints: string[] | null;
}

export interface MemberNutritionSummaryDto extends NutritionGuideSummaryDto {
  hasFullAccess: boolean;
  lockReason: string | null;
}

export interface ProgramEnrollmentDto {
  id: string;
  programId: string;
  programSlug: string;
  programTitle: string;
  programLevel: ProgramLevel;
  programCategory: string;
  programEnvironment: ProgramEnvironment;
  accessTier: ContentAccessTier;
  status: EnrollmentStatus;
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

export interface ProgramEnrollmentDetailDto {
  enrollment: ProgramEnrollmentDto;
  programArchived: boolean;
  programPreview: {
    summary: string | null;
    durationWeeks: number | null;
    sessionsPerWeek: number | null;
    sessionLengthMinutes: number | null;
    contentLocked: boolean;
    lockReason: string | null;
  };
}

export interface MemberActivityItemDto {
  id: string;
  type: 'enrollment' | 'account';
  title: string;
  action: string;
  occurredAt: string;
  referenceId: string | null;
}

export interface MemberOverviewDto {
  profile: UserPublicDto;
  verification: {
    emailVerified: boolean;
    accountStatus: AccountStatus;
    verificationRequired: boolean;
  };
  entitlement: EntitlementSnapshotDto;
  membershipSummary: {
    state: MemberEntitlementState;
    subscriptionStatus: string;
    trialUsed: boolean;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
    billingAvailable: boolean;
    scheduledPhase: string;
  };
  programsSummary: {
    activeCount: number;
    maxActiveAllowed: number;
    pausedCount: number;
    completedCount: number;
    cancelledCount: number;
    activeEnrollments: ProgramEnrollmentDto[];
  };
  nutritionSummary: {
    publishedCount: number;
    freeCount: number;
    protectedCount: number;
    canAccessProtectedContent: boolean;
  };
  workoutsSummary: {
    available: boolean;
    scheduledPhase: string | null;
    totalWorkouts: number;
    recentWorkouts: Array<{
      id: string;
      title: string;
      category: string;
      durationMinutes: number;
      performedAt: string;
    }>;
  };
  recentActivity: MemberActivityItemDto[];
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  role: UserRole;
  user: UserPublicDto;
}

// ---------------------------------------------------------------------------
// Phase 5.5 — Workout tracking & member progress
// ---------------------------------------------------------------------------

export interface WorkoutSetDto {
  reps: number;
  weightKg: number | null;
  distanceMeters: number | null;
  durationSeconds: number | null;
}

export interface WorkoutExerciseDto {
  name: string;
  sets: WorkoutSetDto[];
  notes: string | null;
}

export interface WorkoutLogDto {
  id: string;
  source: 'manual' | 'program_session';
  title: string;
  category: string;
  performedAt: string;
  durationMinutes: number;
  perceivedEffort: number | null;
  completed: boolean;
  notes: string | null;
  exercises: WorkoutExerciseDto[];
  totalSets: number;
  totalReps: number;
  totalVolumeKg: number;
  /**
   * True only for server-written programme-session completions. A manual entry
   * is never counted as programme progress.
   */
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

export interface WorkoutWeeklyPointDto {
  weekStart: string;
  manualWorkouts: number;
  programSessions: number;
  totalWorkouts: number;
  durationMinutes: number;
  volumeKg: number;
}

export interface WorkoutExerciseProgressDto {
  name: string;
  sessions: number;
  totalSets: number;
  totalReps: number;
  totalVolumeKg: number;
  bestSetWeightKg: number | null;
  lastPerformedAt: string;
}

export interface MemberProgressDto {
  generatedAt: string;
  windowWeeks: number;
  /** Self-reported entries. Never mixed with programme completion. */
  manual: {
    totalWorkouts: number;
    workoutsThisWeek: number;
    workoutsThisMonth: number;
    totalDurationMinutes: number;
    averageDurationMinutes: number;
    totalVolumeKg: number;
  };
  /** Server-verified programme session completions. */
  programSessions: {
    totalCompleted: number;
    completedThisWeek: number;
    completedThisMonth: number;
    totalDurationMinutes: number;
  };
  consistency: {
    weeklyGoalSessions: number;
    activeWeeksInWindow: number;
    currentStreakWeeks: number;
    longestStreakWeeks: number;
    goalAdherencePercent: number;
  };
  programCompletion: Array<{
    enrollmentId: string;
    programId: string;
    programTitle: string;
    status: string;
    completedCount: number;
    totalSessions: number;
    completionPercent: number;
    lastSessionCompletedAt: string | null;
  }>;
  exerciseProgress: WorkoutExerciseProgressDto[];
  weeklyTrend: WorkoutWeeklyPointDto[];
}

// ---------------------------------------------------------------------------
// Phase 5.6 — Memberships, trials and payments
// ---------------------------------------------------------------------------

export interface MembershipPlanDto {
  id: string;
  code: string;
  name: string;
  description: string;
  /** Integer paise. Clients format; they never recompute. */
  amountPaise: number;
  currency: 'INR';
  intervalMonths: number;
  trialDays: number;
  features: string[];
  sortOrder: number;
}

export interface SubscriptionDto {
  id: string;
  kind: 'trial_internal' | 'paid_order';
  status: 'pending' | 'trialing' | 'active' | 'past_due' | 'cancelled' | 'expired';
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

export interface PaymentDto {
  id: string;
  status: 'created' | 'authorized' | 'captured' | 'failed' | 'refunded' | 'partially_refunded';
  provider: 'razorpay';
  amountPaise: number;
  currency: 'INR';
  planCode: string | null;
  planName: string | null;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  method: string | null;
  /** Provider error code only; never a provider payload. */
  failureCode: string | null;
  /** True only when an HMAC signature was verified server-side. */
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
}

export interface MembershipStateDto {
  entitlement: EntitlementSnapshotDto;
  subscription: SubscriptionDto | null;
  trial: {
    used: boolean;
    eligible: boolean;
    ineligibleReason: string | null;
    trialDays: number;
    startedAt: string | null;
    endsAt: string | null;
  };
  billing: {
    provider: 'razorpay';
    /** False when provider credentials are not configured for this deployment. */
    available: boolean;
    currency: 'INR';
  };
  plans: MembershipPlanDto[];
}

export interface CheckoutOrderDto {
  paymentId: string;
  providerOrderId: string;
  amountPaise: number;
  currency: 'INR';
  /** Publishable key only. The key secret never leaves the server. */
  razorpayKeyId: string;
  planCode: string;
  planName: string;
}

// ---------------------------------------------------------------------------
// Phase 5.7 — Super Admin member management & admin CMS
// ---------------------------------------------------------------------------

/**
 * Every figure here is counted from MongoDB. A value that is not tracked is
 * reported as `null` with a sibling `tracked: false`, never as `0`.
 */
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
  /** True for a record written by the development seed. Server-controlled. */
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

/**
 * A single offering the member has touched, with its lifecycle stage kept
 * explicit. `viewed` is reported as untracked rather than guessed: the system
 * stores entitlement and enrolment, not content consumption.
 */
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

export interface AdminMemberProfileDto {
  account: AdminUserDto;
  verification: {
    emailVerified: boolean;
    emailVerifiedAt: string | null;
    accountStatus: AccountStatus;
    registeredAt: string;
    /** Not tracked by the current schema; reported, never invented. */
    registrationSource: null;
    registrationSourceTracked: false;
    deletedAt: string | null;
  };
  entitlement: EntitlementSnapshotDto;
  membership: {
    current: SubscriptionDto | null;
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
    /** What the member is entitled to see. */
    entitledGuideCount: number;
    freeGuideCount: number;
    protectedGuideCount: number;
    canAccessProtected: boolean;
    /** Per-guide read tracking does not exist in this schema. */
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

// ---------------------------------------------------------------------------
// Admin CMS
// ---------------------------------------------------------------------------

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

/**
 * What a public submitter is told.
 *
 * Identical whether or not the submission tripped a spam signal, so an
 * automated client learns nothing from the response.
 */
export interface EnquirySubmissionReceiptDto {
  id: string;
  type: EnquiryType;
  receivedAt: string;
  message: string;
}

export interface EnquiryInternalNoteDto {
  authorUserId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

/** Administrative view. Never returned by a public endpoint. */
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
  /** Classification codes only; never raw heuristic input. */
  spamSignals: string[];
  internalNotes: EnquiryInternalNoteDto[];
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  /** When someone must look at this again; null when nothing is scheduled. */
  followUpAt: string | null;
  /** Non-null once a reminder has gone out for the current follow-up date. */
  followUpRemindedAt: string | null;
  /** True when the scheduled follow-up has passed and the enquiry is still open. */
  followUpOverdue: boolean;
  /** Internal note on what resolving it consisted of. Never sent to the submitter. */
  resolutionSummary: string | null;
  /** Reference the submitter was given, for quoting back. */
  reference: string;
  isTestData: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EnquiryAnalyticsDto {
  tracked: true;
  total: number;
  open: number;
  byStatus: Record<EnquiryStatus, number>;
  byType: Record<EnquiryType, number>;
  /** Open enquiries whose scheduled follow-up date has already passed. */
  overdue: number;
  /** Open enquiries with a follow-up still ahead of them. */
  scheduledFollowUps: number;
  /** Open enquiries nobody has been assigned to. */
  unassigned: number;
  /**
   * Outbound mail attempted for enquiries, by outcome.
   *
   * `suppressed` counts messages that were deliberately not sent — already
   * sent, or no provider configured — and is reported separately from
   * `failed` so a quiet environment is not mistaken for a broken one.
   */
  email: {
    configured: boolean;
    sent: number;
    failed: number;
    suppressed: number;
  };
}

// ---------------------------------------------------------------------------
// Phase 6.1 — billing administration
// ---------------------------------------------------------------------------

/**
 * A plan as an administrator sees it.
 *
 * Extends the public DTO with lifecycle and provider-linkage fields. It carries
 * no credential: `razorpayPlanId` identifies a plan at the provider, which is
 * not a secret; the key id and key secret appear in no response of any kind.
 */
export interface MembershipPlanAdminDto extends MembershipPlanDto {
  status: 'active' | 'archived';
  razorpayPlanId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One row of the subscription directory, with the owning member identified. */
export interface AdminSubscriptionListItemDto extends SubscriptionDto {
  memberId: string;
  memberName: string | null;
  memberEmail: string | null;
  isTestData: boolean;
}

/**
 * One row of the payment directory.
 *
 * `reconciled` is derived at read time from "captured **and** signature
 * verified", not stored, so no write path can assert it. `refundableAmountPaise`
 * is likewise computed, so a client cannot talk the server into refunding more
 * than arrived.
 */
export interface AdminPaymentListItemDto extends PaymentDto {
  memberId: string;
  memberName: string | null;
  memberEmail: string | null;
  reconciled: boolean;
  verifiedBy: 'checkout_callback' | 'webhook' | null;
  refundableAmountPaise: number;
  isTestData: boolean;
}

export interface RefundRequestDto {
  id: string;
  paymentId: string;
  userId: string;
  subscriptionId: string | null;
  amountPaise: number;
  currency: 'INR';
  reason:
    | 'duplicate_payment'
    | 'service_not_delivered'
    | 'member_request'
    | 'billing_error'
    | 'goodwill'
    | 'other';
  note: string | null;
  status: 'requested' | 'processing' | 'succeeded' | 'failed' | 'cancelled';
  requestedByUserId: string;
  requestedByName: string;
  providerRefundId: string | null;
  /** Non-null only when a provider response confirmed the refund. */
  providerConfirmedAt: string | null;
  failureCode: string | null;
  processedAt: string | null;
  isTestData: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BillingAnalyticsDto {
  currency: 'INR';
  range: { from: string | null; to: string | null };
  payments: {
    successful: number;
    failed: number;
    pending: number;
    /** Captured without a verified signature, or provider-acknowledged without a capture. */
    unreconciled: number;
    grossPaise: number;
  };
  refunds: {
    requested: number;
    processing: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    /** Only provider-confirmed refunds are counted here. */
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
  /**
   * False when no payment-provider credentials are configured. A reader must be
   * able to tell locally-seeded figures from money that moved at a provider.
   */
  providerVerified: boolean;
}

/**
 * One consumed trial.
 *
 * Read from `trial_consumptions`, which outlives the subscription it came from:
 * eligibility is a fact about the account's history, so a member who cancels
 * does not become eligible again. `active` is computed against the clock at read
 * time rather than stored, so it cannot drift out of date.
 */
export interface AdminTrialListItemDto {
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

// --- Phase 6.4: platform analytics and secure exports -------------------

/**
 * A metric the platform does not record.
 *
 * The honest alternative to a plausible-looking zero. Every figure in
 * `PlatformAnalyticsDto` comes from a persisted record; anything that would
 * need a field the schema does not have is named here with the reason, so a
 * reader can tell "none happened" from "we never wrote it down".
 */
export interface UnavailableMetricDto {
  metric: string;
  reason: string;
}

export interface MemberAnalyticsDto {
  total: number;
  verified: number;
  pendingVerification: number;
  active: number;
  suspended: number;
  deleted: number;
  newInWindow: number;
  onTrial: number;
  paid: number;
}

export interface MembershipAnalyticsDto {
  subscriptionsByStatus: Record<string, number>;
  planDistribution: { planCode: string; count: number }[];
  renewals: number;
  cancellationsScheduled: number;
}

export interface PaymentAnalyticsSummaryDto {
  successful: number;
  failed: number;
  pending: number;
  grossPaise: number;
  refundedPaise: number;
  netPaise: number;
  currency: string;
  /** False while Razorpay credentials are absent: figures are records, not provider-reconciled totals. */
  providerVerified: boolean;
}

export interface ProgrammeAnalyticsDto {
  published: number;
  draft: number;
  activeEnrollments: number;
  completedEnrollments: number;
  popularity: { programSlug: string; programTitle: string; enrollments: number }[];
}

export interface WorkoutAnalyticsDto {
  totalLogs: number;
  logsInWindow: number;
  activeMembersInWindow: number;
  totalVolumeKgInWindow: number;
  weeklyActivity: { weekStart: string; logs: number; volumeKg: number }[];
}

export interface EnquiryAnalyticsSummaryDto {
  total: number;
  pending: number;
  resolved: number;
  spam: number;
  overdue: number;
}

export interface PlatformAnalyticsDto {
  generatedAt: string;
  windowDays: number;
  windowStart: string;
  testDataScope: 'all' | 'exclude' | 'only';
  members: MemberAnalyticsDto;
  membership: MembershipAnalyticsDto;
  payments: PaymentAnalyticsSummaryDto;
  programmes: ProgrammeAnalyticsDto;
  workouts: WorkoutAnalyticsDto;
  enquiries: EnquiryAnalyticsSummaryDto;
  unavailableMetrics: UnavailableMetricDto[];
}
