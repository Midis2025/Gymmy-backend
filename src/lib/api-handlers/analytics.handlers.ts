import { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  EXPORT_KINDS,
  exportEnquiriesQuerySchema,
  exportEnrollmentsQuerySchema,
  exportMembersQuerySchema,
  exportPaymentsQuerySchema,
  exportRefundsQuerySchema,
  exportSubscriptionsQuerySchema,
  platformAnalyticsQuerySchema,
  type ExportKind,
} from '@/lib/validation/analytics.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { ExportService, type ExportResult } from '@/services/export.service';
import { PlatformAnalyticsService } from '@/services/platform-analytics.service';
import type { AuthContext } from '@/types/api';

export interface AnalyticsHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
}

function requireAuth(auth: AuthContext | null): AuthContext {
  if (!auth) {
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }
  return auth;
}

function isExportKind(value: string): value is ExportKind {
  return (EXPORT_KINDS as readonly string[]).includes(value);
}

export function createAnalyticsHandlers(overrides: AnalyticsHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const baseRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['super_admin'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const getAnalytics = createApiHandler(baseRead, async ({ req, requestId, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = platformAnalyticsQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const analytics = await new PlatformAnalyticsService(logger).getAnalytics(actor, query);

    const res = nextSuccess(requestId, 200, { analytics });
    res.headers.set('Cache-Control', 'private, no-store');
    res.headers.set('Vary', 'Cookie, Authorization');
    return res;
  });

  /**
   * Exports are rate-limited more tightly than ordinary reads.
   *
   * Each one can carry up to ten thousand records out of the platform, so the
   * limit is about the volume of data leaving rather than about server load.
   */
  const exportCsv = createApiHandler(
    {
      ...baseRead,
      rateLimit: (env: AppEnv) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 20,
        keyPrefix: 'admin-export-ip',
      }),
    },
    async ({ req, requestId, logger, auth, meta, params }) => {
      const actor = requireAuth(auth);

      const rawKind = params.kind;
      if (typeof rawKind !== 'string' || !isExportKind(rawKind)) {
        throw new AppError(
          404,
          'EXPORT_KIND_NOT_FOUND',
          `Unknown export. Available: ${EXPORT_KINDS.join(', ')}.`,
        );
      }

      const raw = parseSearchParamsStrict(req.nextUrl.searchParams);
      const service = new ExportService(new AuditLogService(logger), logger);

      let result: ExportResult;
      switch (rawKind) {
        case 'members':
          result = await service.exportMembers(actor, exportMembersQuerySchema.parse(raw), meta);
          break;
        case 'subscriptions':
          result = await service.exportSubscriptions(
            actor,
            exportSubscriptionsQuerySchema.parse(raw),
            meta,
          );
          break;
        case 'payments':
          result = await service.exportPayments(actor, exportPaymentsQuerySchema.parse(raw), meta);
          break;
        case 'refunds':
          result = await service.exportRefunds(actor, exportRefundsQuerySchema.parse(raw), meta);
          break;
        case 'enrollments':
          result = await service.exportEnrollments(
            actor,
            exportEnrollmentsQuerySchema.parse(raw),
            meta,
          );
          break;
        case 'enquiries':
          result = await service.exportEnquiries(
            actor,
            exportEnquiriesQuerySchema.parse(raw),
            meta,
          );
          break;
      }

      // Served as a download rather than inline: a CSV rendered in the browser
      // window is a stored-content surface, and `nosniff` with an explicit
      // attachment keeps it a file.
      const res = new NextResponse(result.csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${result.filename}"`,
          'X-Content-Type-Options': 'nosniff',
          'X-Export-Row-Count': String(result.rowCount),
          'Cache-Control': 'private, no-store',
          Vary: 'Cookie, Authorization',
        },
      });
      res.headers.set('X-Request-Id', requestId);
      return res;
    },
  );

  return { getAnalytics, exportCsv, OPTIONS };
}
