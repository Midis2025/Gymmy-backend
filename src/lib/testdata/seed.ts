import type { Types } from 'mongoose';
import { hashPassword } from '@/lib/auth/password.utils';
import { AdminNoteModel } from '@/models/admin-note.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { PaymentModel } from '@/models/payment.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import {
  ProgramModel,
  type ContentAccessTier,
  type ProgramEnvironment,
  type ProgramLevel,
} from '@/models/program.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import { UserModel } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';
import { TEST_DATA_BATCH_ID, TEST_DATA_SEED_SOURCE, type TestDataCategory } from './marker';

/**
 * Deterministic synthetic data for the development database.
 *
 * Three properties make this safe to run repeatedly:
 *
 * **Marked at the source.** Every document carries `isTestData: true` and the
 * batch identifier. The marker is written here and nowhere else: no validation
 * schema in the application accepts it, and the fields are immutable, so a
 * request cannot set it on a genuine record or clear it on a synthetic one.
 *
 * **Idempotent.** Members are keyed on their fictional address. A member who
 * already exists is left exactly as they are and counted as `existing`; their
 * associated records are not duplicated.
 *
 * **Fictional.** Addresses are on `.test`, which RFC 2606 reserves and which
 * therefore can never resolve or receive mail. No real person's details appear
 * anywhere, and nothing here sends a message or touches a payment provider.
 *
 * Payments created here are *records*, not transactions. No order exists at
 * Razorpay, no money moved, and `signatureVerifiedAt` is set only where the
 * fixture is meant to represent an already-verified payment for reporting
 * purposes \u2014 which is why every synthetic payment also carries the marker,
 * so a reader can always separate it from a real one.
 */

/** Fixed password for every synthetic account. Development only. */
export const SYNTHETIC_PASSWORD = 'SyntheticTest!2026';

/** Fictional domain. RFC 2606 reserves `.test`: it can never be delivered to. */
const DOMAIN = 'synthetic.test';

export interface SeedSummary {
  batchId: string;
  members: { created: number; existing: number };
  records: {
    enrollments: number;
    workoutLogs: number;
    subscriptions: number;
    payments: number;
    trials: number;
    enquiries: number;
    adminNotes: number;
  };
  notes: string[];
}

type FitnessLevel = 'Beginner' | 'Intermediate' | 'Advanced';
type PreferredEnvironment = 'Gym' | 'Home' | 'Hybrid';

/** What membership state a synthetic member is in. */
type MembershipShape =
  'none' | 'trialing' | 'active_monthly' | 'active_annual' | 'expired' | 'cancelled';

interface SyntheticMemberSpec {
  handle: string;
  name: string;
  fitnessLevel: FitnessLevel;
  preferredEnvironment: PreferredEnvironment;
  weeklyGoalSessions: number;
  emailVerified: boolean;
  accountStatus: 'active' | 'suspended' | 'pending_verification';
  membership: MembershipShape;
  /** How many programme enrolments, and whether the first is complete. */
  enrollments: number;
  completedEnrollment: boolean;
  workoutLogs: number;
  enquiries: number;
  adminNotes: number;
}

/**
 * Eighteen members spanning every state the dashboard has to render.
 *
 * Written out rather than generated so the set is reviewable: a reader can see
 * at a glance that a suspended member, an unverified one, a trialist, a
 * cancelled subscriber and an expired one all exist.
 */
