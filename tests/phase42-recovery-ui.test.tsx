import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ForgotPasswordPage from '@/app/(auth)/admin/forgot-password/page';
import AdminLoginPage from '@/app/(auth)/admin/login/page';
import ResetPasswordPage from '@/app/(auth)/admin/reset-password/page';
import VerifyEmailPage from '@/app/(auth)/admin/verify-email/page';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { resetClientAuthStateForTests } from '@/lib/api/client';
import { AuthProvider } from '@/lib/auth/AuthProvider';
import { resetVerificationAttemptCacheForTests } from '@/lib/auth/verifyEmailDedup';

let mockSearchParams = new URLSearchParams();
const mockReplace = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/admin/login',
  useSearchParams: () => mockSearchParams,
}));

function okJson<T>(data: T, status = 200): Response {
  return new Response(
    JSON.stringify({
      success: true,
      data,
      meta: { requestId: 'req-ui-1', timestamp: new Date().toISOString() },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function errJson(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({
      success: false,
      error: { code, message },
      meta: { requestId: 'req-ui-1', timestamp: new Date().toISOString() },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <AuthProvider>
      <ToastProvider>{ui}</ToastProvider>
    </AuthProvider>,
  );
}

describe('Phase 4.2 Frontend Recovery & Email Verification UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetClientAuthStateForTests();
    resetVerificationAttemptCacheForTests();
    mockSearchParams = new URLSearchParams();
    mockReplace.mockReset();
  });

  it('shows Forgot password link and allows inline resend when login requires email verification', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/me' || url === '/api/v1/auth/csrf') {
        return url === '/api/v1/auth/me'
          ? errJson(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized')
          : okJson({ csrfToken: 'csrf-ui' });
      }
      if (url === '/api/v1/auth/setup-status') {
        return okJson({ setupRequired: false, superAdminExists: true });
      }
      if (url === '/api/v1/auth/login') {
        return errJson(
          403,
          'EMAIL_VERIFICATION_REQUIRED',
          'Please verify your email address before logging in.',
        );
      }
      if (url === '/api/v1/auth/resend-verification') {
        return okJson({
          accepted: true,
          message:
            'If an unverified account exists for this email, a verification link has been sent.',
        });
      }
      return errJson(404, 'NOT_FOUND', 'Not found');
    });

    renderWithProviders(<AdminLoginPage />);

    expect(screen.getByRole('link', { name: /forgot password\?/i })).toHaveAttribute(
      'href',
      '/admin/forgot-password',
    );

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/email address/i), 'pending@gymmy.dev');
    await user.type(screen.getByLabelText(/^password$/i), 'PendingPassword!2026');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/verify your email/i);
    await user.click(screen.getByRole('button', { name: /resend verification email/i }));

    expect(await screen.findByText(/if an unverified account exists/i)).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/v1/auth/resend-verification',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('validates and submits /admin/forgot-password with generic success feedback', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') {
        return errJson(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized');
      }
      if (url === '/api/v1/auth/csrf') {
        return okJson({ csrfToken: 'csrf-ui' });
      }
      if (url === '/api/v1/auth/forgot-password') {
        return okJson({
          accepted: true,
          message: 'If an account matches this email, a password reset link has been sent.',
        });
      }
      return errJson(404, 'NOT_FOUND', 'Not found');
    });

    renderWithProviders(<ForgotPasswordPage />);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/email address/i), 'bad-email');
    await user.click(screen.getByRole('button', { name: /send reset link/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/valid email/i);

    await user.clear(screen.getByLabelText(/email address/i));
    await user.type(screen.getByLabelText(/email address/i), 'admin@gymmy.dev');
    await user.click(screen.getByRole('button', { name: /send reset link/i }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      /password reset link has been sent/i,
    );
  });

  it('validates 12-char password and completes reset on /admin/reset-password from URL token', async () => {
    mockSearchParams = new URLSearchParams('token=ResetTokenExample1234567890');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') {
        return errJson(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized');
      }
      if (url === '/api/v1/auth/csrf') {
        return okJson({ csrfToken: 'csrf-ui' });
      }
      if (url === '/api/v1/auth/reset-password') {
        return okJson({
          reset: true,
          message: 'Your password has been reset. Please sign in with your new password.',
        });
      }
      return errJson(404, 'NOT_FOUND', 'Not found');
    });

    renderWithProviders(<ResetPasswordPage />);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/new password \(min\. 12 characters\)/i), 'short');
    await user.type(screen.getByLabelText(/confirm new password/i), 'short');
    await user.click(screen.getByRole('button', { name: /reset password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 12 characters/i);

    await user.clear(screen.getByLabelText(/new password \(min\. 12 characters\)/i));
    await user.clear(screen.getByLabelText(/confirm new password/i));
    await user.type(
      screen.getByLabelText(/new password \(min\. 12 characters\)/i),
      'ValidStrongPassword!2026',
    );
    await user.type(screen.getByLabelText(/confirm new password/i), 'ValidStrongPassword!2026');
    await user.click(screen.getByRole('button', { name: /reset password/i }));

    expect(await screen.findByText(/password reset complete/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /continue to sign in/i })).toHaveAttribute(
      'href',
      '/admin/login',
    );
  });

  it('auto-verifies URL token cleanly on /admin/verify-email and deduplicates StrictMode retries', async () => {
    mockSearchParams = new URLSearchParams('token=VerifyTokenExample1234567890');
    let verifyCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') {
        return errJson(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized');
      }
      if (url === '/api/v1/auth/csrf') {
        return okJson({ csrfToken: 'csrf-ui' });
      }
      if (url === '/api/v1/auth/verify-email') {
        verifyCalls += 1;
        return okJson({
          verified: true,
          message: 'Email verified successfully. You can now sign in.',
        });
      }
      return errJson(404, 'NOT_FOUND', 'Not found');
    });

    render(
      <React.StrictMode>
        <AuthProvider>
          <ToastProvider>
            <VerifyEmailPage />
          </ToastProvider>
        </AuthProvider>
      </React.StrictMode>,
    );

    expect(await screen.findByText(/account verified/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(verifyCalls).toBe(1);
    });
    expect(screen.getByRole('link', { name: /sign in to gymmy/i })).toHaveAttribute(
      'href',
      '/admin/login',
    );
  });

  it('scrubs ?token= from URL without canceling /admin/verify-email when searchParams reactively clear', async () => {
    window.history.replaceState(null, '', '/admin/verify-email?token=ScrubVerifyToken1234567890');
    mockSearchParams = new URLSearchParams('token=ScrubVerifyToken1234567890');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/me') {
        return errJson(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized');
      }
      if (url === '/api/v1/auth/csrf') {
        return okJson({ csrfToken: 'csrf-ui' });
      }
      if (url === '/api/v1/auth/verify-email') {
        // Simulate Next.js clearing reactive searchParams after history.replaceState.
        mockSearchParams = new URLSearchParams();
        return okJson({
          verified: true,
          message: 'Email verified successfully. You can now sign in.',
        });
      }
      return errJson(404, 'NOT_FOUND', 'Not found');
    });

    const { rerender } = renderWithProviders(<VerifyEmailPage />);
    rerender(
      <AuthProvider>
        <ToastProvider>
          <VerifyEmailPage />
        </ToastProvider>
      </AuthProvider>,
    );

    expect(await screen.findByText(/account verified/i)).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it('keeps reset-token input hidden and scrubs URL ?token= on /admin/reset-password', async () => {
    window.history.replaceState(null, '', '/admin/reset-password?token=ScrubResetToken1234567890');
    mockSearchParams = new URLSearchParams('token=ScrubResetToken1234567890');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      errJson(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized'),
    );

    const { rerender } = renderWithProviders(<ResetPasswordPage />);
    await waitFor(() => {
      expect(window.location.search).toBe('');
    });

    mockSearchParams = new URLSearchParams();
    rerender(
      <AuthProvider>
        <ToastProvider>
          <ResetPasswordPage />
        </ToastProvider>
      </AuthProvider>,
    );

    expect(screen.queryByLabelText(/reset token/i)).not.toBeInTheDocument();
  });
});
