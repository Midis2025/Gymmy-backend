'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Eye, EyeOff, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import { z } from 'zod';
import { GymmyLogo } from '@/components/layout/GymmyLogo';
import { getSetupStatusApi, initialSetupApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { useAuth } from '@/lib/auth/AuthProvider';

const setupFormSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(100),
    email: z.string().trim().email('Please enter a valid email address.').max(254),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters.')
      .max(128, 'Password must not exceed 128 characters.')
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

export default function AdminSetupPage() {
  const router = useRouter();
  const { user, status, setAuthenticatedUser } = useAuth();

  const [checkingStatus, setCheckingStatus] = useState(true);
  const [setupClosed, setSetupClosed] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (
      status === 'authenticated' &&
      user &&
      (user.role === 'admin' || user.role === 'super_admin')
    ) {
      router.replace('/admin');
    }
  }, [status, user, router]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setCheckingStatus(true);
      setStatusError(null);
      try {
        const res = await getSetupStatusApi(controller.signal);
        setSetupClosed(res.superAdminExists || !res.setupRequired);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setStatusError(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to verify setup availability with the database.',
        );
      } finally {
        setCheckingStatus(false);
      }
    })();

    return () => controller.abort();
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);

    const parsed = setupFormSchema.safeParse({
      name,
      email,
      password,
      confirmPassword,
    });

    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message ?? 'Please review the form fields.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await initialSetupApi({
        name: parsed.data.name,
        email: parsed.data.email,
        password: parsed.data.password,
        confirmPassword: parsed.data.confirmPassword,
      });
      setAuthenticatedUser(result.user);
      router.replace('/admin');
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'SUPER_ADMIN_ALREADY_EXISTS') {
          setSetupClosed(true);
        }
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Unable to complete initial Super Admin setup.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <GymmyLogo subtitle="Initial Super Admin Setup" />
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          {checkingStatus ? (
            <div className="space-y-3 py-4">
              <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
              <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
              <div className="h-10 w-full animate-pulse rounded-xl bg-slate-100" />
            </div>
          ) : statusError ? (
            <div role="alert" className="space-y-4">
              <h1 className="text-lg font-bold text-slate-900">Setup Status Unavailable</h1>
              <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                {statusError}
              </p>
              <Link
                href="/admin/login"
                className="inline-flex w-full items-center justify-center rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
              >
                Go to Sign In
              </Link>
            </div>
          ) : setupClosed ? (
            <div className="space-y-4 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <h1 className="text-xl font-bold text-slate-900">Initial Setup Complete</h1>
              <p className="text-sm text-slate-600">
                A Super Admin account already exists for this Gymmy instance. First-time setup is
                permanently closed.
              </p>
              <Link
                href="/admin/login"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                <Lock className="h-4 w-4" />
                Continue to Admin Login
              </Link>
            </div>
          ) : (
            <>
              <div className="mb-6">
                <h1 className="text-xl font-bold text-slate-900">Register First Super Admin</h1>
                <p className="mt-1 text-sm text-slate-500">
                  Create the primary Super Admin account for Gymmy. This one-time setup closes
                  permanently after completion.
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
                <div>
                  <label
                    htmlFor="setup-full-name"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Full name
                  </label>
                  <input
                    id="setup-full-name"
                    name="name"
                    type="text"
                    autoComplete="name"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Morgan"
                    className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="setup-email" className="block text-sm font-medium text-slate-700">
                    Email address
                  </label>
                  <input
                    id="setup-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="founder@gymmy.app"
                    className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="setup-password"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="setup-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="block w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-11 pl-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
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
                  <p className="mt-1 text-xs text-slate-500">
                    Minimum 8 characters with at least 4 distinct characters.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="setup-confirm-password"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Confirm password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="setup-confirm-password"
                      name="confirmPassword"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="block w-full rounded-xl border border-slate-300 bg-white py-2.5 pr-11 pl-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={
                        showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                      }
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 focus:ring-2 focus:ring-emerald-600/30 focus:outline-none disabled:opacity-50"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>{submitting ? 'Provisioning Super Admin...' : 'Create Super Admin'}</span>
                </button>
              </form>

              <div className="mt-6 flex items-center gap-2 border-t border-slate-100 pt-4 text-xs text-slate-500">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>
                  Role is assigned server-side as Super Admin with Argon2id hashing and mandatory
                  audit logging.
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
