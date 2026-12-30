import { Types } from 'mongoose';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';
import { JobRunModel, JOB_NAMES, type JobName } from '@/models/job-run.model';
import type { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import { EnquiryMailService } from '@/services/enquiry-mail.service';
import type { AuthContext } from '@/types/api';
import { runEnquiryFollowup } from './enquiry-followup.job';
import { runPaymentReconciliation } from './payment-reconciliation.job';
import {
  runRenewalReminder,
  UnconfiguredRenewalNotifier,
  type RenewalNotifier,
} from './renewal-reminder.job';
import { runSubscriptionExpiry } from './subscription-expiry.job';
import { runTemporaryRecordCleanup } from './temporary-record-cleanup.job';
import { EMPTY_OUTCOME, type JobContext, type JobOutcome, type JobRunSummary } from './types';

/** Hard cap on records one run may touch, so a run cannot grow without limit. */
export const DEFAULT_BATCH_LIMIT = 500;

export const JOB_DESCRIPTIONS: Record<JobName, string> = {
  subscription_expiry: 'Marks subscriptions expired once their period or trial has ended.',
  renewal_reminder: 'Reminds members whose paid period ends within a week.',
  payment_reconciliation:
    'Closes orders the provider never saw and reports the rest for provider confirmation.',
  enquiry_followup: 'Sends the reminder for every enquiry follow-up that has come due.',
  temporary_record_cleanup:
    'Removes dead sessions and expired single-use token hashes. Never financial records.',
};

export interface JobRunnerOverrides {
  renewalNotifier?: RenewalNotifier;
  mailService?: EnquiryMailService;
}

export interface JobHealthEntry {
  jobName: JobName;
  description: string;
  lastStatus: 'running' | 'succeeded' | 'failed' | 'never_run';
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastDurationMs: number | null;
  lastChanged: number | null;
  lastFailureCode: string | null;
  isRunning: boolean;
}

/**
 * Runs the platform's background jobs.
 *
 * Three properties matter more than what the jobs themselves do:
 *
 * **Authorized.** Every run goes through `run`, which demands a Super Admin for
 * a manual trigger. There is no unauthenticated path to any job.
 *
 * **Singular.** A run is claimed by inserting a `job_runs` row with status
 * `running`, against the partial unique index `unique_running_job_per_name`. A
 * second attempt while one is in flight collides on that index and is refused
 * with 409 rather than running the job twice. The database is the lock; no
 * in-process flag is involved, so it holds across serverless instances too.
 *
 * **Recoverable.** The claim row is always settled \u2014 to `succeeded` or to
 * `failed` with an error *class* \u2014 in a `finally`, so a crashed job cannot
 * leave a permanent lock that blocks every future run. Stack traces go to the
 * logger and never into the record or an API response.
 */
export class JobRunnerService {
  private readonly renewalNotifier: RenewalNotifier;
  private readonly mailService: EnquiryMailService;

  constructor(
    private readonly env: AppEnv,
    private readonly audit: AuditLogService,
    private readonly logger?: Logger,
    overrides: JobRunnerOverrides = {},
  ) {
    this.renewalNotifier = overrides.renewalNotifier ?? new UnconfiguredRenewalNotifier();
    this.mailService = overrides.mailService ?? new EnquiryMailService(env, logger);
  }

  private assertSuperAdmin(auth: AuthContext): void {
    if (auth.role !== 'super_admin') {
      throw new AppError(
        403,
        'SUPER_ADMIN_REQUIRED',
        'Running a background job is restricted to Super Admins.',
      );
    }
  }

  private async execute(jobName: JobName, ctx: JobContext): Promise<JobOutcome> {
    switch (jobName) {
      case 'subscription_expiry':
        return runSubscriptionExpiry(ctx);
      case 'renewal_reminder':
        return runRenewalReminder(ctx, this.renewalNotifier);
      case 'payment_reconciliation':
        return runPaymentReconciliation(ctx);
      case 'enquiry_followup':
        return runEnquiryFollowup(ctx, this.mailService);
      case 'temporary_record_cleanup':
        return runTemporaryRecordCleanup(ctx);
    }
  }

  /**
   * Runs one job to completion.
   *
   * `batchLimit` is capped by the service rather than taken from the caller at
   * face value, so a request cannot ask for an unbounded run.
   */
  async run(
    auth: AuthContext,
    jobName: JobName,
    options: { batchLimit?: number } = {},
    meta?: RequestMetaContext,
  ): Promise<JobRunSummary> {
    this.assertSuperAdmin(auth);

    const batchLimit = Math.min(Math.max(options.batchLimit ?? DEFAULT_BATCH_LIMIT, 1), 5_000);
    const startedAt = new Date();

    let claimId: Types.ObjectId;
    try {
      const claim = await JobRunModel.create({
        jobName,
        status: 'running',
        trigger: 'manual',
        triggeredByUserId: new Types.ObjectId(auth.userId),
        startedAt,
      });
      claimId = claim._id;
    } catch (err) {
      if (this.isDuplicateKey(err)) {
        throw new AppError(
          409,
          'JOB_ALREADY_RUNNING',
          `The ${jobName} job is already running. Wait for it to finish.`,
        );
      }
      throw err;
    }

    let outcome: JobOutcome = EMPTY_OUTCOME;
    let failureCode: string | null = null;

    try {
      outcome = await this.execute(jobName, {
        env: this.env,
        logger: this.logger,
        now: startedAt,
        batchLimit,
      });
    } catch (err) {
      // The class name is diagnostic enough to act on and carries none of the
      // record contents a message or stack might.
      failureCode = err instanceof Error ? err.constructor.name : 'UnknownError';
      this.logger?.error({ err, jobName }, 'background job failed');
    } finally {
      // Settled whatever happened, so a failure never leaves the lock held.
      const finishedAt = new Date();
      await JobRunModel.updateOne(
        { _id: claimId },
        {
          $set: {
            status: failureCode === null ? 'succeeded' : 'failed',
            finishedAt,
            durationMs: finishedAt.getTime() - startedAt.getTime(),
            examined: outcome.examined,
            changed: outcome.changed,
            skipped: outcome.skipped,
            failureCode,
            notes: outcome.notes.slice(0, 20),
          },
        },
      );
    }

    const settled = await JobRunModel.findById(claimId).lean<{
      status: 'running' | 'succeeded' | 'failed';
      startedAt: Date;
      finishedAt: Date | null;
      durationMs: number | null;
      examined: number;
      changed: number;
      skipped: number;
      failureCode: string | null;
      notes: string[];
    }>();

    await this.audit.record({
      actorUserId: auth.userId,
      action: 'ADMIN_JOB_EXECUTED',
      targetType: 'job',
      targetId: jobName,
      metadata: {
        jobName,
        status: settled?.status ?? 'unknown',
        examined: outcome.examined,
        changed: outcome.changed,
        skipped: outcome.skipped,
        failureCode,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return {
      jobName,
      status: failureCode === null ? 'succeeded' : 'failed',
      trigger: 'manual',
      triggeredByUserId: new Types.ObjectId(auth.userId),
      startedAt: startedAt.toISOString(),
      finishedAt: (settled?.finishedAt ?? new Date()).toISOString(),
      durationMs: settled?.durationMs ?? 0,
      examined: outcome.examined,
      changed: outcome.changed,
      skipped: outcome.skipped,
      failureCode,
      notes: outcome.notes,
    };
  }

  /** Last outcome per job, for the operations view. */
  async getHealth(auth: AuthContext): Promise<JobHealthEntry[]> {
    this.assertSuperAdmin(auth);

    const latest = await Promise.all(
      JOB_NAMES.map(async (jobName) =>
        JobRunModel.findOne({ jobName }).sort({ startedAt: -1 }).lean<{
          jobName: JobName;
          status: 'running' | 'succeeded' | 'failed';
          startedAt: Date;
          finishedAt: Date | null;
          durationMs: number | null;
          changed: number;
          failureCode: string | null;
        }>(),
      ),
    );

    return JOB_NAMES.map((jobName, index) => {
      const row = latest[index];
      return {
        jobName,
        description: JOB_DESCRIPTIONS[jobName],
        lastStatus: row?.status ?? 'never_run',
        lastStartedAt: row?.startedAt.toISOString() ?? null,
        lastFinishedAt: row?.finishedAt?.toISOString() ?? null,
        lastDurationMs: row?.durationMs ?? null,
        lastChanged: row?.changed ?? null,
        lastFailureCode: row?.failureCode ?? null,
        isRunning: row?.status === 'running',
      };
    });
  }

  private isDuplicateKey(err: unknown): boolean {
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: number }).code === 11000
    );
  }
}
