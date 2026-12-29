import mongoose from 'mongoose';
import { RateLimitModel } from '@/models/rate-limit.model';
import { AppError } from '@/lib/utils/AppError';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
}

export interface RateLimitResult {
  limit: number;
  remaining: number;
  resetUnixSeconds: number;
}

/**
 * Raised when the caller exhausted its quota for the current window.
 *
 * Carries the window state so the HTTP layer can attach `RateLimit-*` and
 * `Retry-After` headers to the 429 response, which a bare `AppError` cannot.
 */
export class RateLimitExceededError extends AppError {
  public readonly rateLimit: RateLimitResult;

  constructor(rateLimit: RateLimitResult) {
    super(429, 'RATE_LIMIT_EXCEEDED', 'Too many authentication attempts. Please try again later.');
    this.name = 'RateLimitExceededError';
    this.rateLimit = rateLimit;
  }
}

/**
 * Raised when the shared MongoDB-backed counter cannot be consulted.
 *
 * Security-critical endpoints (login, register, refresh, Super Admin setup,
 * invitation acceptance) FAIL CLOSED rather than degrading to a process-local
 * counter. On Vercel each serverless instance has its own memory, so a
 * process-local fallback would silently multiply the effective quota by the
 * number of concurrently warm instances — i.e. remove the protection exactly
 * when the platform is already unhealthy. Returning 503 keeps the invariant
 * "brute-force protection is either enforced globally or the endpoint is shut".
 */
export class RateLimitUnavailableError extends AppError {
  constructor(cause?: unknown) {
    super(
      503,
      'RATE_LIMIT_UNAVAILABLE',
      'Service temporarily unavailable. Please try again shortly.',
      cause !== undefined ? { cause } : undefined,
    );
    this.name = 'RateLimitUnavailableError';
  }
}

/**
 * Distributed MongoDB-backed fixed-window rate limiter, shared by every
 * serverless instance through the `rate_limits` collection.
 *
 * The counter is incremented with a single atomic `findOneAndUpdate` upsert, so
 * concurrent instances cannot race past the limit. Documents carry an
 * `expiresAt` consumed by a TTL index, so expired windows are reclaimed by
 * MongoDB rather than by application code.
 *
 * There is deliberately no in-process fallback: see {@link RateLimitUnavailableError}.
 */
export async function enforceRateLimit(
  clientIp: string,
  options: RateLimitOptions,
): Promise<RateLimitResult> {
  const nowMs = Date.now();
  const windowBucket = Math.floor(nowMs / options.windowMs);
  const windowEndMs = (windowBucket + 1) * options.windowMs;
  const resetUnixSeconds = Math.ceil(windowEndMs / 1000);
  const normalizedIp = (clientIp || '127.0.0.1').trim().slice(0, 64);
  const bucketId = `${options.keyPrefix}:${normalizedIp}:${String(windowBucket)}`;

  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
    throw new RateLimitUnavailableError();
  }

  let count: number;
  try {
    const doc = await RateLimitModel.findOneAndUpdate(
      { _id: bucketId },
      {
        $inc: { count: 1 },
        $setOnInsert: { expiresAt: new Date(windowEndMs + 1000) },
      },
      { upsert: true, returnDocument: 'after' },
    ).lean();
    count = doc?.count ?? 1;
  } catch (err) {
    throw new RateLimitUnavailableError(err);
  }

  if (count > options.max) {
    throw new RateLimitExceededError({
      limit: options.max,
      remaining: 0,
      resetUnixSeconds,
    });
  }

  return {
    limit: options.max,
    remaining: Math.max(0, options.max - count),
    resetUnixSeconds,
  };
}

export function buildRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return {
    'RateLimit-Limit': String(result.limit),
    'RateLimit-Remaining': String(result.remaining),
    'RateLimit-Reset': String(result.resetUnixSeconds),
  };
}
