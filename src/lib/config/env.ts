import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const PLACEHOLDER_SUBSTRINGS = [
  'replace-with',
  'changeme',
  'your-secret',
  'your_secret',
  'example-secret',
  '<username>',
  '<password>',
  '<cluster-host>',
];

const MAX_ORIGINS_RAW_LENGTH = 4096;
const MAX_ORIGINS_COUNT = 20;

function isPlaceholderSecret(value: string): boolean {
  const lower = value.toLowerCase();
  if (PLACEHOLDER_SUBSTRINGS.some((marker) => lower.includes(marker))) {
    return true;
  }
  return new Set(value).size < 8;
}

function normalizeOrigin(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Origin must use http or https protocol');
  }
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Origin must not include a path, query, or hash');
  }
  return parsed.origin;
}

function tryNormalizeOrigin(
  raw: string,
): { ok: true; origin: string } | { ok: false; reason: string } {
  try {
    return { ok: true, origin: normalizeOrigin(raw) };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Must be a valid http(s) origin',
    };
  }
}

const optionalTrimmedString = (maxLength: number) =>
  z
    .string()
    .max(maxLength, `Value must not exceed ${String(maxLength)} characters`)
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      const trimmed = val.trim();
      return trimmed.length === 0 ? undefined : trimmed;
    });

