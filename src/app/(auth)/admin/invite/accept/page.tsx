'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import { GymmyLogo } from '@/components/layout/GymmyLogo';
import { acceptAdminInvitationApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { useAuth } from '@/lib/auth/AuthProvider';

const acceptFormSchema = z
  .object({
    token: z.string().trim().min(20, 'A valid invitation token is required.'),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters.')
      .max(128)
      .refine((val) => val.trim().length > 0, 'Password cannot be only whitespace.')
      .refine((val) => new Set(val).size >= 4, 'Password must use at least 4 distinct characters.'),
    confirmPassword: z.string().min(1, 'Please confirm your password.'),
  })
  .superRefine((data, ctx) => {
    if (data.password !== data.confirmPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmPassword'],
        message: 'Passwords do not match.',
      });
    }
  });

function AcceptInvitationForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { setAuthenticatedUser } = useAuth();

  const urlToken = searchParams.get('token');
  const [token, setToken] = useState('');
  const [hasUrlToken, setHasUrlToken] = useState(() => Boolean(urlToken));
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (urlToken) {
      setToken(urlToken);
      setHasUrlToken(true);
      if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
        window.history.replaceState(null, '', window.location.pathname);
      }
    }
  }, [urlToken]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);

    const parsed = acceptFormSchema.safeParse({ token, password, confirmPassword });
    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message ?? 'Please review your password details.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await acceptAdminInvitationApi(parsed.data);
      setAuthenticatedUser(result.user);
      router.replace('/admin');
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError ? err.message : 'Unable to accept administrator invitation.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-slate-900">Accept Administrator Invitation</h1>
        <p className="mt-1 text-sm text-slate-500">
          Set a strong password to activate your Gymmy administrator account.
        </p>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {errorMessage}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
        {!hasUrlToken ? (
          <div>
            <label htmlFor="invite-token" className="block text-sm font-medium text-slate-700">
              Invitation Token
            </label>
            <input
              id="invite-token"
              type="text"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste your invitation token"
              className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>
        ) : null}

        <div>
          <label htmlFor="invite-password" className="block text-sm font-medium text-slate-700">
            New Password
          </label>
          <div className="relative mt-1.5">
            <input
              id="invite-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="block w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-11 pl-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div>
          <label
            htmlFor="invite-confirm-password"
            className="block text-sm font-medium text-slate-700"
          >
            Confirm Password
          </label>
          <input
            id="invite-confirm-password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
        >
          <KeyRound className="h-4 w-4" />
          <span>{submitting ? 'Activating account...' : 'Set Password & Sign In'}</span>
        </button>
      </form>

      <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4 text-xs text-slate-500">
        <span className="flex items-center gap-1.5">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          Single-use invitation token
        </span>
        <Link href="/admin/login" className="font-medium text-emerald-700 hover:underline">
          Back to login
        </Link>
      </div>
    </div>
  );
}

export default function AcceptInvitationPage() {
  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <GymmyLogo subtitle="Administrator Onboarding" />
        </div>
        <Suspense
          fallback={
            <div className="h-72 animate-pulse rounded-2xl border border-slate-200 bg-white p-8" />
          }
        >
          <AcceptInvitationForm />
        </Suspense>
      </div>
    </div>
  );
}
