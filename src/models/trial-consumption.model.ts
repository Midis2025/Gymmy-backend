import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';

export const TRIAL_SOURCES = ['internal_cardless', 'razorpay_mandate'] as const;
export type TrialSource = (typeof TRIAL_SOURCES)[number];

/**
 * One row per member who has ever consumed a free trial.
 *
 * This exists separately from `subscriptions` precisely so trial eligibility
 * survives subscription deletion, cancellation or expiry: eligibility is a
 * fact about the account's history, not about its current subscription.
 */
export interface ITrialConsumption extends ITestDataMarker {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  subscriptionId: Types.ObjectId | null;
  source: TrialSource;
  startedAt: Date;
  endsAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type TrialConsumptionDocument = HydratedDocument<ITrialConsumption>;
export type TrialConsumptionModelType = Model<ITrialConsumption>;

const trialConsumptionSchema = new Schema<ITrialConsumption, TrialConsumptionModelType>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription', default: null },
    source: { type: String, required: true, enum: TRIAL_SOURCES, immutable: true },
    startedAt: { type: Date, required: true, immutable: true },
    endsAt: { type: Date, required: true },
  },
  { collection: 'trial_consumptions', timestamps: true, strict: 'throw' },
);

/** The database-level guarantee that one member can consume only one trial. */

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(trialConsumptionSchema);

trialConsumptionSchema.index(
  { userId: 1 },
  { unique: true, name: 'unique_trial_consumption_per_user' },
);

export const TrialConsumptionModel =
  (mongoose.models.TrialConsumption as TrialConsumptionModelType | undefined) ??
  mongoose.model<ITrialConsumption, TrialConsumptionModelType>(
    'TrialConsumption',
    trialConsumptionSchema,
  );

export { trialConsumptionSchema };
