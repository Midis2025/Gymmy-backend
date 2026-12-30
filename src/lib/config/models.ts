import { AdminInvitationModel } from '@/models/admin-invitation.model';
import { AdminNoteModel } from '@/models/admin-note.model';
import { AuditLogModel } from '@/models/audit-log.model';
import { EmailDeliveryModel } from '@/models/email-delivery.model';
import { EnquiryModel } from '@/models/enquiry.model';
import { JobRunModel } from '@/models/job-run.model';
import { MembershipPlanModel } from '@/models/membership-plan.model';
import { NutritionGuideModel } from '@/models/nutrition-guide.model';
import { PaymentModel } from '@/models/payment.model';
import { PaymentWebhookEventModel } from '@/models/payment-webhook-event.model';
import { ProgramEnrollmentModel } from '@/models/program-enrollment.model';
import { ProgramModel } from '@/models/program.model';
import { RateLimitModel } from '@/models/rate-limit.model';
import { RefreshRecoveryModel } from '@/models/refresh-recovery.model';
import { RefundRequestModel } from '@/models/refund-request.model';
import { SessionModel } from '@/models/session.model';
import { SubscriptionModel } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import { UserModel } from '@/models/user.model';
import { WorkoutLogModel } from '@/models/workout-log.model';

/**
 * Every Mongoose model that belongs to the Phase 1 core schema.
 *
 * This is the single source of truth for index initialization: a model that is
 * absent here has no index guarantee, because nothing else walks the schema.
 * `AdminInvitation` and `RateLimit` were previously reachable only as an
 * incidental import side effect, which is why they are listed explicitly now.
 */
export const registeredModels = {
  User: UserModel,
  Session: SessionModel,
  RefreshRecovery: RefreshRecoveryModel,
  AuditLog: AuditLogModel,
  AdminInvitation: AdminInvitationModel,
  AdminNote: AdminNoteModel,
  Enquiry: EnquiryModel,
  EmailDelivery: EmailDeliveryModel,
  JobRun: JobRunModel,
  RateLimit: RateLimitModel,
  Program: ProgramModel,
  NutritionGuide: NutritionGuideModel,
  ProgramEnrollment: ProgramEnrollmentModel,
  WorkoutLog: WorkoutLogModel,
  MembershipPlan: MembershipPlanModel,
  Subscription: SubscriptionModel,
  Payment: PaymentModel,
  PaymentWebhookEvent: PaymentWebhookEventModel,
  TrialConsumption: TrialConsumptionModel,
  RefundRequest: RefundRequestModel,
} as const;

export {
  AdminInvitationModel,
  AdminNoteModel,
  EmailDeliveryModel,
  EnquiryModel,
  JobRunModel,
  RefundRequestModel,
  MembershipPlanModel,
  PaymentModel,
  PaymentWebhookEventModel,
  SubscriptionModel,
  TrialConsumptionModel,
  AuditLogModel,
  NutritionGuideModel,
  ProgramEnrollmentModel,
  ProgramModel,
  RateLimitModel,
  RefreshRecoveryModel,
  SessionModel,
  UserModel,
  WorkoutLogModel,
};

/**
 * Structural view of the parts of a Mongoose model this module uses. Declaring
 * it keeps `coreModels` strongly typed without widening to `any`, which the
 * strict ESLint configuration forbids.
 */
interface IndexableModel {
  readonly modelName: string;
  syncIndexes(): Promise<unknown>;
  createIndexes(): Promise<unknown>;
}

const coreModels: readonly IndexableModel[] = Object.values(registeredModels);

export class IndexInitializationError extends Error {
  public readonly modelName: string;

  constructor(modelName: string, cause: unknown) {
    super(`Failed to initialize indexes for model "${modelName}".`);
    this.name = 'IndexInitializationError';
    this.modelName = modelName;
    this.cause = cause;
  }
}

/**
 * Reconciling index synchronisation for every core model.
 *
 * `syncIndexes()` creates missing indexes **and drops indexes that are no
 * longer declared in the schema**. That is useful for a deliberate operation
 * where the schema is authoritative — the bootstrap CLI and the test harness —
 * but it is destructive, so it is never run automatically on a request path.
 * Use {@link createCoreIndexes} there instead.
 *
 * Rejects on the first failure; it never resolves on a partial result.
 */
export async function ensureCoreIndexes(): Promise<void> {
  for (const model of coreModels) {
    try {
      await model.syncIndexes();
    } catch (err) {
      throw new IndexInitializationError(model.modelName, err);
    }
  }
}

/**
 * Additive, idempotent index creation for the serverless request path.
 *
 * `createIndexes()` creates whatever is missing and leaves everything else
 * alone — it never drops an index, so it is safe to run concurrently from many
 * serverless instances and safe to run against a database that holds live data.
 * MongoDB treats a request to build an index that already exists as a no-op, so
 * the warm-path cost is effectively zero.
 *
 * Rejects with {@link IndexInitializationError} naming the offending model, so
 * a partial failure can never be mistaken for success by the caller.
 */
export async function createCoreIndexes(): Promise<void> {
  for (const model of coreModels) {
    try {
      await model.createIndexes();
    } catch (err) {
      throw new IndexInitializationError(model.modelName, err);
    }
  }
}
