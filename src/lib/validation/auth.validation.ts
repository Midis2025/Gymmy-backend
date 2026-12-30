import { z } from 'zod';

const PASSWORD_MIN_LENGTH = 8;
const RECOVERY_PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 128;

const COMMON_COMPROMISED_PASSWORDS = new Set([
  'password1234',
  'password12345',
  '123456789012',
  '1234567890123',
  'qwertyuiop12',
  'qwerty123456',
  'admin1234567',
  'administrator',
  'gymmyadmin123',
  'gymmypassword',
  'welcome12345',
  'letmein12345',
  'iloveyou1234',
  'football1234',
  'changeme1234',
]);

export function isCommonPassword(password: string): boolean {
  const normalized = password.trim().toLowerCase();
  return COMMON_COMPROMISED_PASSWORDS.has(normalized);
}

export const nameSchema = z
  .string()
  .trim()
  .min(2, 'Name must be at least 2 characters.')
  .max(100, 'Name must not exceed 100 characters.');

export const emailSchema = z
  .string()
  .trim()
  .max(254, 'Email must not exceed 254 characters.')
  .pipe(z.email({ error: 'Please provide a valid email address.' }))
  .transform((val) => val.toLowerCase());

export const strongPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${String(PASSWORD_MIN_LENGTH)} characters.`)
  .max(PASSWORD_MAX_LENGTH, `Password must not exceed ${String(PASSWORD_MAX_LENGTH)} characters.`)
  .refine((val) => val.trim().length > 0, {
    error: 'Password cannot be only whitespace.',
  })
  .refine((val) => new Set(val).size >= 4, {
    error: 'Password is too repetitive; please choose a stronger password.',
  });

export const recoveryPasswordSchema = z
  .string()
  .min(
    RECOVERY_PASSWORD_MIN_LENGTH,
    `Password must be at least ${String(RECOVERY_PASSWORD_MIN_LENGTH)} characters.`,
  )
  .max(PASSWORD_MAX_LENGTH, `Password must not exceed ${String(PASSWORD_MAX_LENGTH)} characters.`)
  .refine((val) => val.trim().length > 0, {
    error: 'Password cannot be only whitespace.',
  })
  .refine((val) => new Set(val).size >= 4, {
    error: 'Password is too repetitive; please choose a stronger password.',
  })
  .refine((val) => !isCommonPassword(val), {
    error: 'This password is too common or compromised. Please choose a stronger password.',
  });

export const confirmPasswordSchema = z
  .string()
  .min(1, 'Password confirmation is required.')
  .max(PASSWORD_MAX_LENGTH, 'Password confirmation is too long.');

export const registerSchema = z
  .object({
    name: nameSchema,
    email: emailSchema,
    password: strongPasswordSchema,
    confirmPassword: confirmPasswordSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.password !== data.confirmPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmPassword'],
        message: 'Passwords do not match.',
      });
    }
  });

export const initialSetupSchema = registerSchema;

export const loginSchema = z
  .object({
    email: emailSchema,
    password: z
      .string()
      .min(1, 'Password is required.')
      .max(PASSWORD_MAX_LENGTH, 'Password exceeds maximum length.'),
    rememberMe: z.boolean().optional().default(true),
  })
  .strict();

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'Current password is required.')
      .max(PASSWORD_MAX_LENGTH, 'Password exceeds maximum length.'),
    newPassword: strongPasswordSchema,
    confirmNewPassword: confirmPasswordSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.newPassword !== data.confirmNewPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmNewPassword'],
        message: 'New passwords do not match.',
      });
    }
    if (data.newPassword === data.currentPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['newPassword'],
        message: 'New password must differ from your current password.',
      });
    }
  });

export const actionTokenSchema = z
  .string()
  .trim()
  .min(20, 'Verification or reset token format is invalid.')
  .max(256, 'Verification or reset token format is invalid.')
  .regex(/^[A-Za-z0-9_-]+$/, 'Verification or reset token contains invalid characters.');

export const verifyEmailSchema = z
  .object({
    token: actionTokenSchema,
  })
  .strict();

export const resendVerificationSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

export const forgotPasswordSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    token: actionTokenSchema,
    newPassword: recoveryPasswordSchema,
    confirmNewPassword: confirmPasswordSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.newPassword !== data.confirmNewPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmNewPassword'],
        message: 'New passwords do not match.',
      });
    }
  });

export const refreshTokenValueSchema = z
  .string()
  .trim()
  .min(16, 'Refresh token is invalid.')
  .max(512, 'Refresh token is invalid.');

export const mobileRefreshSchema = z
  .object({
    refreshToken: refreshTokenValueSchema,
  })
  .strict();

export const mobileLogoutSchema = z
  .object({
    refreshToken: refreshTokenValueSchema.optional(),
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type InitialSetupInput = z.infer<typeof initialSetupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type MobileRefreshInput = z.infer<typeof mobileRefreshSchema>;
export type MobileLogoutInput = z.infer<typeof mobileLogoutSchema>;
