'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import {
  formatDate,
  formatPaise,
  Pager,
  StatusPill,
  TestDataPill,
} from '@/components/admin/BillingShared';
import { listAdminSubscriptionsApi, listAdminTrialsApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { AdminSubscriptionRowDto, AdminTrialRowDto, PaginationMeta } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const STATUS_OPTIONS = [
  'all',
  'pending',
  'trialing',
  'active',
  'past_due',
  'cancelled',
  'expired',
] as const;
const PLAN_OPTIONS = ['all', 'monthly', 'quarterly', 'annual'] as const;

const EMPTY_PAGINATION: PaginationMeta = { page: 1, limit: 20, totalItems: 0, totalPages: 1 };

export default function AdminSubscriptionsPage() {
  const { user: actor } = useAuth();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [tab, setTab] = useState<'subscriptions' | 'trials'>('subscriptions');
  const [rows, setRows] = useState<AdminSubscriptionRowDto[]>([]);
  const [trials, setTrials] = useState<AdminTrialRowDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>(EMPTY_PAGINATION);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>('all');
  const [planCode, setPlanCode] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        if (tab === 'subscriptions') {
          const res = await listAdminSubscriptionsApi(
            { page, limit: 20, status, planCode, search: search || undefined },
            signal,
          );
          setRows(res.items);
          setPagination(res.pagination);
        } else {
          const res = await listAdminTrialsApi(
            { page, limit: 20, search: search || undefined },
            signal,
          );
          setTrials(res.items);
          setPagination(res.pagination);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Could not load the directory.');
      } finally {
        setLoading(false);
      }
    },
    [tab, page, status, planCode, search],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!isSuperAdmin) {
    return (
      <AdminGuard>
        <AdminShell title="Subscriptions" subtitle="Memberships and trials">
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Subscription administration is restricted to Super Admins.
          </div>
        </AdminShell>
      </AdminGuard>
    );
  }

  return (
    <AdminGuard>
      <AdminShell title="Subscriptions" subtitle="Memberships and trials">
        <div className="space-y-4">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              {error}
            </div>
          ) : null}

          <div className="flex gap-1 border-b border-slate-200">
            {(['subscriptions', 'trials'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setTab(t);
                  setPage(1);
                }}
                className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium capitalize ${
                  tab === t
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-slate-400" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by member name or email"
                className="w-full rounded-lg border border-slate-200 py-2 pr-2.5 pl-8 text-sm"
              />
            </div>
            {tab === 'subscriptions' ? (
              <>
                <select
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                >
                  {STATUS_OPTIONS.map((s) => (
                    <option key={s} value={s}>
                      {s === 'all' ? 'All statuses' : s.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
                <select
                  value={planCode}
                  onChange={(e) => {
                    setPlanCode(e.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                >
                  {PLAN_OPTIONS.map((p) => (
                    <option key={p} value={p}>
                      {p === 'all' ? 'All plans' : p}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            {tab === 'subscriptions' ? (
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-[11px] tracking-wide text-slate-500 uppercase">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Member</th>
                    <th className="px-4 py-2.5 font-semibold">Plan</th>
                    <th className="px-4 py-2.5 font-semibold">Paid</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold">Current period</th>
                    <th className="px-4 py-2.5 font-semibold">Cancellation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        {loading ? 'Loading…' : 'No subscription matches these filters.'}
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr key={row.id}>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">
                            {row.memberName ?? 'Unknown member'}
                            <TestDataPill isTestData={row.isTestData} />
                          </p>
                          <p className="text-xs text-slate-500">{row.memberEmail ?? '—'}</p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-slate-700">{row.planName ?? row.planCode ?? '—'}</p>
                          <p className="text-xs text-slate-500">
                            {row.kind === 'trial_internal' ? 'Cardless trial' : 'Paid order'}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          {row.amountPaise === null ? '—' : formatPaise(row.amountPaise)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusPill value={row.status} />
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {row.currentPeriodStart ? (
                            <>
                              {formatDate(row.currentPeriodStart)} →{' '}
                              {formatDate(row.currentPeriodEnd)}
                            </>
                          ) : row.trialEndsAt ? (
                            <>Trial ends {formatDate(row.trialEndsAt)}</>
                          ) : (
                            <span className="text-slate-400">Not started</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {row.cancelledAt ? (
                            <>Cancelled {formatDate(row.cancelledAt)}</>
                          ) : row.cancelAtPeriodEnd ? (
                            <span className="text-amber-700">Ends at period end</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-[11px] tracking-wide text-slate-500 uppercase">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Member</th>
                    <th className="px-4 py-2.5 font-semibold">Source</th>
                    <th className="px-4 py-2.5 font-semibold">Started</th>
                    <th className="px-4 py-2.5 font-semibold">Ends</th>
                    <th className="px-4 py-2.5 font-semibold">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {trials.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        {loading ? 'Loading…' : 'No trial has been consumed.'}
                      </td>
                    </tr>
                  ) : (
                    trials.map((row) => (
                      <tr key={row.id}>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">
                            {row.memberName ?? 'Unknown member'}
                            <TestDataPill isTestData={row.isTestData} />
                          </p>
                          <p className="text-xs text-slate-500">{row.memberEmail ?? '—'}</p>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {row.source === 'internal_cardless' ? 'Cardless' : 'Provider mandate'}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{formatDate(row.startedAt)}</td>
                        <td className="px-4 py-3 text-slate-600">{formatDate(row.endsAt)}</td>
                        <td className="px-4 py-3">
                          <StatusPill value={row.active ? 'active' : 'expired'} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
            <Pager pagination={pagination} onPage={setPage} disabled={loading} />
          </div>

          <p className="text-xs text-slate-500">
            A consumed trial is kept permanently, separately from the subscription it came from.
            That record is what prevents a second free trial after a membership is cancelled, so it
            is never removed when a subscription ends.
          </p>
        </div>
      </AdminShell>
    </AdminGuard>
  );
}
