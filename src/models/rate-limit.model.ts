import mongoose, { Schema, type HydratedDocument, type Model } from 'mongoose';

export interface IRateLimitBucket {
  _id: string;
  count: number;
  expiresAt: Date;
}

export type RateLimitDocument = HydratedDocument<IRateLimitBucket>;
export type RateLimitModelType = Model<IRateLimitBucket>;

const rateLimitSchema = new Schema<IRateLimitBucket, RateLimitModelType>(
  {
    _id: {
      type: String,
      required: true,
      maxlength: 256,
    },
    count: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    collection: 'rate_limits',
    versionKey: false,
  },
);

rateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimitModel =
  (mongoose.models.RateLimit as RateLimitModelType | undefined) ??
  mongoose.model<IRateLimitBucket, RateLimitModelType>('RateLimit', rateLimitSchema);

export { rateLimitSchema };