const optionalBooleanString = z
  .string()
  .optional()
  .superRefine((val, ctx) => {
    if (val === undefined) return;
    const trimmed = val.trim().toLowerCase();
    if (trimmed !== '' && trimmed !== 'true' && trimmed !== 'false') {
      ctx.addIssue({
        code: 'custom',
        message: 'Boolean environment variable must be "true" or "false"',
      });
    }
  })
  .transform((val) => {
    if (val === undefined) return undefined;
    const trimmed = val.trim().toLowerCase();
    if (trimmed === '') return undefined;
    return trimmed === 'true';
  });

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    BODY_LIMIT: z
      .string()
      .trim()
      .max(16, 'BODY_LIMIT must not exceed 16 characters')
      .regex(/^\d+(b|kb|mb)$/i, 'BODY_LIMIT must be a size like 100kb or 1mb')
      .default('100kb'),
    MONGODB_URI: optionalTrimmedString(2048).refine(
      (val) => {
        if (val === undefined) return true;
        const validPrefix = val.startsWith('mongodb://') || val.startsWith('mongodb+srv://');
        const hasPlaceholders = PLACEHOLDER_SUBSTRINGS.some((m) => val.toLowerCase().includes(m));
        return validPrefix && !hasPlaceholders;
      },
      {
        error:
          'MONGODB_URI must be a valid mongodb:// or mongodb+srv:// connection string without placeholders',
      },
    ),
    ALLOW_ATLAS_DEV_BOOTSTRAP: optionalBooleanString.transform((val) => val ?? false),
    MONGODB_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
    MONGODB_MIN_POOL_SIZE: z.coerce.number().int().min(0).max(50).default(2),
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(60_000)
      .default(5000),
    MONGODB_SOCKET_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(20_000),
    MONGODB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
    FRONTEND_URL: z
      .string()
      .trim()
      .min(1, 'FRONTEND_URL is required')
      .max(512, 'FRONTEND_URL must not exceed 512 characters')
      .superRefine((val, ctx) => {
        const res = tryNormalizeOrigin(val);
        if (!res.ok) {
          ctx.addIssue({
            code: 'custom',
            message: res.reason,
          });
        }
      })
      .transform((val) => normalizeOrigin(val)),
    ALLOWED_ORIGINS: z
      .string()
      .trim()
      .min(1, 'ALLOWED_ORIGINS is required')
      .max(
        MAX_ORIGINS_RAW_LENGTH,
        `ALLOWED_ORIGINS must not exceed ${String(MAX_ORIGINS_RAW_LENGTH)} characters`,
      )
      .superRefine((val, ctx) => {
        const items = val
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);

        if (items.length === 0) {
          ctx.addIssue({
            code: 'custom',
            message: 'ALLOWED_ORIGINS must include at least one explicit origin',
          });
          return;
        }

        if (items.length > MAX_ORIGINS_COUNT) {
          ctx.addIssue({
            code: 'custom',
            message: `ALLOWED_ORIGINS must not exceed ${String(MAX_ORIGINS_COUNT)} origins`,
          });
          return;
        }

        for (const item of items) {
          if (item === '*') {
            ctx.addIssue({
              code: 'custom',
              message: 'ALLOWED_ORIGINS must never contain wildcard "*"',
            });
            return;
          }
          const res = tryNormalizeOrigin(item);
          if (!res.ok) {
            ctx.addIssue({
              code: 'custom',
              message: `Invalid origin in ALLOWED_ORIGINS: ${res.reason}`,
            });
            return;
          }
        }
      })
      .transform((val) => {
        const items = val
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        return [...new Set(items.map((item) => normalizeOrigin(item)))];
      }),
    JWT_ACCESS_SECRET: z
      .string()
      .trim()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters')
      .max(512, 'JWT_ACCESS_SECRET must not exceed 512 characters')
      .refine((val) => !isPlaceholderSecret(val), {
        error: 'JWT_ACCESS_SECRET must be a strong non-placeholder secret',
      }),
    JWT_ACCESS_EXPIRES_IN: z
      .string()
      .trim()
      .max(16, 'JWT_ACCESS_EXPIRES_IN must not exceed 16 characters')
      .regex(/^\d+(s|m|h|d)$/, 'JWT_ACCESS_EXPIRES_IN must match <number><s|m|h|d>')
      .default('15m'),
    JWT_ISSUER: z.string().trim().min(1).max(128).default('gymmy-api'),
    JWT_AUDIENCE: z.string().trim().min(1).max(128).default('gymmy-web'),
    REFRESH_TOKEN_SECRET: z
      .string()
      .trim()
      .min(32, 'REFRESH_TOKEN_SECRET must be at least 32 characters')
      .max(512, 'REFRESH_TOKEN_SECRET must not exceed 512 characters')
      .refine((val) => !isPlaceholderSecret(val), {
        error: 'REFRESH_TOKEN_SECRET must be a strong non-placeholder secret',
      }),
    REFRESH_TOKEN_EXPIRES_IN: z
      .string()
      .trim()
      .max(16, 'REFRESH_TOKEN_EXPIRES_IN must not exceed 16 characters')
      .regex(/^\d+(s|m|h|d)$/, 'REFRESH_TOKEN_EXPIRES_IN must match <number><s|m|h|d>')
      .default('7d'),
    REFRESH_RECOVERY_SECRET: optionalTrimmedString(512).refine(
      (val) => val === undefined || (val.length >= 32 && !isPlaceholderSecret(val)),
      { error: 'REFRESH_RECOVERY_SECRET must be at least 32 chars and non-placeholder' },
    ),
    REFRESH_RECOVERY_TTL_MS: z.coerce.number().int().min(1000).max(300_000).default(120_000),
    REFRESH_ROTATION_LEASE_MS: z.coerce.number().int().min(1000).max(60_000).default(5000),
    COOKIE_DOMAIN: optionalTrimmedString(253),
    COOKIE_SAME_SITE: z.enum(['strict', 'lax', 'none']).default('lax'),
    COOKIE_SECURE: optionalBooleanString,
    ACCESS_COOKIE_NAME: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/, 'ACCESS_COOKIE_NAME must be alphanumeric/underscore/hyphen')
      .default('gymmy_access'),
    REFRESH_COOKIE_NAME: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/, 'REFRESH_COOKIE_NAME must be alphanumeric/underscore/hyphen')
      .default('gymmy_refresh'),
    CSRF_COOKIE_NAME: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/, 'CSRF_COOKIE_NAME must be alphanumeric/underscore/hyphen')
      .default('gymmy_csrf'),
    AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(900_000),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(20),
    EMAIL_VERIFICATION_TTL_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .max(86_400_000)
      .default(1_800_000),
    EMAIL_VERIFICATION_COOLDOWN_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(3_600_000)
      .default(60_000),
    EMAIL_VERIFICATION_RESEND_MAX_PER_HOUR: z.coerce.number().int().min(1).max(100).default(5),
    PASSWORD_RESET_TTL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(1_800_000),
    PASSWORD_RESET_COOLDOWN_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    PASSWORD_RESET_MAX_PER_HOUR: z.coerce.number().int().min(1).max(100).default(5),
    EMAIL_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(8000),
    EMAIL_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
    RESEND_API_KEY: optionalTrimmedString(256).refine(
      (val) => val === undefined || val.length >= 10,
      { error: 'RESEND_API_KEY looks invalid' },
    ),
    // --- Phase 5.6: Razorpay billing ------------------------------------
    // All three are optional so a deployment without billing configured still
    // boots; the billing service refuses to operate rather than guessing.
    RAZORPAY_KEY_ID: optionalTrimmedString(128).refine(
      (val) => val === undefined || /^rzp_(test|live)_[A-Za-z0-9]{8,}$/.test(val),
      { error: 'RAZORPAY_KEY_ID must look like rzp_test_xxx or rzp_live_xxx' },
    ),
    RAZORPAY_KEY_SECRET: optionalTrimmedString(256).refine(
      (val) => val === undefined || val.length >= 16,
      { error: 'RAZORPAY_KEY_SECRET looks invalid' },
    ),
    RAZORPAY_WEBHOOK_SECRET: optionalTrimmedString(256).refine(
      (val) => val === undefined || val.length >= 16,
      { error: 'RAZORPAY_WEBHOOK_SECRET looks invalid' },
    ),
    RAZORPAY_API_BASE_URL: z
      .string()
      .trim()
      .url()
      .default('https://api.razorpay.com')
      .refine((val) => val.startsWith('https://'), {
        error: 'RAZORPAY_API_BASE_URL must use https',
      }),
    RAZORPAY_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
    MEMBERSHIP_TRIAL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    WEBHOOK_BODY_LIMIT: z.coerce.number().int().min(1024).max(1_048_576).default(131_072),

    EMAIL_FROM: optionalTrimmedString(320).refine(
      (val) =>
        val === undefined ||
        /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(val) ||
        /^.+<[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>$/.test(val),
      { error: 'EMAIL_FROM must be a valid email or "Name <email@domain>" format' },
    ),
  })
  .transform((data) => ({
    ...data,
    COOKIE_SECURE: data.COOKIE_SECURE ?? data.NODE_ENV === 'production',
  }))
  .superRefine((data, ctx) => {
    if (data.JWT_ACCESS_SECRET === data.REFRESH_TOKEN_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['REFRESH_TOKEN_SECRET'],
        message: 'REFRESH_TOKEN_SECRET must be distinct from JWT_ACCESS_SECRET',
      });
    }
    if (
      data.REFRESH_RECOVERY_SECRET !== undefined &&
      (data.REFRESH_RECOVERY_SECRET === data.JWT_ACCESS_SECRET ||
        data.REFRESH_RECOVERY_SECRET === data.REFRESH_TOKEN_SECRET)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['REFRESH_RECOVERY_SECRET'],
        message:
          'REFRESH_RECOVERY_SECRET must be distinct from JWT_ACCESS_SECRET and REFRESH_TOKEN_SECRET',
      });
    }
    if (!data.ALLOWED_ORIGINS.includes(data.FRONTEND_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['ALLOWED_ORIGINS'],
        message: 'ALLOWED_ORIGINS must include FRONTEND_URL',
      });
    }
    if (data.MONGODB_MIN_POOL_SIZE > data.MONGODB_MAX_POOL_SIZE) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGODB_MIN_POOL_SIZE'],
        message: 'MONGODB_MIN_POOL_SIZE cannot exceed MONGODB_MAX_POOL_SIZE',
      });
    }
    if (data.COOKIE_SAME_SITE === 'none' && !data.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true when COOKIE_SAME_SITE is "none"',
      });
    }
    // Billing credentials are all-or-nothing: a half-configured provider would
    // let order creation succeed while webhooks silently fail signature checks,
    // leaving payments captured at Razorpay but never recognised here.
    const razorpayFields = [
      data.RAZORPAY_KEY_ID,
      data.RAZORPAY_KEY_SECRET,
      data.RAZORPAY_WEBHOOK_SECRET,
    ];
    const razorpayConfiguredCount = razorpayFields.filter((v) => v !== undefined).length;
    if (razorpayConfiguredCount > 0 && razorpayConfiguredCount < razorpayFields.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_KEY_ID'],
        message:
          'RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET must be set together',
      });
    }
    if (
      data.RAZORPAY_KEY_SECRET !== undefined &&
      (data.RAZORPAY_KEY_SECRET === data.JWT_ACCESS_SECRET ||
        data.RAZORPAY_KEY_SECRET === data.REFRESH_TOKEN_SECRET ||
        data.RAZORPAY_KEY_SECRET === data.RAZORPAY_WEBHOOK_SECRET)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_KEY_SECRET'],
        message: 'RAZORPAY_KEY_SECRET must be distinct from every other configured secret',
      });
    }
    if (data.NODE_ENV !== 'production' && data.RAZORPAY_KEY_ID?.startsWith('rzp_live_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['RAZORPAY_KEY_ID'],
        message: 'A live Razorpay key must not be used outside production',
      });
    }
    if (data.NODE_ENV === 'production' && !data.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true in production',
      });
    }
    if (
      new Set([data.ACCESS_COOKIE_NAME, data.REFRESH_COOKIE_NAME, data.CSRF_COOKIE_NAME]).size !== 3
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['ACCESS_COOKIE_NAME'],
        message: 'ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME, and CSRF_COOKIE_NAME must be distinct',
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  public readonly issues: readonly { field: string; message: string }[];

  constructor(issues: readonly { field: string; message: string }[]) {
    const summary = issues.map((i) => `${i.field}: ${i.message}`).join('; ');
    super(`Invalid environment configuration: ${summary}`);
    this.name = 'EnvValidationError';
    this.issues = issues;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.length > 0 ? issue.path.join('.') : 'env',
      message: issue.message,
    }));
    throw new EnvValidationError(issues);
  }
  return result.data;
}