export const SYNTHETIC_MEMBERS: readonly SyntheticMemberSpec[] = [
  {
    handle: 'aarav.beginner',
    name: 'Aarav Mehta',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 3,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'active_monthly',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 12,
    enquiries: 1,
    adminNotes: 1,
  },
  {
    handle: 'bhavna.home',
    name: 'Bhavna Rao',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Home',
    weeklyGoalSessions: 2,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'trialing',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 4,
    enquiries: 0,
    adminNotes: 0,
  },
  {
    handle: 'chirag.hybrid',
    name: 'Chirag Nair',
    fitnessLevel: 'Intermediate',
    preferredEnvironment: 'Hybrid',
    weeklyGoalSessions: 4,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'active_annual',
    enrollments: 2,
    completedEnrollment: true,
    workoutLogs: 28,
    enquiries: 2,
    adminNotes: 1,
  },
  {
    handle: 'divya.advanced',
    name: 'Divya Krishnan',
    fitnessLevel: 'Advanced',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 5,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'active_annual',
    enrollments: 2,
    completedEnrollment: true,
    workoutLogs: 44,
    enquiries: 0,
    adminNotes: 2,
  },
  {
    handle: 'esha.unverified',
    name: 'Esha Pillai',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Home',
    weeklyGoalSessions: 2,
    emailVerified: false,
    accountStatus: 'pending_verification',
    membership: 'none',
    enrollments: 0,
    completedEnrollment: false,
    workoutLogs: 0,
    enquiries: 1,
    adminNotes: 0,
  },
  {
    handle: 'farhan.lapsed',
    name: 'Farhan Qureshi',
    fitnessLevel: 'Intermediate',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 3,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'expired',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 9,
    enquiries: 1,
    adminNotes: 1,
  },
  {
    handle: 'gauri.cancelled',
    name: 'Gauri Deshpande',
    fitnessLevel: 'Intermediate',
    preferredEnvironment: 'Hybrid',
    weeklyGoalSessions: 4,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'cancelled',
    enrollments: 1,
    completedEnrollment: true,
    workoutLogs: 21,
    enquiries: 0,
    adminNotes: 1,
  },
  {
    handle: 'harsh.suspended',
    name: 'Harsh Vora',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 3,
    emailVerified: true,
    accountStatus: 'suspended',
    membership: 'expired',
    enrollments: 0,
    completedEnrollment: false,
    workoutLogs: 3,
    enquiries: 2,
    adminNotes: 2,
  },
  {
    handle: 'ishita.trial',
    name: 'Ishita Banerjee',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Home',
    weeklyGoalSessions: 2,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'trialing',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 2,
    enquiries: 1,
    adminNotes: 0,
  },
  {
    handle: 'jatin.monthly',
    name: 'Jatin Saxena',
    fitnessLevel: 'Intermediate',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 4,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'active_monthly',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 16,
    enquiries: 0,
    adminNotes: 0,
  },
  {
    handle: 'kavya.returning',
    name: 'Kavya Iyer',
    fitnessLevel: 'Advanced',
    preferredEnvironment: 'Hybrid',
    weeklyGoalSessions: 5,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'active_monthly',
    enrollments: 2,
    completedEnrollment: true,
    workoutLogs: 35,
    enquiries: 1,
    adminNotes: 1,
  },
  {
    handle: 'lalit.quiet',
    name: 'Lalit Chauhan',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Home',
    weeklyGoalSessions: 2,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'none',
    enrollments: 0,
    completedEnrollment: false,
    workoutLogs: 0,
    enquiries: 0,
    adminNotes: 0,
  },
  {
    handle: 'meera.consistent',
    name: 'Meera Joshi',
    fitnessLevel: 'Intermediate',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 4,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'active_annual',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 31,
    enquiries: 1,
    adminNotes: 0,
  },
  {
    handle: 'nikhil.unverified',
    name: 'Nikhil Bose',
    fitnessLevel: 'Advanced',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 5,
    emailVerified: false,
    accountStatus: 'pending_verification',
    membership: 'none',
    enrollments: 0,
    completedEnrollment: false,
    workoutLogs: 0,
    enquiries: 0,
    adminNotes: 0,
  },
  {
    handle: 'oindrila.home',
    name: 'Oindrila Sen',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Home',
    weeklyGoalSessions: 3,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'trialing',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 6,
    enquiries: 2,
    adminNotes: 1,
  },
  {
    handle: 'pranav.expired',
    name: 'Pranav Kulkarni',
    fitnessLevel: 'Intermediate',
    preferredEnvironment: 'Hybrid',
    weeklyGoalSessions: 3,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'expired',
    enrollments: 1,
    completedEnrollment: true,
    workoutLogs: 18,
    enquiries: 0,
    adminNotes: 0,
  },
  {
    handle: 'rhea.advanced',
    name: 'Rhea Fernandes',
    fitnessLevel: 'Advanced',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 6,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'active_annual',
    enrollments: 2,
    completedEnrollment: true,
    workoutLogs: 52,
    enquiries: 1,
    adminNotes: 2,
  },
  {
    handle: 'sahil.new',
    name: 'Sahil Grewal',
    fitnessLevel: 'Beginner',
    preferredEnvironment: 'Gym',
    weeklyGoalSessions: 3,
    emailVerified: true,
    accountStatus: 'active',
    membership: 'none',
    enrollments: 1,
    completedEnrollment: false,
    workoutLogs: 1,
    enquiries: 1,
    adminNotes: 0,
  },
];

/**
 * Deterministic pseudo-random numbers.
 *
 * Seeded from the member's handle, so the same member always gets the same
 * shape of history no matter what order the seed runs in or how many times.
 */
