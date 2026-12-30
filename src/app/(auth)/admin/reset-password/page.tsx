'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import { GymmyLogo } from '@/components/layout/GymmyLogo';
import { resetPasswordApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';

const resetFormSchema = z
  .object({
    token: z.string().trim().min(20, 'A valid password reset token is required.'),
    newPassword: z
      .string()
      .min(12, 'Password must be at least 12 characters.')
      .max(128, 'Password must not exceed 128 characters.')
      .refine((val) => val.trim().length > 0, 'Password cannot be only whitespace.')
      .refine((val) => new Set(val).size >= 4, 'Password must use at least 4 distinct characters.'),
    confirmNewPassword: z.string().min(1, 'Please confirm your new password.'),
  })
  .superRefine((data, ctx) => {
    if (data.newPassword !== data.confirmNewPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmNewPassword'],
        message: 'New passwords do not match.',
      });
    }
  });

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const urlToken = searchParams.get('token');

  const [token, setToken] = useState('');
  const [hasUrlToken, setHasUrlToken] = useState(() => Boolean(urlToken));
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isTokenError, setIsTokenError] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (urlToken) {
      setToken(urlToken);
      setHasUrlToken(true);
      if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
        window.history.replaceState(null, '', window.location.pathname);
      }
    }
  }, [urlToken]);

  const strengthChecks = useMemo(
    () => [
      { label: 'At least 12 characters', met: newPassword.length >= 12 },
      { label: 'At least 4 distinct characters', met: new Set(newPassword).size >= 4 },
      {
        label: 'Matches password confirmation',
        met: newPassword.length > 0 && newPassword === confirmNewPassword,
      },
    ],
    [newPassword, confirmNewPassword],
  );

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);
    setIsTokenError(false);

    const parsed = resetFormSchema.safeParse({ token, newPassword, confirmNewPassword });
    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message ?? 'Please check your password details.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await resetPasswordApi(parsed.data);
      setSuccessMessage(res.message);
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
        if (err.code === 'INVALID_OR_EXPIRED_RESET_TOKEN') {
          setIsTokenError(true);
        }
      } else {
        setErrorMessage('Unable to reset password. Please request a new reset link.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (successMessage) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
          <div>
            <h1 className="text-base font-bold">Password reset complete</h1>
            <p className="mt-1 text-sm text-emerald-800">{successMessage}</p>
          </div>
        </div>
        <Link
          href="/admin/login"
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
        >
          Continue to Sign In
        </Link>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-slate-900">Set a new password</h1>
        <p className="mt-1 text-sm text-slate-500">
          Choose a strong password of at least 12 characters. All existing sessions will be signed
          out automatically.
        </p>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <p>{errorMessage}</p>
          {isTokenError ? (
            <Link
              href="/admin/forgot-password"
              className="mt-2 inline-block text-xs font-semibold text-rose-900 underline"
            >
              Request a fresh password reset link →
            </Link>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
        {!hasUrlToken ? (
          <div>
            <label htmlFor="reset-token" className="block text-sm font-medium text-slate-700">
              Reset token
            </label>
            <input
              id="reset-token"
              type="text"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste your recovery token"
              className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>
        ) : null}

        <div>
          <label htmlFor="reset-password" className="block text-sm font-medium text-slate-700">
            New password (min. 12 characters)
          </label>
          <div className="relative mt-1.5">
            <input
              id="reset-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="block w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-11 pl-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide new password' : 'Show new password'}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div>
          <label
            htmlFor="reset-confirm-password"
            className="block text-sm font-medium text-slate-700"
          >
            Confirm new password
          </label>
          <div className="relative mt-1.5">
            <input
              id="reset-confirm-password"
              type={showConfirm ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={confirmNewPassword}
              onChange={(e) => setConfirmNewPassword(e.target.value)}
              className="block w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-11 pl-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowConfirm((prev) => !prev)}
              aria-label={showConfirm ? 'Hide confirmation password' : 'Show confirmation password'}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
            >
              {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <ul
          aria-label="Password strength requirements"
          className="space-y-1.5 rounded-xl bg-slate-50 p-3"
        >
          {strengthChecks.map((rule) => (
            <li
              key={rule.label}
              className={`flex items-center gap-2 text-xs ${
                rule.met ? 'font-medium text-emerald-700' : 'text-slate-500'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${rule.met ? 'bg-emerald-600' : 'bg-slate-300'}`}
              />
              {rule.label}
            </li>
          ))}
        </ul>

        <button
          type="submit"
          disabled={submitting}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
        >
          <KeyRound className="h-4 w-4" />
          <span>{submitting ? 'Updating password...' : 'Reset Password'}</span>
        </button>
      </form>

      <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4">
        <Link
          href="/admin/login"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Sign In
        </Link>
        <div className="flex items-center gap-1.5 text-xs text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
          <span>Argon2id + session revocation</span>
        </div>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <GymmyLogo subtitle="Password Recovery" />
        </div>
        <Suspense
          fallback={
            <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          }
        >
          <ResetPasswordForm />
        </Suspense>
      </div>
    </div>
  );
}