export interface LoadEnvOptions {
  envFilePath?: string;
  targetEnv?: Record<string, string | undefined>;
}

/**
 * Resolves the workspace root reliably across Next.js server bundles, `tsx`, and Vitest.
 *
 * The `turbopackIgnore` hints below are required: Turbopack's static analysis cannot prove
 * the scope of these dynamically-built paths, so without them it conservatively traces the
 * entire project (including `public/`) into the serverless function bundle. The hint only
 * affects build-time file tracing - the runtime lookup is unchanged, which keeps local
 * `.env` loading working identically in development, test, and `next start`.
 */
export function resolveBackendRoot(): string {
  if (existsSync(/*turbopackIgnore: true*/ resolve(process.cwd(), 'package.json'))) {
    return process.cwd();
  }
  let currentDir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth++) {
    if (existsSync(/*turbopackIgnore: true*/ resolve(currentDir, 'package.json'))) {
      return currentDir;
    }
    const parent = dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

export function loadEnv(options: LoadEnvOptions = {}): AppEnv {
  const targetEnv = options.targetEnv ?? process.env;
  const envFilePath = options.envFilePath ?? resolve(resolveBackendRoot(), '.env');
  const envFileExists = existsSync(/*turbopackIgnore: true*/ envFilePath);

  if (envFileExists) {
    const loaded = dotenv.config({
      path: envFilePath,
      override: false,
      quiet: true,
      processEnv: targetEnv as Record<string, string>,
    });
    if (loaded.error) {
      throw new EnvValidationError([
        {
          field: 'env',
          message: `Failed to parse environment file at "${envFilePath}": ${loaded.error.message}`,
        },
      ]);
    }
  }

  try {
    return parseEnv(targetEnv);
  } catch (err) {
    if (err instanceof EnvValidationError && !envFileExists) {
      const guidance =
        targetEnv.NODE_ENV === 'production'
          ? 'Ensure all required environment variables are injected in the production runtime.'
          : `No local .env file found at "${envFilePath}". Copy .env.example to .env and populate local secrets.`;
      throw new EnvValidationError([...err.issues, { field: 'envFile', message: guidance }]);
    }
    throw err;
  }
}

const globalForEnv = globalThis as unknown as {
  __gymmyRuntimeEnv?: AppEnv;
};

export function getRuntimeEnv(): AppEnv {
  if (!globalForEnv.__gymmyRuntimeEnv) {
    globalForEnv.__gymmyRuntimeEnv = loadEnv();
  }
  return globalForEnv.__gymmyRuntimeEnv;
}

export function resetRuntimeEnvForTests(): void {
  delete globalForEnv.__gymmyRuntimeEnv;
}
