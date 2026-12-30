'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Eye, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { TestDataPill } from '@/components/admin/BillingShared';
import { useToast } from '@/components/ui/ToastProvider';
import { getAdminMemberAnalyticsApi, listAdminMembersApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type {
  AccountStatus,
  AdminMemberAnalyticsDto,
  AdminMemberListItemDto,
  PaginationMeta,
  SubscriptionStatus,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

export function formatPaise(paise: number | null): string {
  if (paise === null) return '—';
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

const MEMBERSHIP_TONES: Record<string, string> = {
  active_paid: 'bg-emerald-100 text-emerald-800',
  active: 'bg-emerald-100 text-emerald-800',
  trialing: 'bg-sky-100 text-sky-800',
  past_due: 'bg-amber-100 text-amber-800',
  cancelled: 'bg-slate-200 text-slate-700',
  expired: 'bg-slate-200 text-slate-700',
  none: 'bg-slate-100 text-slate-500',
};

/** Reads the status straight through; it is never merged with another concept. */
function MembershipBadge({ status }: { status: string }) {
  const tone = MEMBERSHIP_TONES[status] ?? 'bg-slate-100 text-slate-600';
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

export default function AdminMembersPage() {
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [analytics, setAnalytics] = useState<AdminMemberAnalyticsDto | null>(null);
  const [members, setMembers] = useState<AdminMemberListItemDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    totalItems: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [accountStatus, setAccountStatus] = useState<AccountStatus | 'all'>('all');
  const [emailVerified, setEmailVerified] = useState<'all' | 'verified' | 'pending'>('all');
  const [subscriptionStatus, setSubscriptionStatus] = useState<SubscriptionStatus | 'none' | 'all'>(
    'all',
  );
  const [sortBy, setSortBy] = useState<'createdAt' | 'name' | 'email'>('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadAnalytics = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await getAdminMemberAnalyticsApi(signal);
        setAnalytics(res.analytics);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        pushToast({ tone: 'error', title: 'Could not load member analytics' });
      }
    },
    [pushToast],
  );

  const loadMembers = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listAdminMembersApi(
          {
            page,
            limit: 20,
            search: search || undefined,
            accountStatus,
            emailVerified,
            subscriptionStatus,
            sortBy,
            sortOrder,
          },
          signal,
        );
        setMembers(res.members);
        setPagination(res.pagination);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(
          err instanceof ApiClientError ? err.message : 'Could not load the member directory.',
        );
      } finally {
        setLoading(false);
      }
    },
    [page, search, accountStatus, emailVerified, subscriptionStatus, sortBy, sortOrder],
  );

  useEffect(() => {
    if (!isSuperAdmin) return;
    const controller = new AbortController();
    void loadAnalytics(controller.signal);
    return () => controller.abort();
  }, [isSuperAdmin, loadAnalytics]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    const controller = new AbortController();
    void loadMembers(controller.signal);
    return () => controller.abort();
  }, [isSuperAdmin, loadMembers]);

  if (!isSuperAdmin) {
    // The server returns 403 regardless; this only avoids a pointless request.
    return (
      <AdminGuard>
        <AdminShell title="Members" subtitle="Super Admin only">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-6">
            <p className="flex items-center gap-2 font-semibold text-amber-900">
              <ShieldAlert className="h-5 w-5" />
              Restricted to Super Admin
            </p>
            <p className="mt-1 text-sm text-amber-800">
              Member management is reserved for the Super Admin account. This restriction is
              enforced by the API, not by this page.
            </p>
          </div>
        </AdminShell>
      </AdminGuard>
    );
  }

  return (
    <AdminGuard>
      <AdminShell title="Members" subtitle="Registered members, subscriptions and activity">
        <section aria-label="Member analytics" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Analytics</h2>
            <button
              type="button"
              onClick={() => void loadAnalytics()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>

          {analytics ? (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard
                  label="Total members"
                  value={String(analytics.members.total)}
                  hint={`${analytics.members.active} active · ${analytics.members.suspended} suspended`}
                />
                <StatCard
                  label="Verification"
                  value={String(analytics.members.verified)}
                  hint={`${analytics.members.pendingVerification} pending`}
                />
                <StatCard
                  label="New registrations"
                  value={String(analytics.members.registeredLast30Days)}
                  hint={`${analytics.members.registeredLast7Days} in the last 7 days`}
                />
                <StatCard
                  label="Deleted accounts"
                  value={String(analytics.members.deleted)}
                  hint="Soft-deleted records"
                />
                <StatCard
                  label="Trialing"
                  value={String(analytics.subscriptions.trialing)}
                  hint={`${analytics.subscriptions.trialsEverStarted} trials ever started`}
                />
                <StatCard
                  label="Active paid"
                  value={String(analytics.subscriptions.activePaid)}
                  hint={`${analytics.subscriptions.pastDue} past due`}
                />
                <StatCard
                  label="Cancelled / expired"
                  value={`${analytics.subscriptions.cancelled} / ${analytics.subscriptions.expired}`}
                  hint="Subscription records"
                />
                <StatCard
                  label="Programme enrolments"
                  value={String(analytics.enrollments.total)}
                  hint={`${analytics.enrollments.active} active`}
                />
                <StatCard
                  label="Captured payments"
                  value={String(analytics.payments.capturedCount)}
                  hint={formatPaise(analytics.payments.capturedAmountPaise)}
                />
                <StatCard
                  label="Failed payments"
                  value={String(analytics.payments.failedCount)}
                  hint={`${analytics.payments.pendingCount} still pending`}
                />
                <StatCard
                  label="Refunds"
                  value={String(analytics.payments.refundedCount)}
                  hint={formatPaise(analytics.payments.refundedAmountPaise)}
                />
                <StatCard
                  label="Workouts"
                  value={String(analytics.workouts.manualLogged)}
                  hint={`${analytics.workouts.programSessionsCompleted} programme sessions (counted separately)`}
                />
              </div>

              {!analytics.enquiries.tracked ? (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <strong className="font-semibold">Enquiries: not tracked.</strong> No enquiry
                  collection exists yet, so no enquiry figure is shown rather than a misleading
                  zero.
                </p>
              ) : null}
            </>
          ) : (
            <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
          )}
        </section>

        <section aria-label="Member directory" className="mt-8 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Directory</h2>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <label className="relative lg:col-span-2">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
              <span className="sr-only">Search members</span>
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by name or email"
                className="w-full rounded-lg border border-slate-200 py-2 pr-3 pl-9 text-sm"
              />
            </label>

            <label className="text-xs text-slate-500">
              <span className="sr-only">Account status</span>
              <select
                value={accountStatus}
                onChange={(e) => {
                  setAccountStatus(e.target.value as AccountStatus | 'all');
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
              >
                <option value="all">All account statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="pending_verification">Pending verification</option>
                <option value="deleted">Deleted</option>
              </select>
            </label>

            <label>
              <span className="sr-only">Email verification</span>
              <select
                value={emailVerified}
                onChange={(e) => {
                  setEmailVerified(e.target.value as 'all' | 'verified' | 'pending');
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
              >
                <option value="all">Any verification</option>
                <option value="verified">Verified</option>
                <option value="pending">Unverified</option>
              </select>
            </label>

            <label>
              <span className="sr-only">Subscription status</span>
              <select
                value={subscriptionStatus}
                onChange={(e) => {
                  setSubscriptionStatus(e.target.value as SubscriptionStatus | 'none' | 'all');
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
              >
                <option value="all">Any subscription</option>
                <option value="none">No subscription</option>
                <option value="trialing">Trialing</option>
                <option value="active">Active paid</option>
                <option value="past_due">Past due</option>
                <option value="cancelled">Cancelled</option>
                <option value="expired">Expired</option>
              </select>
            </label>
          </div>

          {error ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
              {error}
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-[11px] tracking-wide text-slate-500 uppercase">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => {
                        setSortBy('name');
                        setSortOrder(sortBy === 'name' && sortOrder === 'asc' ? 'desc' : 'asc');
                      }}
                      className="font-semibold uppercase hover:text-slate-800"
                    >
                      Member
                    </button>
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Verification
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Membership
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Enrolments
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Payments
                  </th>
                  <th scope="col" className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => {
                        setSortBy('createdAt');
                        setSortOrder(
                          sortBy === 'createdAt' && sortOrder === 'desc' ? 'asc' : 'desc',
                        );
                      }}
                      className="font-semibold uppercase hover:text-slate-800"
                    >
                      Registered
                    </button>
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    View
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      Loading members…
                    </td>
                  </tr>
                ) : members.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      No members match these filters.
                    </td>
                  </tr>
                ) : (
                  members.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">
                          {m.name}
                          <TestDataPill isTestData={m.isTestData} />
                        </p>
                        <p className="text-xs text-slate-500">{m.email}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            m.emailVerified
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {m.emailVerified ? 'verified' : 'unverified'}
                        </span>
                        <p className="mt-1 text-xs text-slate-500">
                          {m.accountStatus.replace(/_/g, ' ')}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <MembershipBadge status={m.membership.status} />
                        <p className="mt-1 text-xs text-slate-500">
                          {m.membership.planName ?? 'No plan'}
                          {m.trialUsed ? ' · trial used' : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {m.enrollments.active} active
                        <span className="text-slate-400"> / {m.enrollments.total}</span>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {formatPaise(m.payments.capturedAmountPaise)}
                        <p className="text-xs text-slate-500">
                          {m.payments.capturedCount} captured
                          {m.payments.lastPaymentStatus
                            ? ` · last ${m.payments.lastPaymentStatus}`
                            : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{formatDate(m.registeredAt)}</td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/admin/members/${m.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Open
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-sm text-slate-600">
            <p>
              Page {pagination.page} of {pagination.totalPages} · {pagination.totalItems} members
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
                Previous
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </section>
      </AdminShell>
    </AdminGuard>
  );
}
