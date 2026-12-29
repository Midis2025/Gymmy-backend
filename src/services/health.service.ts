import type { DatabaseHealth, DatabaseProbe } from '@/lib/db/database';

export interface HealthReport {
  status: 'ok' | 'degraded';
  version: string;
  uptimeSeconds: number;
  database: DatabaseHealth;
}

export interface HealthServiceResult {
  httpStatus: 200 | 503;
  report: HealthReport;
}

export class HealthService {
  constructor(
    private readonly dbProbe: DatabaseProbe,
    private readonly version: string,
  ) {}

  async check(): Promise<HealthServiceResult> {
    let database: DatabaseHealth;
    try {
      database = await this.dbProbe.getHealth();
    } catch {
      database = { status: 'degraded', configured: true };
    }

    const isDatabaseHealthy =
      database.status === 'not_configured' || database.status === 'connected';

    return {
      httpStatus: isDatabaseHealthy ? 200 : 503,
      report: {
        status: isDatabaseHealthy ? 'ok' : 'degraded',
        version: this.version,
        uptimeSeconds: Math.round(process.uptime() * 100) / 100,
        database,
      },
    };
  }
}