function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY_MS = 86_400_000;
const WORKOUT_CATEGORY_POOL = ['Strength', 'Cardio', 'Mobility', 'Other'] as const;
const ENQUIRY_TYPE_POOL = ['general', 'program', 'membership', 'support'] as const;
const ENQUIRY_STATUS_POOL = ['new', 'open', 'awaiting_member', 'resolved'] as const;
const NOTE_CATEGORY_POOL = ['general', 'support', 'billing', 'compliance'] as const;

/** Fields every synthetic document carries. */
function marker(category: TestDataCategory) {
  return {
    isTestData: true,
    testDataBatchId: TEST_DATA_BATCH_ID,
    testDataSeedSource: TEST_DATA_SEED_SOURCE,
    testDataCategory: category,
  };
}

export interface SeedOptions {
  /** Fixed "now", so a run's relative dates are reproducible within a test. */
  now?: Date;
}

export async function seedTestData(options: SeedOptions = {}): Promise<SeedSummary> {
  const now = options.now ?? new Date();
  const notes: string[] = [];

  const summary: SeedSummary = {
    batchId: TEST_DATA_BATCH_ID,
    members: { created: 0, existing: 0 },
    records: {
      enrollments: 0,
      workoutLogs: 0,
      subscriptions: 0,
      payments: 0,
      trials: 0,
      enquiries: 0,
      adminNotes: 0,
    },
    notes,
  };

  // Shared catalogue content is read, never created or modified here: synthetic
  // members enrol in whatever real programmes exist.
  const programmes = await ProgramModel.find({ status: 'published' })
    .select({
      slug: 1,
      title: 1,
      level: 1,
      category: 1,
      environment: 1,
      accessTier: 1,
      sessions: 1,
    })
    .sort({ sortOrder: 1, slug: 1 })
    .limit(10)
    .lean<
      {
        _id: Types.ObjectId;
        slug: string;
        title: string;
        level: ProgramLevel;
        category: string;
        environment: ProgramEnvironment;
        accessTier: ContentAccessTier;
        sessions: { sessionKey: string }[];
      }[]
    >();

  if (programmes.length === 0) {
    notes.push('NO_PUBLISHED_PROGRAMMES: enrolments and programme workouts were skipped.');
  }

  const plans = await MembershipPlanModel.find({})
    .select({ code: 1, name: 1, amountPaise: 1, intervalMonths: 1 })
    .lean<
      {
        _id: Types.ObjectId;
        code: string;
        name: string;
        amountPaise: number;
        intervalMonths: number;
      }[]
    >();
  const planByCode = new Map(plans.map((p) => [p.code, p]));

  if (plans.length === 0) {
    notes.push('NO_MEMBERSHIP_PLANS: run db:seed-plans first for full billing fixtures.');
  }

  const passwordHash = await hashPassword(SYNTHETIC_PASSWORD);

  for (const spec of SYNTHETIC_MEMBERS) {
    const email = `${spec.handle}@${DOMAIN}`;
    const rand = seededRandom(spec.handle);

    const existing = await UserModel.findOne({ email }).select({ _id: 1, isTestData: 1 }).lean<{
      _id: Types.ObjectId;
      isTestData?: boolean;
    }>();

    if (existing) {
      // A genuine account that happens to hold this address is never touched
      // and never relabelled: the marker is not something a seed may grant.
      if (existing.isTestData !== true) {
        notes.push(`SKIPPED_GENUINE_ACCOUNT: ${email} exists and is not marked as test data.`);
      }
      summary.members.existing += 1;
      continue;
    }

    const createdAt = new Date(now.getTime() - Math.floor(rand() * 180 + 5) * DAY_MS);
    const user = await UserModel.create({
      name: spec.name,
      email,
      passwordHash,
      role: 'member',
      accountStatus: spec.accountStatus,
      emailVerified: spec.emailVerified,
      emailVerifiedAt: spec.emailVerified ? createdAt : null,
      fitnessLevel: spec.fitnessLevel,
      preferredEnvironment: spec.preferredEnvironment,
      weeklyGoalSessions: spec.weeklyGoalSessions,
      ...marker('member'),
    });
    summary.members.created += 1;

    const userId = user._id;

    // --- programme enrolments -----------------------------------------
    const enrolled: { programId: Types.ObjectId; slug: string; title: string }[] = [];
    for (let i = 0; i < Math.min(spec.enrollments, programmes.length); i++) {
      const programme = programmes[i % programmes.length];
      if (!programme) break;
      const isComplete = i === 0 && spec.completedEnrollment;
      const totalSessions = Math.max(programme.sessions.length, 1);
      const completedKeys = isComplete
        ? programme.sessions.map((s) => s.sessionKey)
        : programme.sessions
            .slice(0, Math.floor(totalSessions * rand() * 0.6))
            .map((s) => s.sessionKey);

      await ProgramEnrollmentModel.create({
        userId,
        programId: programme._id,
        programSlugSnapshot: programme.slug,
        programTitleSnapshot: programme.title,
        programLevelSnapshot: programme.level,
        programCategorySnapshot: programme.category,
        programEnvironmentSnapshot: programme.environment,
        accessTierSnapshot: programme.accessTier,
        totalSessionsSnapshot: totalSessions,
        // Only one enrolment per member may be active: the partial unique index
        // enforces it, so later enrolments are completed or archived.
        status: isComplete ? 'completed' : i === 0 ? 'active' : 'archived',
        currentWeek: isComplete ? 1 : Math.max(1, Math.ceil(completedKeys.length / 3)),
        completedSessionKeys: completedKeys,
        completedCount: completedKeys.length,
        lastSessionCompletedAt: completedKeys.length > 0 ? new Date(now.getTime() - DAY_MS) : null,
        startedAt: createdAt,
        completedAt: isComplete ? new Date(now.getTime() - 2 * DAY_MS) : null,
        ...marker('enrollment'),
      });
      summary.records.enrollments += 1;
      enrolled.push({ programId: programme._id, slug: programme.slug, title: programme.title });
    }

    // --- workout logs ---------------------------------------------------
    for (let i = 0; i < spec.workoutLogs; i++) {
      const daysAgo = Math.floor(rand() * 90) + 1;
      const category = WORKOUT_CATEGORY_POOL[i % WORKOUT_CATEGORY_POOL.length] ?? 'Other';
      const reps = 8 + Math.floor(rand() * 7);
      const weight = 20 + Math.floor(rand() * 60);
      await WorkoutLogModel.create({
        userId,
        source: 'manual',
        title: `${category} session ${String(i + 1)}`,
        category,
        performedAt: new Date(now.getTime() - daysAgo * DAY_MS),
        durationMinutes: 30 + Math.floor(rand() * 40),
        perceivedEffort: 4 + Math.floor(rand() * 6),
        completed: true,
        exercises: [
          {
            name: category === 'Cardio' ? 'Intervals' : 'Compound lift',
            sets: [
              { reps, weightKg: category === 'Cardio' ? null : weight },
              { reps, weightKg: category === 'Cardio' ? null : weight },
            ],
          },
        ],
        ...marker('workout'),
      });
      summary.records.workoutLogs += 1;
    }

    // --- membership, subscription and payments ---------------------------
    await seedMembership(spec, userId, now, planByCode, summary);

    // --- enquiries --------------------------------------------------------
    for (let i = 0; i < spec.enquiries; i++) {
      const status = ENQUIRY_STATUS_POOL[i % ENQUIRY_STATUS_POOL.length] ?? 'new';
      const type =
        ENQUIRY_TYPE_POOL[(i + spec.handle.length) % ENQUIRY_TYPE_POOL.length] ?? 'general';
      const openedAt = new Date(now.getTime() - Math.floor(rand() * 40 + 1) * DAY_MS);
      await EnquiryModel.create({
        type,
        name: spec.name,
        email,
        subject: `Synthetic ${type} enquiry ${String(i + 1)}`,
        message: `This is synthetic test content generated by the development seed for ${spec.name}. It is not a real enquiry and needs no reply.`,
        referenceSlug: enrolled[0]?.slug ?? null,
        status,
        priority: i === 0 ? 'normal' : 'low',
        submittedByUserId: userId,
        resolvedAt: status === 'resolved' ? new Date(now.getTime() - DAY_MS) : null,
        resolutionSummary: status === 'resolved' ? 'Closed by the development seed.' : null,
        followUpAt: status === 'awaiting_member' ? new Date(now.getTime() + 3 * DAY_MS) : null,
        createdAt: openedAt,
        ...marker('enquiry'),
      });
      summary.records.enquiries += 1;
    }

    // --- administrative notes ---------------------------------------------
    for (let i = 0; i < spec.adminNotes; i++) {
      await AdminNoteModel.create({
        memberId: userId,
        // Authored by the member themselves in the fixture: the seed has no
        // administrator to act as, and inventing one would misattribute a note
        // to a real person's account.
        authorUserId: userId,
        authorNameSnapshot: 'Development seed',
        authorRoleSnapshot: 'super_admin',
        category: NOTE_CATEGORY_POOL[i % NOTE_CATEGORY_POOL.length] ?? 'general',
        body: `Synthetic administrative note ${String(i + 1)} for ${spec.name}. Generated by the development seed.`,
        status: 'active',
        ...marker('admin_note'),
      });
      summary.records.adminNotes += 1;
    }
  }

  return summary;
}

