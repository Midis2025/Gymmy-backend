import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { createDatabaseProbe, type DatabaseProbe } from '@/lib/db/database';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { runJobSchema } from '@/lib/validation/analytics.validation';
import { JOB_NAMES, type JobName } from '@/models/job-run.model';
import { AuditLogService } from '@/services/audit-log.service';
import { JobRunnerService, type JobRunnerOverrides } from '@/services/jobs/job-runner.service';
import { OperationsService } from '@/services/operations.service';
import type { AuthContext } from '@/types/api';

export interface OperationsHandlerOverrides extends JobRunnerOverrides {
  env?: AppEnv;
  logger?: Logger;
  dbProbe?: DatabaseProbe;
  version?: string;
}

function setPrivateNoStore(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('Vary', 'Cookie, Authorization');
  return res;
}

function requireAuth(auth: AuthContext | null): AuthContext {
  if (!auth) {
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }
  return auth;
}

function isJobName(value: string): value is JobName {
  return (JOB_NAMES as readonly string[]).includes(value);
}

export function createOperationsHandlers(overrides: OperationsHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  function getRunner(env: AppEnv, logger?: Logger): JobRunnerService {
    return new JobRunnerService(env, new AuditLogService(logger), logger, {
      renewalNotifier: overrides.renewalNotifier,
      mailService: overrides.mailService,
    });
  }

  const baseRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['super_admin'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const getOperations = createApiHandler(baseRead, async ({ requestId, env, logger, auth }) => {
    const actor = requireAuth(auth);
    const probe = overrides.dbProbe ?? createDatabaseProbe(env, logger);
    const service = new OperationsService(
      env,
      probe,
      getRunner(env, logger),
      overrides.version ?? '0.2.0',
      logger,
    );
    const report = await service.getReport(actor);
    return setPrivateNoStore(nextSuccess(requestId, 200, { operations: report }));
  });

  const listJobs = createApiHandler(baseRead, async ({ requestId, env, logger, auth }) => {
    const actor = requireAuth(auth);
    const jobs = await getRunner(env, logger).getHealth(actor);
    return setPrivateNoStore(nextSuccess(requestId, 200, { jobs }));
  });

  /**
   * Starting a job is a write: it needs CSRF and is rate-limited.
   *
   * The limit is low on purpose. The database lock already prevents two
   * concurrent runs, so a high rate here would only produce a queue of
   * immediate 409s.
   */
  const runJob = createApiHandler(
    {
      ...baseRead,
      csrfMode: 'auto' as const,
      parseJsonBody: true,
      rateLimit: (env: AppEnv) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 20,
        keyPrefix: 'admin-job-run-ip',
      }),
    },
    async ({ requestId, env, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);

      const rawName = params.jobName;
      if (typeof rawName !== 'string' || !isJobName(rawName)) {
        throw new AppError(
          404,
          'JOB_NOT_FOUND',
          `Unknown job. Available: ${JOB_NAMES.join(', ')}.`,
        );
      }

      const input = runJobSchema.parse(body ?? {});
      const summary = await getRunner(env, logger).run(actor, rawName, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 200, { run: summary }));
    },
  );

  return { getOperations, listJobs, runJob, OPTIONS };
}
