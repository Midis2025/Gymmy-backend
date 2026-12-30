import { Types } from 'mongoose';
import { AppError } from '@/lib/utils/AppError';
import { UserModel, type AccountStatus, type UserRole } from '@/models/user.model';
import type { EntitlementSnapshotDto, MemberEntitlementState } from '@/types/api';

export type ContentAccessTier = 'free' | 'trial_or_paid' | 'paid_only';

export type MembershipRecordStatus =
  'none' | 'trialing' | 'active' | 'past_due' | 'cancelled' | 'expired';

export interface MembershipProviderSnapshot {
  subscriptionStatus: MembershipRecordStatus;
  trialUsed: boolean;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
}

export interface MembershipStateProvider {
  getMembershipSnapshot(userId: Types.ObjectId, now: Date): Promise<MembershipProviderSnapshot>;
}

/**
 * Phase 5.3 default state provider until Phase 5.6 introduces persisted
 * Subscription / TrialConsumption collections. Never fabricates trials or
 * active paid plans.
 */
export const defaultNullMembershipProvider: MembershipStateProvider = {
  getMembershipSnapshot: () =>
    Promise.resolve({
      subscriptionStatus: 'none',
      trialUsed: false,
      trialEndsAt: null,
      currentPeriodEnd: null,
    }),
};

export interface EntitlementDecision {
  allowed: boolean;
  statusCode: 200 | 401 | 403 | 409;
  code: string;
  message: string;
  snapshot: EntitlementSnapshotDto;
}

export interface ResolvedEntitlement {
  userId: string;
  role: UserRole;
  accountStatus: AccountStatus;
  emailVerified: boolean;
  snapshot: EntitlementSnapshotDto;
}

function buildBlockedSnapshot(emailVerified: boolean): EntitlementSnapshotDto {
  return {
    state: 'blocked',
    emailVerified,
    canAccessBasicDashboard: false,
    canManageProfile: false,
    canLogManualWorkouts: false,
    canBrowsePublicPreviews: true,
    canRequestEmailChange: false,
    canStartTrial: false,
    canCheckout: false,
    canEnrollPrograms: false,
    canAccessPaidPrograms: false,
    canAccessProtectedNutrition: false,
  };
}

function buildNotMemberSnapshot(emailVerified: boolean): EntitlementSnapshotDto {
  return {
    state: 'not_member',
    emailVerified,
    canAccessBasicDashboard: false,
    canManageProfile: false,
    canLogManualWorkouts: false,
    canBrowsePublicPreviews: true,
    canRequestEmailChange: emailVerified,
    canStartTrial: false,
    canCheckout: false,
    canEnrollPrograms: false,
    canAccessPaidPrograms: false,
    canAccessProtectedNutrition: false,
  };
}

function resolveMemberState(
  membership: MembershipProviderSnapshot,
  now: Date,
): MemberEntitlementState {
  if (
    membership.subscriptionStatus === 'trialing' &&
    membership.trialEndsAt !== null &&
    membership.trialEndsAt > now
  ) {
    return 'trialing';
  }

  if (
    membership.subscriptionStatus === 'active' &&
    (membership.currentPeriodEnd === null || membership.currentPeriodEnd > now)
  ) {
    return 'active_paid';
  }

  if (membership.subscriptionStatus === 'past_due') {
    return 'past_due';
  }

  if (membership.subscriptionStatus === 'cancelled') {
    return 'cancelled';
  }

  if (
    membership.subscriptionStatus === 'expired' ||
    membership.subscriptionStatus === 'trialing' ||
    membership.subscriptionStatus === 'active'
  ) {
    return 'expired';
  }

  return 'free';
}

export class EntitlementService {
  constructor(
    private readonly membershipProvider: MembershipStateProvider = defaultNullMembershipProvider,
  ) {}

