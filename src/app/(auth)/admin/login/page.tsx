'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff, Lock, MailCheck, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import { GymmyLogo } from '@/components/layout/GymmyLogo';
import { getSetupStatusApi, resendVerificationApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { useAuth } from '@/lib/auth/AuthProvider';

const loginFormSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
  rememberMe: z.boolean(),
});

export default function AdminLoginPage() {
  const router = useRouter();
  const { user, status, login } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [verificationRequiredEmail, setVerificationRequiredEmail] = useState<string | null>(null);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [resendFeedback, setResendFeedback] = useState<string | null>(null);
  const [setupRequired, setSetupRequired] = useState(false);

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
    if (status !== 'unauthenticated') return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await getSetupStatusApi(controller.signal);
        if (res.setupRequired) {
          setSetupRequired(true);
        }
      } catch {
        // Ignore if setup-status probe fails in isolated test environments
      }
    })();
    return () => controller.abort();
  }, [status]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);
    setVerificationRequiredEmail(null);
    setResendFeedback(null);

    const parsed = loginFormSchema.safeParse({ email, password, rememberMe });
    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message ?? 'Please check your credentials.');
      return;
    }

    setSubmitting(true);
    try {
      await login(parsed.data.email, parsed.data.password, parsed.data.rememberMe);
      router.replace('/admin');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
        if (err.code === 'EMAIL_VERIFICATION_REQUIRED') {
          setVerificationRequiredEmail(parsed.data.email);
        }
      } else {
        setErrorMessage('Unable to sign in. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (!verificationRequiredEmail) return;
    setResendingVerification(true);
    setResendFeedback(null);
    try {
      const res = await resendVerificationApi({ email: verificationRequiredEmail });
      setResendFeedback(res.message);
    } catch (err) {
      setResendFeedback(
        err instanceof ApiClientError ? err.message : 'Unable to resend verification email.',
      );
    } finally {
      setResendingVerification(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <GymmyLogo subtitle="Platform Administration" />
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="mb-6">
            <h1 className="text-xl font-bold text-slate-900">Sign in to Admin Console</h1>
            <p className="mt-1 text-sm text-slate-500">
              Authorized administrator or super-admin credentials required.
            </p>
          </div>

          {setupRequired ? (
            <div className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <p className="font-semibold">Initial Super Admin setup required</p>
              <p className="mt-1 text-xs text-emerald-800">
                No Super Admin account exists yet. Complete one-time registration first.
              </p>
              <Link
                href="/admin/setup"
                className="mt-2.5 inline-flex items-center rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Open Initial Setup →
              </Link>
            </div>
          ) : null}

          {errorMessage ? (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            >
              <p>{errorMessage}</p>
              {verificationRequiredEmail ? (
                <div className="mt-2.5">
                  <button
                    type="button"
                    disabled={resendingVerification}
                    onClick={() => void handleResendVerification()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 shadow-xs ring-1 ring-rose-200 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <MailCheck className="h-3.5 w-3.5" />
                    {resendingVerification ? 'Sending...' : 'Resend verification email'}
                  </button>
                  {resendFeedback ? (
                    <p className="mt-2 text-xs text-rose-900">{resendFeedback}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            <div>
              <label
                htmlFor="admin-login-email"
                className="block text-sm font-medium text-slate-700"
              >
                Email address
              </label>
              <input
                id="admin-login-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@gymmy.local"
                className="mt-1.5 block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="admin-login-password"
                className="block text-sm font-medium text-slate-700"
              >
                Password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="admin-login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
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
            </div>

            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                />
                Keep me signed in
              </label>
              <Link
                href="/admin/forgot-password"
                className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
              >
                Forgot password?
              </Link>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 focus:ring-2 focus:ring-emerald-600/30 focus:outline-none disabled:opacity-50"
            >
              <Lock className="h-4 w-4" />
              <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
            </button>
          </form>

          <div className="mt-6 flex items-center gap-2 border-t border-slate-100 pt-4 text-xs text-slate-500">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>
              Protected by HttpOnly cookies, rotating refresh sessions, and CSRF verification.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
