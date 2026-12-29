import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import { ZodError } from 'zod';
import { AppError } from '@/lib/utils/AppError';
import { nextError } from './apiResponse';

export function handleRouteError(
  err: unknown,
  requestId: string,
  logger: Logger,
  isProduction: boolean,
): NextResponse {
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err, requestId }, err.message);
    } else {
      logger.warn({ code: err.code, statusCode: err.statusCode, requestId }, err.message);
    }

    const errorPayload =
      err.details !== undefined && (!isProduction || err.statusCode < 500)
        ? { code: err.code, message: err.message, details: err.details }
        : { code: err.code, message: err.message };

    return nextError(requestId, err.statusCode, errorPayload);
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      field: issue.path.join('.'),
      message: issue.message,
    }));
    logger.warn(
      { code: 'VALIDATION_ERROR', requestId, issueCount: details.length },
      'Request validation failed',
    );
    return nextError(requestId, 400, {
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed.',
      details,
    });
  }

  logger.error({ err, requestId }, 'Unhandled server error');
  return nextError(requestId, 500, {
    code: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected internal error occurred.',
  });
}
