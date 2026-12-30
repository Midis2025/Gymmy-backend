import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';

export const MEMBERSHIP_PLAN_CODES = ['monthly', 'quarterly', 'annual'] as const;
export type MembershipPlanCode = (typeof MEMBERSHIP_PLAN_CODES)[number];

export const MEMBERSHIP_PLAN_STATUSES = ['active', 'archived'] as const;
export type MembershipPlanStatus = (typeof MEMBERSHIP_PLAN_STATUSES)[number];

/**
 * The only currency this system transacts in. Stored explicitly on every
 * monetary record rather than assumed, so a future currency addition cannot
 * silently reinterpret historical amounts.
 */
export const BILLING_CURRENCY = 'INR' as const;
export type BillingCurrency = typeof BILLING_CURRENCY;

export interface IMembershipPlan {
  _id: Types.ObjectId;
  code: MembershipPlanCode;
  name: string;
  description: string;
  /** Integer minor units (paise). Never a float: 399.00 rupees is 39900. */
  amountPaise: number;
  currency: BillingCurrency;
  intervalMonths: number;
  trialDays: number;
  features: string[];
  status: MembershipPlanStatus;
  sortOrder: number;
  /** Set only when Razorpay Subscriptions are provisioned for this plan. */
  razorpayPlanId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type MembershipPlanDocument = HydratedDocument<IMembershipPlan>;
export type MembershipPlanModelType = Model<IMembershipPlan>;

const membershipPlanSchema = new Schema<IMembershipPlan, MembershipPlanModelType>(
  {
    code: { type: String, required: true, enum: MEMBERSHIP_PLAN_CODES },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, trim: true, maxlength: 500 },
    amountPaise: {
      type: Number,
      required: true,
      // Razorpay rejects INR amounts below 100 paise.
      min: [100, 'amountPaise must be at least 100 (₹1.00)'],
      max: 100_000_000,
      validate: {
        validator: Number.isInteger,
        message: 'amountPaise must be an integer number of paise',
      },
    },
    currency: { type: String, required: true, enum: [BILLING_CURRENCY], default: BILLING_CURRENCY },
    intervalMonths: { type: Number, required: true, min: 1, max: 36 },
    trialDays: { type: Number, required: true, min: 0, max: 90, default: 0 },
    features: { type: [String], default: [] },
    status: {
      type: String,
      required: true,
      enum: MEMBERSHIP_PLAN_STATUSES,
      default: 'active',
    },
    sortOrder: { type: Number, required: true, default: 0 },
    razorpayPlanId: { type: String, default: null, trim: true, maxlength: 128 },
  },
  { collection: 'membership_plans', timestamps: true, strict: 'throw' },
);

membershipPlanSchema.index({ code: 1 }, { unique: true, name: 'unique_membership_plan_code' });
membershipPlanSchema.index({ status: 1, sortOrder: 1 });

export const MembershipPlanModel =
  (mongoose.models.MembershipPlan as MembershipPlanModelType | undefined) ??
  mongoose.model<IMembershipPlan, MembershipPlanModelType>('MembershipPlan', membershipPlanSchema);

export { membershipPlanSchema };
