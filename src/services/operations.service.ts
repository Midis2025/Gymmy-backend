import mongoose from 'mongoose';
import type { Logger } from 'pino';
import { registeredModels } from '@/lib/config/models';
import type { AppEnv } from '@/lib/config/env';
import type { DatabaseProbe } from '@/lib/db/database';
import { AppError } from '@/lib/utils/AppError';
import type { AuthContext } from '@/types/api';
import type { JobHealthEntry, JobRunnerService } from '@/services/jobs/job-runner.service';

export interface OperationsReport {
  generatedAt: string;
  runtime: {
    nodeEnv: string;
    uptimeSeconds: number;
    version: string;
  };
  database: {
    status: string;
    configured: boolean;
    /** Mongoose readyState as a word, never the connection string. */
    connection: 'disconnected' | 'connected' | 'connecting' | 'disconnecting' | 'unknown';
    registeredModels: number;
    collectionsPresent: number;
    indexesPresent: number;
  };
  dependencies: {
    email: {
      configured: boolean;
      senderConfigured: boolean;
      /** What a send would actually do right now. */
      effectiveChannel: 'resend' | 'local_dev_outbox' | 'unconfigured';
    };
    paymentProvider: {
      configured: boolean;
      webhookSecretConfigured: boolean;
      /** True only once a real account has been exercised, which it has not. */
      verified: boolean;
    };
  };
  jobs: JobHealthEntry[];
}

const CONNECTION_STATES: Record<number, OperationsReport['database']['connection']> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

/**
 * Operational diagnostics for a Super Admin.
 *
 * Everything here is a *status*, never a value: whether a key is configured,
 * never the key; which state the connection is in, never the connection
 * string; which job failed and with what error class, never the stack trace.
 * That rule is what makes it safe to expose at all, and it is the reason this
 * lives behind Super Admin authorization rather than on the public health
 * endpoint, which stays deliberately thin.
 */
export class OperationsService {
  constructor(
    private readonly env: AppEnv,
    private readonly dbProbe: DatabaseProbe,
    private readonly jobRunner: JobRunnerService,
    private readonly version: string,
    private readonly logger?: Logger,
  ) {}

  private assertSuperAdmin(auth: AuthContext): void {
    if (auth.role !== 'super_admin') {
      throw new AppError(
        403,
        'SUPER_ADMIN_REQUIRED',
        'Operational diagnostics are restricted to Super Admins.',
      );
    }
  }

  async getReport(auth: AuthContext): Promise<OperationsReport> {
    this.assertSuperAdmin(auth);

    const [database, jobs] = await Promise.all([
      this.getDatabaseStatus(),
      this.jobRunner.getHealth(auth),
    ]);

    const emailConfigured = Boolean(this.env.RESEND_API_KEY?.trim());
    const senderConfigured = Boolean(this.env.EMAIL_FROM?.trim());

    return {
      generatedAt: new Date().toISOString(),
      runtime: {
        nodeEnv: this.env.NODE_ENV,
        uptimeSeconds: Math.round(process.uptime() * 100) / 100,
        version: this.version,
      },
      database,
      dependencies: {
        email: {
          configured: emailConfigured,
          senderConfigured,
          effectiveChannel:
            emailConfigured && senderConfigured
              ? 'resend'
              : this.env.NODE_ENV === 'production'
                ? 'unconfigured'
                : 'local_dev_outbox',
        },
        paymentProvider: {
          configured: Boolean(
            this.env.RAZORPAY_KEY_ID?.trim() && this.env.RAZORPAY_KEY_SECRET?.trim(),
          ),
          webhookSecretConfigured: Boolean(this.env.RAZORPAY_WEBHOOK_SECRET?.trim()),
          // Set only by a successful exchange with a real account. No such
          // exchange has happened, so this is false by fact, not by default.
          verified: false,
        },
      },
      jobs,
    };
  }

  /**
   * Counts collections and indexes actually present.
   *
   * Compared against the model registry, this is what tells an operator that a
   * deployment's indexes were built \u2014 a missing index is a silent
   * performance cliff, not an error anything would report.
   */
  private async getDatabaseStatus(): Promise<OperationsReport['database']> {
    let status = 'unknown';
    let configured = false;
    try {
      const health = await this.dbProbe.getHealth();
      status = health.status;
      configured = health.configured;
    } catch {
      status = 'degraded';
      configured = true;
    }

    const connection = CONNECTION_STATES[mongoose.connection.readyState] ?? 'unknown';

    let collectionsPresent = 0;
    let indexesPresent = 0;
    if (connection === 'connected' && mongoose.connection.db) {
      try {
        const collections = await mongoose.connection.db.listCollections().toArray();
        collectionsPresent = collections.length;
        const counts = await Promise.all(
          collections.map(async (c) => {
            try {
              const indexes = await mongoose.connection.db?.collection(c.name).indexes();
              return indexes?.length ?? 0;
            } catch {
              return 0;
            }
          }),
        );
        indexesPresent = counts.reduce((sum, n) => sum + n, 0);
      } catch (err) {
        this.logger?.warn({ err }, 'could not enumerate collections for diagnostics');
      }
    }

    return {
      status,
      configured,
      connection,
      registeredModels: Object.keys(registeredModels).length,
      collectionsPresent,
      indexesPresent,
    };
  }
}
