import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { z } from 'zod';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';
import { USER_ROLES, type UserRole } from '@/models/user.model';

const DURATION_MULTIPLIERS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export function parseDurationToMs(duration: string): number {
  const match = /^(\d+)(s|m|h|d)$/.exec(duration.trim());
  if (!match) {
    throw new Error(`Invalid duration format: ${duration}`);
  }
  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier = unit ? DURATION_MULTIPLIERS[unit] : undefined;
  if (!Number.isFinite(amount) || amount <= 0 || !multiplier) {
    throw new Error(`Invalid duration value: ${duration}`);
  }
  return amount * multiplier;
}

export interface AccessTokenSignInput {
  userId: string;
  sessionId: string;
  tokenVersion: number;
  role: UserRole;
}

export interface VerifiedAccessTokenClaims {
  sub: string;
  sid: string;
  tv: number;
  role: UserRole;
  jti: string;
}

const accessClaimsSchema = z.object({
  sub: z.string().min(1),
  sid: z.string().min(1),
  tv: z.number().int().min(0),
  role: z.enum(USER_ROLES),
  jti: z.string().min(1),
});

export function signAccessToken(
  input: AccessTokenSignInput,
  env: Pick<AppEnv, 'JWT_ACCESS_SECRET' | 'JWT_ACCESS_EXPIRES_IN' | 'JWT_ISSUER' | 'JWT_AUDIENCE'>,
): string {
  const expiresInSeconds = Math.floor(parseDurationToMs(env.JWT_ACCESS_EXPIRES_IN) / 1000);

  return jwt.sign(
    {
      sid: input.sessionId,
      tv: input.tokenVersion,
      role: input.role,
    },
    env.JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      subject: input.userId,
      jwtid: randomUUID(),
      expiresIn: expiresInSeconds,
    },
  );
}

export function verifyAccessToken(
  token: string,
  env: Pick<AppEnv, 'JWT_ACCESS_SECRET' | 'JWT_ISSUER' | 'JWT_AUDIENCE'>,
): VerifiedAccessTokenClaims {
  let decoded: string | JwtPayload;
  try {
    decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw new AppError(401, 'ACCESS_TOKEN_EXPIRED', 'Access token has expired.');
    }
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Invalid authentication token.');
  }

  if (typeof decoded === 'string') {
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Invalid authentication token.');
  }

  const parsed = accessClaimsSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Invalid authentication token claims.');
  }

  return parsed.data;
}

export function generateRefreshToken(): string {
  return randomBytes(48).toString('base64url');
}

export function hashRefreshToken(rawToken: string, secret: string): string {
  return createHmac('sha256', secret).update(rawToken).digest('hex');
}

export function generateInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashInvitationToken(rawToken: string, secret: string): string {
  return createHmac('sha256', secret).update(`invite:v1:${rawToken}`).digest('hex');
}

export function generateVerificationToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashVerificationToken(rawToken: string, secret: string): string {
  return createHmac('sha256', secret).update(`email-verify:v1:${rawToken}`).digest('hex');
}

export function generatePasswordResetToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashPasswordResetToken(rawToken: string, secret: string): string {
  return createHmac('sha256', secret).update(`password-reset:v1:${rawToken}`).digest('hex');
}

export function generateEmailChangeToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashEmailChangeToken(rawToken: string, secret: string): string {
  return createHmac('sha256', secret).update(`email-change:v1:${rawToken}`).digest('hex');
}

export function hashAccountIdentifier(normalizedEmail: string, secret: string): string {
  return createHmac('sha256', secret).update(`acct-rl:v1:${normalizedEmail}`).digest('hex');
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]+$/;

export function validateIdempotencyKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (
    trimmed.length < 16 ||
    trimmed.length > 128 ||
    !IDEMPOTENCY_KEY_REGEX.test(trimmed) ||
    new Set(trimmed).size < 6
  ) {
    throw new AppError(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency key must be 16-128 safe characters with sufficient entropy.',
    );
  }
  return trimmed;
}

export interface IdempotencyBindingContext {
  userId: string;
  sourceSessionId: string;
  familyId: string;
}

export function hashIdempotencyKey(
  idempotencyKey: string,
  context: IdempotencyBindingContext,
  secret: string,
): string {
  const binding = `idem:v1:${context.userId}:${context.sourceSessionId}:${context.familyId}:${idempotencyKey}`;
  return createHmac('sha256', secret).update(binding).digest('hex');
}

export interface RecoveryAadContext extends IdempotencyBindingContext {
  targetSessionId: string;
  idempotencyKeyHash: string;
}

export interface RecoveryTokenPayload {
  refreshToken: string;
  rememberMe: boolean;
}

export interface EncryptedRecoveryPayload {
  encryptedCiphertext: string;
  encryptedIv: string;
  encryptedAuthTag: string;
}

const recoveryPayloadSchema = z.object({
  refreshToken: z.string().min(16).max(512),
  rememberMe: z.boolean(),
});

const HKDF_SALT = Buffer.from('gymmy-refresh-recovery-salt-v1', 'utf8');
const HKDF_INFO = Buffer.from('aes-256-gcm-v1', 'utf8');

export function deriveRecoveryEncryptionKey(
  env: Pick<AppEnv, 'REFRESH_TOKEN_SECRET' | 'REFRESH_RECOVERY_SECRET'>,
): Buffer {
  const ikm = env.REFRESH_RECOVERY_SECRET ?? env.REFRESH_TOKEN_SECRET;
  return Buffer.from(hkdfSync('sha256', Buffer.from(ikm, 'utf8'), HKDF_SALT, HKDF_INFO, 32));
}

function buildRecoveryAad(context: RecoveryAadContext): Buffer {
  return Buffer.from(
    `${context.userId}|${context.sourceSessionId}|${context.targetSessionId}|${context.familyId}|${context.idempotencyKeyHash}`,
    'utf8',
  );
}

export function encryptRecoveryPayload(
  payload: RecoveryTokenPayload,
  aadContext: RecoveryAadContext,
  key: Buffer,
): EncryptedRecoveryPayload {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildRecoveryAad(aadContext));
  const plaintext = JSON.stringify(payload);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedCiphertext: ciphertext.toString('base64url'),
    encryptedIv: iv.toString('base64url'),
    encryptedAuthTag: authTag.toString('base64url'),
  };
}

export function decryptRecoveryPayload(
  encrypted: EncryptedRecoveryPayload,
  aadContext: RecoveryAadContext,
  key: Buffer,
): RecoveryTokenPayload {
  try {
    const iv = Buffer.from(encrypted.encryptedIv, 'base64url');
    const authTag = Buffer.from(encrypted.encryptedAuthTag, 'base64url');
    const ciphertext = Buffer.from(encrypted.encryptedCiphertext, 'base64url');

    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
      throw new Error('Malformed encrypted payload dimensions');
    }

    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(buildRecoveryAad(aadContext));
    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
      'utf8',
    );
    const parsed = recoveryPayloadSchema.safeParse(JSON.parse(plaintext));
    if (!parsed.success) {
      throw new Error('Invalid recovery payload structure');
    }
    return parsed.data;
  } catch {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Unable to verify refresh recovery state.');
  }
}
