import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { createDatabaseManager, type DatabaseManager, type DatabaseProbe } from '@/lib/db/database';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { HealthService } from '@/services/health.service';

export interface HandlerTestOverrides {
  env?: AppEnv;
  logger?: Logger;
  /**
   * Reports database state without establishing a connection. Supplying it
   * keeps a test on the reporting path alone, bypassing the connect attempt.
   */
  dbProbe?: DatabaseProbe;
  /**
   * Stands in for the real connection manager, so a test can drive both halves
   * of the behaviour below — the connect attempt and the report it produces.
   */
  dbManager?: DatabaseManager;
  version?: string;
}

/**
 * Establishes this instance's database connection before reporting on it.
 *
 * `getHealth()` reports `mongoose.connection.readyState`, and this route runs
 * with `requireDb: false`, so nothing else on the request path opens that
 * connection. On a serverless instance that has so far served only health
 * checks the ready state is therefore `disconnected`, and the endpoint answered
 * 503 while the database was in fact reachable and every other route was
 * serving reads from it normally. A monitor cannot act on an answer that
 * conflates "the database is down" with "this instance has not used it yet",
 * which is the one distinction a health check exists to make.
 *
 * Connecting first makes the answer describe the database rather than the
 * instance's history. The attempt is deliberately best-effort: a failure is
 * swallowed so `getHealth()` still produces the structured report, which is
 * precisely what callers need when the database really is unreachable. The
 * connection itself is cached per instance by `createDatabaseManager`, so a
 * warm instance repeats no work, and the route keeps `requireDb: false` so a
 * genuine outage is reported as a 503 health report rather than replaced by a
 * generic database error envelope.
 */
async function probeAfterConnecting(env: AppEnv, logger: Logger): Promise<DatabaseProbe> {
  const manager = createDatabaseManager(env, logger);
  try {
    await manager.connect();
  } catch {
    // Deliberately reported through getHealth() below, never thrown.
  }
  return manager;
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
      let dbProbe: DatabaseProbe;
      if (overrides.dbProbe) {
        dbProbe = overrides.dbProbe;
      } else if (overrides.dbManager) {
        const manager = overrides.dbManager;
        try {
          await manager.connect();
        } catch {
          // Reported through getHealth(), never thrown.
        }
        dbProbe = manager;
      } else {
        dbProbe = await probeAfterConnecting(env, logger);
      }

      const service = new HealthService(dbProbe, overrides.version ?? '0.2.0');
      const result = await service.check();
      return nextSuccess(requestId, result.httpStatus, result.report);
    },
  );

  const OPTIONS = createOptionsHandler(overrides.env);

  return { GET, OPTIONS };
}
