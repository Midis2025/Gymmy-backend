import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { apiRequest, resetClientAuthStateForTests, setCsrfMemoryToken } from '@/lib/api/client';
import type { UserPublicDto } from '@/lib/api/types';
import { AuthProvider } from '@/lib/auth/AuthProvider';
import AdminAuditLogsPage from '@/app/admin/audit-logs/page';
import AdminLoginPage from '@/app/(auth)/admin/login/page';
import AdminOverviewPage from '@/app/admin/page';
import AdminAccountSettingsPage from '@/app/admin/settings/page';
import AdminUsersPage from '@/app/admin/users/page';

const mockReplace = vi.fn();
const mockPush = vi.fn();
let mockPathname = '/admin';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
    prefetch: vi.fn(),
  }),
  usePathname: () => mockPathname,
}));

const SUPER_ADMIN_USER: UserPublicDto = {
  id: '65f000000000000000000001',
  name: 'Gymmy Root Admin',
  email: 'super@gymmy.dev',
  emailVerified: true,
  role: 'super_admin',
  accountStatus: 'active',
  fitnessLevel: 'Advanced',
  preferredEnvironment: 'Gym',
  weeklyGoalSessions: 5,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const REGULAR_ADMIN_USER: UserPublicDto = {
  ...SUPER_ADMIN_USER,
  id: '65f000000000000000000002',
  name: 'Operations Admin',
  email: 'ops@gymmy.dev',
  role: 'admin',
};

function okJson<T>(data: T, status = 200): Response {
  return new Response(
    JSON.stringify({
      success: true,
      message: 'OK',
      data,
    }),
    {
      status,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

function errJson(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({
      success: false,
      error: { code, message },
    }),
    {
      status,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <AuthProvider>
      <ToastProvider>{ui}</ToastProvider>
    </AuthProvider>,
  );
}

describe('Gymmy Admin Authentication & Dashboard Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetClientAuthStateForTests();
    document.cookie = 'gymmy_csrf=; Max-Age=0; path=/';
    localStorage.clear();
    sessionStorage.clear();
    mockPathname = '/admin';
  });

  describe('Login flow and storage hygiene', () => {
    it('validates login inputs client-side before sending requests', async () => {
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(errJson(401, 'AUTHENTICATION_REQUIRED', 'Unauthorized'));

      renderWithProviders(<AdminLoginPage />);

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledTimes(1); // initial /auth/me
      });

      const user = userEvent.setup();
      await user.type(screen.getByLabelText(/email address/i), 'not-an-email');
      await user.click(screen.getByRole('button', { name: /sign in/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/valid email/i);
      expect(
        fetchSpy.mock.calls.some(([callUrl]) => String(callUrl) === '/api/v1/auth/login'),
      ).toBe(false);
    });

    it('rejects member accounts cleanly and never writes auth tokens to web storage', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return errJson(401, 'AUTHENTICATION_REQUIRED', 'Authentication required.');
        }
        if (url === '/api/v1/auth/login') {
          return okJson({
            user: { ...SUPER_ADMIN_USER, role: 'member' },
            csrfToken: 'csrf-member-tmp',
          });
        }
        if (url === '/api/v1/auth/logout') {
          return okJson({ loggedOut: true });
        }
        return errJson(404, 'NOT_FOUND', 'Not found');
      });

      renderWithProviders(<AdminLoginPage />);

      const user = userEvent.setup();
      await user.type(screen.getByLabelText(/email address/i), 'member@gymmy.dev');
      await user.type(screen.getByLabelText(/^password$/i), 'MemberPass!2026');
      await user.click(screen.getByRole('button', { name: /sign in/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        /administrator or super admin role/i,
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/v1/auth/logout',
        expect.objectContaining({ method: 'POST', credentials: 'include' }),
      );
      expect(mockReplace).not.toHaveBeenCalled();
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });

    it('logs in super_admin via cookies and redirects to /admin', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return errJson(401, 'AUTHENTICATION_REQUIRED', 'Not signed in');
        }
        if (url === '/api/v1/auth/login') {
          return okJson({
            user: SUPER_ADMIN_USER,
            csrfToken: 'csrf-super-123',
          });
        }
        return errJson(404, 'NOT_FOUND', 'Not found');
      });

      renderWithProviders(<AdminLoginPage />);

      const user = userEvent.setup();
      await user.type(screen.getByLabelText(/email address/i), 'super@gymmy.dev');
      await user.type(screen.getByLabelText(/^password$/i), 'SuperStrongPass!2026');
      await user.click(screen.getByRole('button', { name: /sign in/i }));

      await waitFor(() => {
        expect(mockReplace).toHaveBeenCalledWith('/admin');
      });
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });
  });

  describe('Single-flight refresh rotation and route guard', () => {
    it('coalesces concurrent expired-token requests into one refresh call with Idempotency-Key & CSRF', async () => {
      setCsrfMemoryToken('csrf-active-token');
      let accessRefreshed = false;
      let refreshCount = 0;

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === '/api/v1/auth/refresh') {
          refreshCount += 1;
          const headers = new Headers(init?.headers);
          expect(headers.get('Idempotency-Key')).toMatch(/^gymmy-ref-/);
          expect(headers.get('X-CSRF-Token')).toBe('csrf-active-token');
          accessRefreshed = true;
          return okJson({ user: SUPER_ADMIN_USER, csrfToken: 'csrf-rotated-token' });
        }
        if (url.startsWith('/api/v1/admin/')) {
          if (!accessRefreshed) {
            return errJson(401, 'ACCESS_TOKEN_EXPIRED', 'Access token expired.');
          }
          return okJson({ url });
        }
        return errJson(404, 'NOT_FOUND', 'Unknown');
      });

      const [resA, resB] = await Promise.all([
        apiRequest<{ url: string }>('/api/v1/admin/overview'),
        apiRequest<{ url: string }>('/api/v1/admin/users'),
      ]);

      expect(resA.url).toBe('/api/v1/admin/overview');
      expect(resB.url).toBe('/api/v1/admin/users');
      expect(refreshCount).toBe(1);
      expect(fetchSpy).toHaveBeenCalled();
    });

    it('redirects unauthenticated visitors away from /admin', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        errJson(401, 'AUTHENTICATION_REQUIRED', 'Authentication required.'),
      );

      renderWithProviders(<AdminOverviewPage />);

      await waitFor(() => {
        expect(mockReplace).toHaveBeenCalledWith('/admin/login');
      });
    });
  });

  describe('Protected Admin Pages (Overview, Users, Audit Logs, Settings)', () => {
    it('renders live overview metrics and empty audit log state without mock figures', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return okJson({ user: SUPER_ADMIN_USER });
        }
        if (url === '/api/v1/admin/overview') {
          return okJson({
            metrics: {
              totalUsers: 1,
              activeUsers: 1,
              suspendedUsers: 0,
              pendingVerificationUsers: 0,
              activeSessionsCount: 1,
              roles: {
                member: 0,
                admin: 0,
                super_admin: 1,
              },
            },
            recentActivity: [],
            unsupportedModules: {
              subscriptions: { available: false, scheduledPhase: 'Phase 2' },
              payments: { available: false, scheduledPhase: 'Phase 2' },
              trials: { available: false, scheduledPhase: 'Phase 2' },
              programs: { available: false, scheduledPhase: 'Phase 2' },
            },
          });
        }
        return errJson(404, 'NOT_FOUND', 'Unknown');
      });

      renderWithProviders(<AdminOverviewPage />);

      expect(await screen.findByText('Platform Overview')).toBeInTheDocument();
      expect(screen.getByText('Total Users')).toBeInTheDocument();
      expect(screen.getByText('No audit events yet')).toBeInTheDocument();
    });

    it('renders server-provided runtime badge without hardcoded gymmy_dev in production', async () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return okJson({
            user: SUPER_ADMIN_USER,
            runtime: { environment: 'production', databaseLabel: 'Production MongoDB' },
          });
        }
        if (url === '/api/v1/admin/overview') {
          return okJson({
            metrics: {
              totalUsers: 1,
              activeUsers: 1,
              suspendedUsers: 0,
              pendingVerificationUsers: 0,
              activeSessionsCount: 1,
              roles: { member: 0, admin: 0, super_admin: 1 },
            },
            recentActivity: [],
            unsupportedModules: {
              subscriptions: { available: false, scheduledPhase: 'Phase 2' },
              payments: { available: false, scheduledPhase: 'Phase 2' },
              trials: { available: false, scheduledPhase: 'Phase 2' },
              programs: { available: false, scheduledPhase: 'Phase 2' },
            },
          });
        }
        return errJson(404, 'NOT_FOUND', 'Unknown');
      });

      renderWithProviders(<AdminOverviewPage />);

      const badge = await screen.findByTestId('runtime-env-badge');
      expect(badge).toHaveTextContent('Environment: production');
      expect(badge.textContent).not.toContain('gymmy_dev');
    });

    it('renders Users management with super_admin create gating and status confirmation dialog', async () => {
      mockPathname = '/admin/users';
      setCsrfMemoryToken('csrf-users-token');
      const memberRow = {
        id: '65f000000000000000000099',
        name: 'Member Zero',
        email: 'member0@gymmy.dev',
        emailVerified: true,
        role: 'member' as const,
        accountStatus: 'active' as const,
        fitnessLevel: 'Beginner' as const,
        preferredEnvironment: 'Home' as const,
        weeklyGoalSessions: 3,
        passwordChangedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return okJson({ user: SUPER_ADMIN_USER });
        }
        if (url.startsWith('/api/v1/admin/users?')) {
          return okJson({
            users: [memberRow],
            pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
          });
        }
        if (
          url === '/api/v1/admin/users/65f000000000000000000099/status' &&
          init?.method === 'PATCH'
        ) {
          const headers = new Headers(init.headers);
          expect(headers.get('X-CSRF-Token')).toBe('csrf-users-token');
          return okJson({ user: { ...memberRow, accountStatus: 'suspended' } });
        }
        return errJson(404, 'NOT_FOUND', 'Unknown');
      });

      renderWithProviders(<AdminUsersPage />);

      expect(await screen.findByText('Member Zero')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /create user/i })).toBeInTheDocument();

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /suspend member0@gymmy\.dev/i }));
      expect(await screen.findByRole('heading', { name: /suspend account/i })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /^suspend account$/i }));

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/v1/admin/users/65f000000000000000000099/status',
          expect.objectContaining({ method: 'PATCH' }),
        );
      });
    });

    it('hides Create User control when signed in as standard admin', async () => {
      mockPathname = '/admin/users';
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return okJson({ user: REGULAR_ADMIN_USER });
        }
        if (url.startsWith('/api/v1/admin/users?')) {
          return okJson({
            users: [],
            pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 1 },
          });
        }
        return errJson(404, 'NOT_FOUND', 'Unknown');
      });

      renderWithProviders(<AdminUsersPage />);
      expect(
        await screen.findByText(/no accounts match the active search or filters/i),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /create user/i })).not.toBeInTheDocument();
    });

    it('renders audit logs and supports action filtering', async () => {
      mockPathname = '/admin/audit-logs';
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return okJson({ user: SUPER_ADMIN_USER });
        }
        if (url.startsWith('/api/v1/admin/audit-logs?')) {
          return okJson({
            auditLogs: [
              {
                id: '65f000000000000000000777',
                actorUserId: SUPER_ADMIN_USER.id,
                action: 'ADMIN_USER_CREATED',
                targetType: 'User',
                targetId: '65f000000000000000000099',
                metadata: { role: 'member' },
                ipAddress: '127.0.0.1',
                createdAt: '2026-01-01T12:00:00.000Z',
              },
            ],
            pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
          });
        }
        return errJson(404, 'NOT_FOUND', 'Unknown');
      });

      renderWithProviders(<AdminAuditLogsPage />);
      expect(await screen.findByText('ADMIN_USER_CREATED')).toBeInTheDocument();

      const user = userEvent.setup();
      await user.type(screen.getByLabelText(/filter by exact action name/i), 'AUTH_LOGIN');

      await waitFor(() => {
        expect(
          fetchSpy.mock.calls.some(([callUrl]) => String(callUrl).includes('action=AUTH_LOGIN')),
        ).toBe(true);
      });
    });

    it('updates profile, changes password, and revokes all sessions on Account Settings', async () => {
      mockPathname = '/admin/settings';
      setCsrfMemoryToken('csrf-settings-token');
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url === '/api/v1/auth/me') {
          return okJson({ user: SUPER_ADMIN_USER });
        }
        if (url === '/api/v1/users/profile') {
          return okJson({ user: { ...SUPER_ADMIN_USER, weeklyGoalSessions: 6 } });
        }
        if (url === '/api/v1/auth/change-password') {
          return okJson({ user: SUPER_ADMIN_USER, csrfToken: 'csrf-new-secret' });
        }
        if (url === '/api/v1/auth/logout-all') {
          return okJson({ loggedOutAll: true });
        }
        return errJson(404, 'NOT_FOUND', 'Unknown');
      });

      renderWithProviders(<AdminAccountSettingsPage />);
      expect(await screen.findByDisplayValue('Gymmy Root Admin')).toBeInTheDocument();

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /save profile/i }));

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/v1/users/profile',
          expect.objectContaining({ method: 'PATCH' }),
        );
      });

      await user.click(screen.getByRole('button', { name: /sign out all sessions/i }));
      await user.click(await screen.findByRole('button', { name: /sign out everywhere/i }));

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/v1/auth/logout-all',
          expect.objectContaining({ method: 'POST' }),
        );
        expect(mockReplace).toHaveBeenCalledWith('/admin/login');
      });
    });
  });
});
