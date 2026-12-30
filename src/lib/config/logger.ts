import pino, { type Logger } from 'pino';
import type { AppEnv } from './env';

export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.headers["idempotency-key"]',
  'req.headers["x-idempotency-key"]',
  'req.cookies',
  'res.headers["set-cookie"]',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.confirmPassword',
  '*.confirmNewPassword',
  '*.passwordHash',
  '*.refreshTokenHash',
  '*.rotationIdempotencyKeyHash',
  '*.idempotencyKeyHash',
  '*.idempotencyKey',
  '*.invitationToken',
  '*.verificationToken',
  '*.resetToken',
  '*.rawToken',
  '*.emailVerificationTokenHash',
  '*.passwordResetTokenHash',
  '*.pendingEmailTokenHash',
  '*.pendingEmailToken',
  '*.emailChangeToken',
  '*.tokenHash',
  '*.encryptedPayload',
  '*.encryptedCiphertext',
  '*.encryptedIv',
  '*.encryptedAuthTag',
  '*.ciphertext',
  '*.authTag',
  '*.iv',
  '*.token',
  '*.refreshToken',
  '*.accessToken',
  '*.csrfToken',
  '*.secret',
  '*.apiKey',
  '*.JWT_ACCESS_SECRET',
  '*.REFRESH_TOKEN_SECRET',
  '*.REFRESH_RECOVERY_SECRET',
  '*.MONGODB_URI',
  '*.RESEND_API_KEY',
];

const VALID_LOG_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

/**
 * Logger for the window before validated configuration exists.
 *
 * `createLogger` needs an `AppEnv`, so it cannot be used to report the one failure that
 * matters most operationally: `AppEnv` itself failing to build. Without this, a
 * misconfigured deployment throws before any logger exists and the platform records only
 * an unhandled exception, leaving no structured signal to alert on.
 *
 * `LOG_LEVEL` is read directly from `process.env` and validated here, because the schema
 * that normally guarantees it is exactly what has failed.
 */
export function createBootstrapLogger(): Logger {
  const raw = process.env.LOG_LEVEL?.trim().toLowerCase();
  const level = raw !== undefined && VALID_LOG_LEVELS.has(raw) ? raw : 'error';
  return pino({
    level,
    base: {
      service: 'gymmy-nextjs',
      phase: 'bootstrap',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: '[REDACTED]',
    },
    formatters: {
      level: (label) => ({ level: label }),
    },
  });
}

export function createLogger(env: Pick<AppEnv, 'NODE_ENV' | 'LOG_LEVEL'>): Logger {
  return pino({
    level: env.NODE_ENV === 'test' && env.LOG_LEVEL === 'info' ? 'silent' : env.LOG_LEVEL,
    base: {
      service: 'gymmy-nextjs',
      env: env.NODE_ENV,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: '[REDACTED]',
    },
    formatters: {
      level: (label) => ({ level: label }),
    },
  });
}
