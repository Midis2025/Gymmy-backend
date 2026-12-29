'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  RefreshCw,
  Shield,
  Users,
  UserX,
} from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { getAdminOverviewApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { AdminOverviewDto } from '@/lib/api/types';

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export default function AdminOverviewPage() {
  const [data, setData] = useState<AdminOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const result = await getAdminOverviewApi(signal);
      setData(result);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to load administrative overview.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadOverview(controller.signal);
    return () => controller.abort();
  }, [loadOverview]);

  const totalAdmins = data ? data.metrics.roles.admin + data.metrics.roles.super_admin : 0;

  return (
    <AdminGuard>
      <AdminShell
        title="Platform Overview"
        subtitle="Live identity, session, and administrative audit metrics from gymmy_dev"
      >
        {error ? (
          <div
            role="alert"
            className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 shadow-xs hover:bg-rose-100"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        ) : null}

        {loading ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-white p-5"
              />
            ))}
          </div>
        ) : data ? (
          <>
            <section
              aria-label="Account and session summary"
              className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5"
            >
              <MetricCard
                label="Total Users"
                value={data.metrics.totalUsers}
                icon={Users}
                tone="slate"
              />
              <MetricCard
                label="Total Administrators"
                value={totalAdmins}
                icon={Shield}
                tone="emerald"
              />
              <MetricCard
                label="Active Accounts"
                value={data.metrics.activeUsers}
                icon={CheckCircle2}
                tone="emerald"
              />
              <MetricCard
                label="Suspended"
                value={data.metrics.suspendedUsers}
                icon={UserX}
                tone="rose"
              />
              <MetricCard
                label="Pending Verification"
                value={data.metrics.pendingVerificationUsers}
                icon={Clock}
                tone="amber"
              />
            </section>

            <section className="mt-6 grid gap-6 lg:grid-cols-3">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-slate-900">Role Breakdown</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Server-authoritative roles ({data.metrics.activeSessionsCount} active sessions)
                </p>
                <dl className="mt-4 space-y-3 text-sm">
                  <RoleProgressRow
                    label="Members"
                    count={data.metrics.roles.member}
                    total={data.metrics.totalUsers}
                    barClass="bg-slate-600"
                  />
                  <RoleProgressRow
                    label="Administrators"
                    count={data.metrics.roles.admin}
                    total={data.metrics.totalUsers}
                    barClass="bg-sky-600"
                  />
                  <RoleProgressRow
                    label="Super Admins"
                    count={data.metrics.roles.super_admin}
                    total={data.metrics.totalUsers}
                    barClass="bg-emerald-600"
                  />
                </dl>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-2">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Recent Registrations</h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Latest accounts persisted in MongoDB
                    </p>
                  </div>
                  <Link
                    href="/admin/users"
                    className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
                  >
                    Manage users →
                  </Link>
                </div>

                {!data.recentRegistrations || data.recentRegistrations.length === 0 ? (
                  <div className="mt-6 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 py-8 text-center">
                    <Users className="h-6 w-6 text-slate-400" />
                    <p className="mt-2 text-sm font-medium text-slate-700">No registrations yet</p>
                  </div>
                ) : (
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 uppercase">
                          <th className="py-2 pr-4">User</th>
                          <th className="py-2 pr-4">Role</th>
                          <th className="py-2 pr-4">Status</th>
                          <th className="py-2">Registered</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.recentRegistrations.map((reg) => (
                          <tr key={reg.id}>
                            <td className="py-2.5 pr-4">
                              <Link
                                href={`/admin/users/${reg.id}`}
                                className="font-medium text-slate-900 hover:text-emerald-700"
                              >
                                {reg.name}
                              </Link>
                              <div className="text-xs text-slate-500">{reg.email}</div>
                            </td>
                            <td className="py-2.5 pr-4 font-mono text-xs text-slate-700">
                              {reg.role}
                            </td>
                            <td className="py-2.5 pr-4 text-xs text-slate-600">
                              {reg.accountStatus}
                            </td>
                            <td className="py-2.5 text-xs text-slate-500">
                              {formatTimestamp(reg.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>

            <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Recent Audit Activity</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Append-only security & administrative events
                  </p>
                </div>
                <Link
                  href="/admin/audit-logs"
                  className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
                >
                  View all logs →
                </Link>
              </div>

              {data.recentActivity.length === 0 ? (
                <div className="mt-6 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 py-10 text-center">
                  <Activity className="h-6 w-6 text-slate-400" />
                  <p className="mt-2 text-sm font-medium text-slate-700">No audit events yet</p>
                  <p className="text-xs text-slate-500">
                    Events appear automatically when users authenticate or admins act.
                  </p>
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 uppercase">
                        <th className="py-2 pr-4">Action</th>
                        <th className="py-2 pr-4">Target</th>
                        <th className="py-2">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.recentActivity.map((event) => (
                        <tr key={event.id}>
                          <td className="py-2.5 pr-4 font-mono text-xs font-medium text-slate-900">
                            {event.action}
                          </td>
                          <td className="py-2.5 pr-4 text-xs text-slate-600">
                            {event.targetType}
                            {event.targetId ? ` (${event.targetId.slice(-6)})` : ''}
                          </td>
                          <td className="py-2.5 text-xs text-slate-500">
                            {formatTimestamp(event.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-slate-900">
                Future Domain Modules (Phase 2+)
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                These domains are intentionally omitted until Phase 2 backend endpoints are built;
                no synthetic statistics are displayed.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {Object.entries(data.unsupportedModules).map(([name, info]) => (
                  <span
                    key={name}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 capitalize"
                  >
                    {name}
                    <span className="text-[11px] text-slate-400">({info.scheduledPhase})</span>
                  </span>
                ))}
              </div>
            </section>
          </>
        ) : null}
      </AdminShell>
    </AdminGuard>
  );
}

function MetricCard({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'slate' | 'emerald' | 'rose' | 'amber';
}) {
  const badgeClasses = {
    slate: 'bg-slate-100 text-slate-700',
    emerald: 'bg-emerald-50 text-emerald-700',
    rose: 'bg-rose-50 text-rose-700',
    amber: 'bg-amber-50 text-amber-700',
  }[tone];

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500">{label}</span>
        <span className={`rounded-lg p-2 ${badgeClasses}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-3 text-2xl font-bold tracking-tight text-slate-900">{value}</p>
    </div>
  );
}

function RoleProgressRow({
  label,
  count,
  total,
  barClass,
}: {
  label: string;
  count: number;
  total: number;
  barClass: string;
}) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <div className="rounded-xl bg-slate-50 px-3.5 py-2.5">
      <div className="flex items-center justify-between">
        <dt className="font-medium text-slate-700">{label}</dt>
        <dd className="font-semibold text-slate-900">{count}</dd>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
        <div className={`h-full rounded-full ${barClass}`} style={{ width: `${String(pct)}%` }} />
      </div>
    </div>
  );
}