  async resolveForUser(
    userId: string | Types.ObjectId,
    now = new Date(),
  ): Promise<ResolvedEntitlement> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }

    const user = await UserModel.findById(userId).select('role accountStatus emailVerified').lean();

    if (!user) {
      throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Authentication session is no longer valid.');
    }

    if (user.accountStatus === 'suspended') {
      return {
        userId: user._id.toString(),
        role: user.role,
        accountStatus: user.accountStatus,
        emailVerified: user.emailVerified,
        snapshot: buildBlockedSnapshot(user.emailVerified),
      };
    }

    if (user.accountStatus === 'deleted') {
      return {
        userId: user._id.toString(),
        role: user.role,
        accountStatus: user.accountStatus,
        emailVerified: user.emailVerified,
        snapshot: buildBlockedSnapshot(false),
      };
    }

    // Administrators never bypass member-only entitlements and never satisfy member
    // subscription checks by privilege. Verified admins may manage their own email.
    if (user.role !== 'member') {
      const verifiedAdmin = user.accountStatus === 'active' && user.emailVerified;
      return {
        userId: user._id.toString(),
        role: user.role,
        accountStatus: user.accountStatus,
        emailVerified: user.emailVerified,
        snapshot: buildNotMemberSnapshot(verifiedAdmin),
      };
    }

    if (user.accountStatus === 'pending_verification' || !user.emailVerified) {
      return {
        userId: user._id.toString(),
        role: user.role,
        accountStatus: user.accountStatus,
        emailVerified: false,
        snapshot: {
          state: 'restricted',
          emailVerified: false,
          canAccessBasicDashboard: true,
          canManageProfile: true,
          canLogManualWorkouts: true,
          canBrowsePublicPreviews: true,
          canRequestEmailChange: false,
          canStartTrial: false,
          canCheckout: false,
          canEnrollPrograms: false,
          canAccessPaidPrograms: false,
          canAccessProtectedNutrition: false,
        },
      };
    }

    const membership = await this.membershipProvider.getMembershipSnapshot(user._id, now);
    const state = resolveMemberState(membership, now);
    const hasActiveEntitlement = state === 'trialing' || state === 'active_paid';
    const canStartTrial = !membership.trialUsed && !hasActiveEntitlement;

    return {
      userId: user._id.toString(),
      role: user.role,
      accountStatus: user.accountStatus,
      emailVerified: true,
      snapshot: {
        state,
        emailVerified: true,
        canAccessBasicDashboard: true,
        canManageProfile: true,
        canLogManualWorkouts: true,
        canBrowsePublicPreviews: true,
        canRequestEmailChange: true,
        canStartTrial,
        canCheckout: true,
        canEnrollPrograms: true,
        canAccessPaidPrograms: hasActiveEntitlement,
        canAccessProtectedNutrition: hasActiveEntitlement,
      },
    };
  }

  private assertAccountActiveForMemberAction(resolved: ResolvedEntitlement): void {
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (resolved.role !== 'member') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'This capability is available only to authenticated member accounts.',
      );
    }
    if (resolved.snapshot.state === 'restricted' || !resolved.emailVerified) {
      throw new AppError(
        403,
        'EMAIL_VERIFICATION_REQUIRED',
        'Please verify your email address before accessing this feature.',
      );
    }
  }

  async checkProgramEnrollment(
    userId: string | Types.ObjectId,
    accessTier: ContentAccessTier,
    now = new Date(),
  ): Promise<EntitlementDecision> {
    const resolved = await this.resolveForUser(userId, now);
    const { snapshot } = resolved;

    if (resolved.accountStatus === 'suspended') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Your account has been suspended.',
        snapshot,
      };
    }
    if (resolved.accountStatus === 'deleted') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'ACCOUNT_DELETED',
        message: 'This account has been deleted.',
        snapshot,
      };
    }
    if (resolved.role !== 'member') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only member accounts can enrol in training programmes.',
        snapshot,
      };
    }
    // OD-02: Unverified members cannot enrol in free OR paid programmes.
    if (!resolved.emailVerified || snapshot.state === 'restricted') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify your email address before enrolling in any training programme.',
        snapshot,
      };
    }
    if (accessTier === 'free') {
      return {
        allowed: true,
        statusCode: 200,
        code: 'ENTITLEMENT_GRANTED',
        message: 'Access granted.',
        snapshot,
      };
    }
    if (accessTier === 'trial_or_paid' && snapshot.canAccessPaidPrograms) {
      return {
        allowed: true,
        statusCode: 200,
        code: 'ENTITLEMENT_GRANTED',
        message: 'Access granted.',
        snapshot,
      };
    }
    if (accessTier === 'paid_only' && snapshot.state === 'active_paid') {
      return {
        allowed: true,
        statusCode: 200,
        code: 'ENTITLEMENT_GRANTED',
        message: 'Access granted.',
        snapshot,
      };
    }

    return {
      allowed: false,
      statusCode: 403,
      code:
        snapshot.state === 'cancelled' || snapshot.state === 'expired'
          ? 'SUBSCRIPTION_INACTIVE'
          : 'ENTITLEMENT_REQUIRED',
      message: 'An active trial or paid membership is required to enrol in this programme.',
      snapshot,
    };
  }

  async checkNutritionAccess(
    userId: string | Types.ObjectId,
    accessTier: ContentAccessTier,
    now = new Date(),
  ): Promise<EntitlementDecision> {
    const resolved = await this.resolveForUser(userId, now);
    const { snapshot } = resolved;

    if (resolved.accountStatus === 'suspended') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Your account has been suspended.',
        snapshot,
      };
    }
    if (resolved.accountStatus === 'deleted') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'ACCOUNT_DELETED',
        message: 'This account has been deleted.',
        snapshot,
      };
    }
    if (accessTier === 'free') {
      return {
        allowed: true,
        statusCode: 200,
        code: 'ENTITLEMENT_GRANTED',
        message: 'Access granted.',
        snapshot,
      };
    }
    if (resolved.role !== 'member') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Protected member nutrition content requires a member entitlement.',
        snapshot,
      };
    }
    if (!resolved.emailVerified || snapshot.state === 'restricted') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify your email address before accessing protected nutrition guides.',
        snapshot,
      };
    }
    if (accessTier === 'trial_or_paid' && snapshot.canAccessProtectedNutrition) {
      return {
        allowed: true,
        statusCode: 200,
        code: 'ENTITLEMENT_GRANTED',
        message: 'Access granted.',
        snapshot,
      };
    }
    if (accessTier === 'paid_only' && snapshot.state === 'active_paid') {
      return {
        allowed: true,
        statusCode: 200,
        code: 'ENTITLEMENT_GRANTED',
        message: 'Access granted.',
        snapshot,
      };
    }

    return {
      allowed: false,
      statusCode: 403,
      code:
        snapshot.state === 'cancelled' || snapshot.state === 'expired'
          ? 'SUBSCRIPTION_INACTIVE'
          : 'ENTITLEMENT_REQUIRED',
      message: 'An active trial or paid membership is required to view full nutrition guides.',
      snapshot,
    };
  }

  async checkTrialEligibility(
    userId: string | Types.ObjectId,
    now = new Date(),
  ): Promise<EntitlementDecision> {
    const resolved = await this.resolveForUser(userId, now);
    const { snapshot } = resolved;

    if (resolved.accountStatus === 'suspended') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Your account has been suspended.',
        snapshot,
      };
    }
    if (resolved.accountStatus === 'deleted') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'ACCOUNT_DELETED',
        message: 'This account has been deleted.',
        snapshot,
      };
    }
    if (resolved.role !== 'member') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only member accounts are eligible for free trials.',
        snapshot,
      };
    }
    if (!resolved.emailVerified || snapshot.state === 'restricted') {
      return {
        allowed: false,
        statusCode: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Verify your email address before activating a free trial.',
        snapshot,
      };
    }
    if (snapshot.state === 'trialing' || snapshot.state === 'active_paid') {
      return {
        allowed: false,
        statusCode: 409,
        code: 'ACTIVE_SUBSCRIPTION_EXISTS',
        message: 'Your account already has an active trial or paid subscription.',
        snapshot,
      };
    }
    if (!snapshot.canStartTrial) {
      return {
        allowed: false,
        statusCode: 409,
        code: 'TRIAL_ALREADY_USED',
        message: 'Each member is eligible for one 7-day free trial only.',
        snapshot,
      };
    }

    return {
      allowed: true,
      statusCode: 200,
      code: 'TRIAL_ELIGIBLE',
      message: 'Member is eligible for a free trial.',
      snapshot,
    };
  }

  async assertCanAccessManualWorkouts(
    userId: string | Types.ObjectId,
  ): Promise<ResolvedEntitlement> {
    const resolved = await this.resolveForUser(userId);
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (!resolved.snapshot.canLogManualWorkouts) {
      throw new AppError(403, 'FORBIDDEN', 'Only member accounts can manage workout logs.');
    }
    return resolved;
  }

  async assertCanCheckout(userId: string | Types.ObjectId): Promise<ResolvedEntitlement> {
    const resolved = await this.resolveForUser(userId);
    this.assertAccountActiveForMemberAction(resolved);
    return resolved;
  }

  async assertCanRequestEmailChange(userId: string | Types.ObjectId): Promise<ResolvedEntitlement> {
    const resolved = await this.resolveForUser(userId);
    if (resolved.accountStatus === 'suspended') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
    }
    if (resolved.accountStatus === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DELETED', 'This account has been deleted.');
    }
    if (!resolved.emailVerified || resolved.accountStatus !== 'active') {
      throw new AppError(
        403,
        'EMAIL_VERIFICATION_REQUIRED',
        'Verify your current email address before requesting an email change.',
      );
    }
    return resolved;
  }
}