/**
 * Creates the subscription, trial and payment records for one member.
 *
 * The invariants the database enforces are respected here rather than worked
 * around: at most one active subscription per member, at most one trial
 * consumption, and a payment idempotency key that is unique per user.
 */
async function seedMembership(
  spec: SyntheticMemberSpec,
  userId: Types.ObjectId,
  now: Date,
  planByCode: Map<
    string,
    { _id: Types.ObjectId; code: string; name: string; amountPaise: number; intervalMonths: number }
  >,
  summary: SeedSummary,
): Promise<void> {
  if (spec.membership === 'none') return;

  if (spec.membership === 'trialing') {
    const startedAt = new Date(now.getTime() - 3 * DAY_MS);
    const endsAt = new Date(now.getTime() + 4 * DAY_MS);
    const subscription = await SubscriptionModel.create({
      userId,
      kind: 'trial_internal',
      status: 'trialing',
      trialStartedAt: startedAt,
      trialEndsAt: endsAt,
      ...marker('subscription'),
    });
    summary.records.subscriptions += 1;

    await TrialConsumptionModel.create({
      userId,
      subscriptionId: subscription._id,
      source: 'internal_cardless',
      startedAt,
      endsAt,
      ...marker('trial'),
    });
    summary.records.trials += 1;
    return;
  }

  const planCode = spec.membership === 'active_annual' ? 'annual' : 'monthly';
  const plan = planByCode.get(planCode);
  const amountPaise = plan?.amountPaise ?? (planCode === 'annual' ? 399_900 : 39_900);
  const intervalMonths = plan?.intervalMonths ?? (planCode === 'annual' ? 12 : 1);

  const periodStart = new Date(now.getTime() - 20 * DAY_MS);
  const periodEnd = new Date(periodStart.getTime() + intervalMonths * 30 * DAY_MS);

  const status =
    spec.membership === 'expired'
      ? 'expired'
      : spec.membership === 'cancelled'
        ? 'cancelled'
        : 'active';

  const subscription = await SubscriptionModel.create({
    userId,
    planId: plan?._id ?? null,
    planCodeSnapshot: plan ? planCode : null,
    planNameSnapshot: plan?.name ?? null,
    amountPaiseSnapshot: amountPaise,
    intervalMonthsSnapshot: intervalMonths,
    kind: 'paid_order',
    status,
    currentPeriodStart: periodStart,
    currentPeriodEnd: status === 'expired' ? new Date(now.getTime() - 2 * DAY_MS) : periodEnd,
    activatedAt: periodStart,
    cancelAtPeriodEnd: spec.membership === 'cancelled',
    cancelledAt: spec.membership === 'cancelled' ? new Date(now.getTime() - 5 * DAY_MS) : null,
    cancellationReason: spec.membership === 'cancelled' ? 'Synthetic fixture cancellation.' : null,
    expiredAt: status === 'expired' ? new Date(now.getTime() - 2 * DAY_MS) : null,
    ...marker('subscription'),
  });
  summary.records.subscriptions += 1;

  // A settled payment record. No provider order exists; the marker is what
  // keeps this distinguishable from a real collection in every report.
  const payment = await PaymentModel.create({
    userId,
    subscriptionId: subscription._id,
    planId: plan?._id ?? null,
    planCodeSnapshot: plan ? planCode : null,
    planNameSnapshot: plan?.name ?? null,
    amountPaise,
    status: 'captured',
    provider: 'razorpay',
    providerOrderId: null,
    providerPaymentId: null,
    signatureVerifiedAt: null,
    verifiedBy: null,
    method: null,
    capturedAt: periodStart,
    idempotencyKey: `synthetic-${spec.handle}-1`,
    ...marker('payment'),
  });

  summary.records.payments += 1;

  await SubscriptionModel.updateOne(
    { _id: subscription._id },
    { $set: { latestPaymentId: payment._id } },
  );

  // A failed attempt too, so the failed-payment view has something in it.
  if (spec.membership === 'expired') {
    await PaymentModel.create({
      userId,
      subscriptionId: subscription._id,
      amountPaise,
      status: 'failed',
      provider: 'razorpay',
      failureCode: 'SYNTHETIC_FIXTURE_FAILURE',
      failureSource: 'development_seed',
      idempotencyKey: `synthetic-${spec.handle}-2`,
      ...marker('payment'),
    });
    summary.records.payments += 1;
  }
}
