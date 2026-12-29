import { z } from 'zod';

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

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

export type RegisterInput = z.infer<typeof registerSchema>;
export type InitialSetupInput = z.infer<typeof initialSetupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
