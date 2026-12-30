import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';

/**
 * One execution of a background maintenance job.
 *
 * The record exists for two reasons beyond observability. First, the unique
 * partial index below means a second invocation cannot start while one is
 * running, so a scheduler that fires twice — or an operator who retries — does
 * not get two concurrent passes over the same records. Second, a job that
 * crashes leaves its record in `running` with a `startedAt`, which is what the
 * health endpoint reads to report a stuck job rather than silently showing the
 * last success.
 */
export const JOB_NAMES = [
  'subscription_expiry',
  'renewal_reminder',
  'payment_reconciliation',
  'enquiry_followup',
  'temporary_record_cleanup',
] as const;
export type JobName = (typeof JOB_NAMES)[number];

export const JOB_RUN_STATUSES = ['running', 'succeeded', 'failed'] as const;
export type JobRunStatus = (typeof JOB_RUN_STATUSES)[number];

export interface IJobRun {
  _id: Types.ObjectId;
  jobName: JobName;
  status: JobRunStatus;
  /** How the run was started. `manual` records the acting Super Admin. */
  trigger: 'scheduler' | 'manual';
  triggeredByUserId: Types.ObjectId | null;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
  /** Records examined. Bounded by the job's own batch cap. */
  examined: number;
  /** Records the job actually changed. */
  changed: number;
  /** Records the job declined to touch and is reporting instead. */
  skipped: number;
  /** Error *class* only; never a stack trace, which never leaves the logs. */
  failureCode: string | null;
  notes: string[];
  createdAt: Date;
  updatedAt: Date;
}

export type JobRunDocument = HydratedDocument<IJobRun>;
export type JobRunModelType = Model<IJobRun>;

const jobRunSchema = new Schema<IJobRun, JobRunModelType>(
  {
    jobName: { type: String, required: true, enum: JOB_NAMES, immutable: true },
    status: { type: String, required: true, enum: JOB_RUN_STATUSES, default: 'running' },
    trigger: { type: String, required: true, enum: ['scheduler', 'manual'], immutable: true },
    triggeredByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null, immutable: true },
    startedAt: { type: Date, required: true, immutable: true },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null, min: 0 },
    examined: { type: Number, required: true, min: 0, default: 0 },
    changed: { type: Number, required: true, min: 0, default: 0 },
    skipped: { type: Number, required: true, min: 0, default: 0 },
    failureCode: { type: String, default: null, trim: true, maxlength: 120 },
    notes: { type: [String], default: [] },
  },
  { collection: 'job_runs', timestamps: true, strict: 'throw' },
);

/**
 * Concurrency guard: at most one running execution per job name.
 *
 * This is what makes every job safe to invoke repeatedly. A second caller's
 * insert collides and is turned away with 409 rather than running a parallel
 * pass over the same documents.
 */
jobRunSchema.index(
  { jobName: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'running' },
    name: 'unique_running_job_per_name',
  },
);
jobRunSchema.index({ jobName: 1, startedAt: -1 });
jobRunSchema.index({ status: 1, startedAt: -1 });

export const JobRunModel =
  (mongoose.models.JobRun as JobRunModelType | undefined) ??
  mongoose.model<IJobRun, JobRunModelType>('JobRun', jobRunSchema);

export { jobRunSchema };
