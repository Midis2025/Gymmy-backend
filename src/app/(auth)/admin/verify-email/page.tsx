'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AlertCircle, CheckCircle2, Loader2, MailCheck } from 'lucide-react';
import { z } from 'zod';
import { GymmyLogo } from '@/components/layout/GymmyLogo';
import { resendVerificationApi, verifyEmailApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { getOrCreateVerificationAttempt } from '@/lib/auth/verifyEmailDedup';

const resendEmailSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
});

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const queryToken = searchParams.get('token')?.trim() ?? '';

  // Latch the query token in state so scrubbing ?token= via history.replaceState
  // (which causes Next.js useSearchParams to emit '') never cancels the in-flight verification.
  const [capturedToken, setCapturedToken] = useState(queryToken);
  const [status, setStatus] = useState<'idle' | 'verifying' | 'verified' | 'error'>(
    queryToken ? 'verifying' : 'idle',
  );
  const [message, setMessage] = useState<string | null>(null);
  const [resendEmail, setResendEmail] = useState('');
  const [resending, setResending] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);

  useEffect(() => {
    if (queryToken && queryToken !== capturedToken) {
      setCapturedToken(queryToken);
    }
  }, [queryToken, capturedToken]);

  useEffect(() => {
    if (!capturedToken) {
      setStatus('idle');
      return;
    }

    let cancelled = false;
    setStatus('verifying');

    const attemptPromise = getOrCreateVerificationAttempt(capturedToken, () =>
      verifyEmailApi({ token: capturedToken }),
    );
    if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }

    void attemptPromise
      .then((res) => {
        if (cancelled) return;
        setStatus('verified');
        setMessage(res.message);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setStatus('error');
        setMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Verification failed. Your link may have expired or already been used.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [capturedToken]);

  const handleResend = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setResendMessage(null);
    setResendError(null);

    const parsed = resendEmailSchema.safeParse({ email: resendEmail });
    if (!parsed.success) {
      setResendError(parsed.error.issues[0]?.message ?? 'Please enter a valid email address.');
      return;
    }

    setResending(true);
    try {
      const res = await resendVerificationApi({ email: parsed.data.email });
      setResendMessage(res.message);
    } catch (err) {
      setResendError(
        err instanceof ApiClientError ? err.message : 'Unable to send verification email.',
      );
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <div className="mb-5">
        <h1 className="text-xl font-bold text-slate-900">Email Verification</h1>
        <p className="mt-1 text-sm text-slate-500">
          Confirming your email address activates your Gymmy account.
        </p>
      </div>

      {status === 'verifying' ? (
        <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
          <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
          <span>Verifying your email address...</span>
        </div>
      ) : null}

      {status === 'verified' ? (
        <div>
          <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            <div>
              <p className="font-semibold">Account verified</p>
              <p className="mt-1 text-xs text-emerald-800">{message}</p>
            </div>
          </div>
          <Link
            href="/admin/login"
            className="mt-5 flex w-full items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            Sign In to Gymmy
          </Link>
        </div>
      ) : null}

      {status === 'error' ? (
        <div
          role="alert"
          className="mb-5 flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <div>
            <p className="font-semibold">Verification link invalid or expired</p>
            <p className="mt-1 text-xs text-rose-700">
              {message ??
                'Verification links are valid once and expire after 30 minutes. Request a fresh link below.'}
            </p>
          </div>
        </div>
      ) : null}

      {status === 'idle' || status === 'error' ? (
        <div className="mt-4 border-t border-slate-100 pt-5">
          <h2 className="text-sm font-semibold text-slate-900">Need a new verification link?</h2>
          <p className="mt-1 text-xs text-slate-500">
            Enter your email address to receive a fresh one-time verification link.
          </p>

          {resendError ? (
            <div
              role="alert"
              className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800"
            >
              {resendError}
            </div>
          ) : null}

          {resendMessage ? (
            <div
              role="status"
              className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900"
            >
              {resendMessage}
            </div>
          ) : null}

          <form onSubmit={(e) => void handleResend(e)} noValidate className="mt-3 space-y-3">
            <div>
              <label htmlFor="verify-resend-email" className="sr-only">
                Email address
              </label>
              <input
                id="verify-resend-email"
                type="email"
                required
                value={resendEmail}
                onChange={(e) => setResendEmail(e.target.value)}
                placeholder="you@example.com"
                className="block w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={resending}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <MailCheck className="h-4 w-4" />
              <span>{resending ? 'Sending link...' : 'Resend Verification Email'}</span>
            </button>
          </form>

          <div className="mt-4 text-center">
            <Link
              href="/admin/login"
              className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
            >
              Back to Sign In
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <div className="flex min-h-screen flex-col justify-center bg-slate-50 px-4 py-12 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <GymmyLogo subtitle="Email Verification" />
        </div>
        <Suspense
          fallback={
            <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          }
        >
          <VerifyEmailContent />
        </Suspense>
      </div>
    </div>
  );
}
