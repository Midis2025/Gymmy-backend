import type { Types } from 'mongoose';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import type { JobName } from '@/models/job-run.model';

/**
 * What a job did.
 *
 * `skipped` is as important as `changed`: a job that found work it declined to
 * touch must say so rather than report a quiet success. `notes` carries codes
 * and counts, never record contents and never a stack trace.
 */
export interface JobOutcome {
  examined: number;
  changed: number;
  skipped: number;
  notes: string[];
}

export interface JobContext {
  env: AppEnv;
  logger?: Logger;
  /** Fixed at the start of the run so every comparison inside it agrees. */
  now: Date;
  /** Hard cap on records one run may touch. */
  batchLimit: number;
}

export type JobHandler = (ctx: JobContext) => Promise<JobOutcome>;

export interface JobDescriptor {
  name: JobName;
  description: string;
  handler: JobHandler;
}

export interface JobRunSummary {
  jobName: JobName;
  status: 'succeeded' | 'failed';
  trigger: 'scheduler' | 'manual';
  triggeredByUserId: Types.ObjectId | null;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  examined: number;
  changed: number;
  skipped: number;
  failureCode: string | null;
  notes: string[];
}

export const EMPTY_OUTCOME: JobOutcome = { examined: 0, changed: 0, skipped: 0, notes: [] };
