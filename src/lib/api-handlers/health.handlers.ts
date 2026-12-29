import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { createDatabaseProbe, type DatabaseProbe } from '@/lib/db/database';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { HealthService } from '@/services/health.service';

export interface HandlerTestOverrides {
  env?: AppEnv;
  logger?: Logger;
  dbProbe?: DatabaseProbe;
  version?: string;
}

export function createHealthHandlers(overrides: HandlerTestOverrides = {}) {
  const GET = createApiHandler(
    {
      requireDb: false,
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
      dbProbeOverride: overrides.dbProbe,
    },
    async ({ requestId, env, logger }) => {
      const dbProbe = overrides.dbProbe ?? createDatabaseProbe(env, logger);
      const service = new HealthService(dbProbe, overrides.version ?? '0.2.0');
      const result = await service.check();
      return nextSuccess(requestId, result.httpStatus, result.report);
    },
  );

  const OPTIONS = createOptionsHandler(overrides.env);

  return { GET, OPTIONS };
}
