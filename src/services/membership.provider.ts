import type { Types } from 'mongoose';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import type {
  MembershipProviderSnapshot,
  MembershipRecordStatus,
  MembershipStateProvider,
} from '@/services/entitlement.service';

const ENTITLING_STATUSES = ['trialing', 'active', 'past_due'] as const;

/**
 * Database-backed membership state for {@link EntitlementService}.
 *
 * Phase 5.3 shipped `defaultNullMembershipProvider`, which always reported
 * "no membership" because nothing was persisted yet. This replaces it with the
 * real read. It never *writes*: expiry is reported from the stored period
 * boundaries so a stale cron job can never be the reason a member keeps paid
 * access, and `EntitlementService` applies the `now` comparison itself.
 */
export class DatabaseMembershipProvider implements MembershipStateProvider {
  async getMembershipSnapshot(
    userId: Types.ObjectId,
    now: Date,
  ): Promise<MembershipProviderSnapshot> {
    const [entitling, trial] = await Promise.all([
      SubscriptionModel.findOne({ userId, status: { $in: ENTITLING_STATUSES } })
        .select('status trialStartedAt trialEndsAt currentPeriodEnd')
        .lean(),
      TrialConsumptionModel.findOne({ userId }).select('endsAt').lean(),
    ]);

    const trialUsed = trial !== null;

    if (entitling) {
      // A record still marked `trialing`/`active` whose window has closed is
      // reported as expired rather than entitling. The stored status is only
      // ever corrected by a verified event, so the boundary is authoritative.
      const trialOver =
        entitling.status === 'trialing' &&
        entitling.trialEndsAt !== null &&
        entitling.trialEndsAt <= now;
      const periodOver =
        entitling.status === 'active' &&
        entitling.currentPeriodEnd !== null &&
        entitling.currentPeriodEnd <= now;

      if (trialOver || periodOver) {
        return {
          subscriptionStatus: 'expired',
          trialUsed,
          trialEndsAt: entitling.trialEndsAt,
          currentPeriodEnd: entitling.currentPeriodEnd,
        };
      }

      return {
        subscriptionStatus: entitling.status as MembershipRecordStatus,
        trialUsed,
        trialEndsAt: entitling.trialEndsAt,
        currentPeriodEnd: entitling.currentPeriodEnd,
      };
    }

    // No entitling record: surface the most recent history row so the UI can
    // distinguish "never subscribed" from "cancelled" or "expired".
    const latest = await SubscriptionModel.findOne({ userId })
      .sort({ createdAt: -1 })
      .select('status trialEndsAt currentPeriodEnd')
      .lean();

    if (!latest || latest.status === 'pending') {
      return {
        subscriptionStatus: 'none',
        trialUsed,
        trialEndsAt: trial?.endsAt ?? null,
        currentPeriodEnd: null,
      };
    }

    return {
      subscriptionStatus: latest.status as MembershipRecordStatus,
      trialUsed,
      trialEndsAt: latest.trialEndsAt,
      currentPeriodEnd: latest.currentPeriodEnd,
    };
  }
}

export const databaseMembershipProvider: MembershipStateProvider = new DatabaseMembershipProvider();
