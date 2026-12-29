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
