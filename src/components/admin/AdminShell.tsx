'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  Apple,
  BarChart3,
  CreditCard,
  Dumbbell,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  Receipt,
  Repeat,
  Settings,
  Shield,
  ShieldCheck,
  TestTube2,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { GymmyLogo } from '@/components/layout/GymmyLogo';
import { useToast } from '@/components/ui/ToastProvider';
import { useAuth } from '@/lib/auth/AuthProvider';

/**
 * `superAdminOnly` hides an entry a regular admin cannot use. It is a
 * convenience, not a control: every one of these surfaces enforces its own role
 * requirement on the server, so hiding the link changes nothing about access.
 */
const PRIMARY_NAV = [
  { href: '/admin', label: 'Dashboard', icon: LayoutDashboard, superAdminOnly: false },
  { href: '/admin/members', label: 'Members', icon: UserCog, superAdminOnly: true },
  { href: '/admin/programs', label: 'Programmes', icon: Dumbbell, superAdminOnly: false },
  { href: '/admin/nutrition', label: 'Nutrition', icon: Apple, superAdminOnly: false },
  { href: '/admin/billing', label: 'Billing', icon: CreditCard, superAdminOnly: true },
  {
    href: '/admin/subscriptions',
    label: 'Subscriptions',
    icon: Repeat,
    superAdminOnly: true,
  },
  { href: '/admin/payments', label: 'Payments', icon: Receipt, superAdminOnly: true },
  { href: '/admin/enquiries', label: 'Enquiries', icon: MessageSquare, superAdminOnly: false },
  { href: '/admin/analytics', label: 'Analytics', icon: BarChart3, superAdminOnly: true },
  { href: '/admin/users', label: 'Users', icon: Users, superAdminOnly: false },
  { href: '/admin/administrators', label: 'Administrators', icon: Shield, superAdminOnly: false },
  { href: '/admin/audit-logs', label: 'Audit Logs', icon: Activity, superAdminOnly: false },
  { href: '/admin/test-data', label: 'Test Data', icon: TestTube2, superAdminOnly: true },
  { href: '/admin/settings', label: 'Account Settings', icon: Settings, superAdminOnly: false },
] as const;

/**
 * Capabilities that genuinely do not exist yet.
 *
 * Listed so the gap stays visible rather than implied. Phase 6 built the
 * billing, subscription and payment consoles, so they left this list; what
 * remains is blocked on external decisions rather than on effort.
 */
const PLANNED_MODULES = ['Mobile billing', 'Outbound enquiry email'] as const;

export function AdminShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, runtimeContext, logout } = useAuth();
  const { pushToast } = useToast();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const handleLogout = async () => {
    setSigningOut(true);
    try {
      await logout();
      pushToast({ tone: 'success', title: 'Signed out cleanly' });
      router.replace('/admin/login');
    } catch {
      pushToast({ tone: 'error', title: 'Sign out encountered an error' });
    } finally {
      setSigningOut(false);
    }
  };

  const navContent = (
    <div className="flex h-full flex-col justify-between">
      <div>
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <GymmyLogo />
          <button
            type="button"
            aria-label="Close navigation drawer"
            onClick={() => setMobileOpen(false)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="Admin navigation" className="space-y-1 p-3">
          {PRIMARY_NAV.filter((item) => !item.superAdminOnly || user?.role === 'super_admin').map(
            (item) => {
              const Icon = item.icon;
              const active =
                item.href === '/admin' ? pathname === '/admin' : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            },
          )}
        </nav>

        <div className="mx-3 mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
            <Lock className="h-3 w-3" />
            Planned Modules
          </p>
          <ul className="mt-2 space-y-1 text-xs text-slate-500">
            {PLANNED_MODULES.map((mod) => (
              <li key={mod} className="flex items-center justify-between">
                <span>{mod}</span>
                <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                  Planned
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="border-t border-slate-200 p-3">
        {user ? (
          <div className="mb-2.5 rounded-xl bg-slate-50 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-sm font-semibold text-slate-900">{user.name}</p>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                <ShieldCheck className="h-3 w-3" />
                {user.role === 'super_admin' ? 'Super Admin' : 'Admin'}
              </span>
            </div>
            <p className="truncate text-xs text-slate-500">{user.email}</p>
          </div>
        ) : null}

        <button
          type="button"
          onClick={() => void handleLogout()}
          disabled={signingOut}
          className="flex w-full items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
        >
          <LogOut className="h-4 w-4" />
          <span>{signingOut ? 'Signing out...' : 'Sign Out'}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block">
        <div className="sticky top-0 h-screen">{navContent}</div>
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 h-full w-64 bg-white shadow-xl">{navContent}</aside>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold text-slate-900">{title}</h1>
              {subtitle ? <p className="truncate text-xs text-slate-500">{subtitle}</p> : null}
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span
              data-testid="runtime-env-badge"
              className="hidden rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700 sm:inline-block"
            >
              {runtimeContext
                ? runtimeContext.environment === 'production'
                  ? 'Environment: production'
                  : `Env: ${runtimeContext.environment} · DB: ${runtimeContext.databaseLabel}`
                : 'Environment: verified'}
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </div>
  );
}
