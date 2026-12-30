'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Download, Info, RefreshCw } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import {
  formatDateTime,
  formatPaise,
  ProviderUnverifiedNotice,
  StatCard,
} from '@/components/admin/BillingShared';
import { useToast } from '@/components/ui/ToastProvider';
import { downloadAdminExportApi, getPlatformAnalyticsApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { ExportKind, PlatformAnalyticsDto, TestDataScope } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const WINDOW_OPTIONS = [7, 30, 90, 365] as const;

const SCOPE_LABELS: Record<TestDataScope, string> = {
  all: 'Everything in the database',
  exclude: 'Genuine records only',
  only: 'Synthetic test data only',
};

const EXPORTS: { kind: ExportKind; label: string; description: string }[] = [
  { kind: 'members', label: 'Members', description: 'Profile, verification and account status.' },
  {
    kind: 'subscriptions',
    label: 'Subscriptions',
    description: 'Status, plan snapshot and period dates.',
  },
  {
    kind: 'payments',
    label: 'Payments',
    description: 'Amounts in paise, provider ids and verification.',
  },
  { kind: 'refunds', label: 'Refunds', description: 'Requests, outcomes and provider references.' },
  {
    kind: 'enrollments',
    label: 'Programme enrolments',
    description: 'Progress and completion per member.',
  },
  { kind: 'enquiries', label: 'Enquiries', description: 'Status, priority and resolution dates.' },
];

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold tracking-wide text-slate-700 uppercase">{title}</h2>
      {children}
    </section>
  );
}

function AnalyticsContent() {
  const { pushToast } = useToast();
  const [analytics, setAnalytics] = useState<PlatformAnalyticsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [windowDays, setWindowDays] = useState<number>(30);
  const [scope, setScope] = useState<TestDataScope>('all');
  const [busyExport, setBusyExport] = useState<ExportKind | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getPlatformAnalyticsApi({ windowDays, testData: scope });
      setAnalytics(res.analytics);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not load analytics.',
      });
    } finally {
      setLoading(false);
    }
  }, [windowDays, scope, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Triggers a download in the browser.
   *
   * The file is fetched with the session's cookies and handed to the browser
   * as an object URL; nothing about the export is assembled client-side, so a
   * filter the server did not apply cannot appear in the file.
   */
  const runExport = useCallback(
    async (kind: ExportKind) => {
      setBusyExport(kind);
      try {
        const result = await downloadAdminExportApi(kind, { testData: scope });
        const url = URL.createObjectURL(result.blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = result.filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        pushToast({
          tone: 'success',
          title: 'Export downloaded',
          description: `${result.filename}${
            result.rowCount === null ? '' : ` · ${String(result.rowCount)} rows`
          }`,
        });
      } catch (err) {
        pushToast({
          tone: 'error',
          title: err instanceof Error ? err.message : 'Export failed.',
        });
      } finally {
        setBusyExport(null);
      }
    },
    [scope, pushToast],
  );

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-slate-600">
            Every figure is a count or sum over records in this database.
            {analytics ? ` Generated ${formatDateTime(analytics.generatedAt)}.` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-medium text-slate-600">
            Window
            <select
              value={windowDays}
              onChange={(e) => setWindowDays(Number(e.target.value))}
              className="ml-2 rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
            >
              {WINDOW_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  Last {days} days
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">
            Records
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as TestDataScope)}
              className="ml-2 rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
            >
              {(Object.keys(SCOPE_LABELS) as TestDataScope[]).map((value) => (
                <option key={value} value={value}>
                  {SCOPE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Refresh
          </button>
        </div>
      </header>

      {analytics ? (
        <>
          <ProviderUnverifiedNotice verified={analytics.payments.providerVerified} />

          <Section title="Members">
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <StatCard label="Total" value={analytics.members.total} hint="Excludes deleted" />
              <StatCard label="Verified" value={analytics.members.verified} />
              <StatCard
                label="Pending verification"
                value={analytics.members.pendingVerification}
              />
              <StatCard label="Active" value={analytics.members.active} />
              <StatCard label="Suspended" value={analytics.members.suspended} />
              <StatCard
                label={`New (${String(analytics.windowDays)}d)`}
                value={analytics.members.newInWindow}
              />
              <StatCard label="On trial" value={analytics.members.onTrial} />
              <StatCard label="Paid" value={analytics.members.paid} />
              <StatCard label="Deleted" value={analytics.members.deleted} />
            </div>
          </Section>

          <Section title="Membership">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {Object.entries(analytics.membership.subscriptionsByStatus).map(([status, count]) => (
                <StatCard key={status} label={status.replace(/_/g, ' ')} value={count} />
              ))}
              <StatCard
                label="Renewals"
                value={analytics.membership.renewals}
                hint="Second or later settled payment on a subscription"
              />
              <StatCard
                label="Cancellations scheduled"
                value={analytics.membership.cancellationsScheduled}
              />
            </div>
            {analytics.membership.planDistribution.length > 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                <p className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                  Plan distribution
                </p>
                <ul className="space-y-1">
                  {analytics.membership.planDistribution.map((row) => (
                    <li key={row.planCode} className="flex justify-between text-slate-700">
                      <span>{row.planCode}</span>
                      <span className="font-medium">{row.count}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Section>

          <Section title="Payments">
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <StatCard label="Successful" value={analytics.payments.successful} />
              <StatCard label="Failed" value={analytics.payments.failed} />
              <StatCard label="Pending" value={analytics.payments.pending} />
              <StatCard label="Gross" value={formatPaise(analytics.payments.grossPaise)} />
              <StatCard
                label="Refunded"
                value={formatPaise(analytics.payments.refundedPaise)}
                hint="Provider-confirmed refunds only"
              />
              <StatCard label="Net" value={formatPaise(analytics.payments.netPaise)} />
            </div>
          </Section>

          <Section title="Programmes">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Published" value={analytics.programmes.published} />
              <StatCard label="Draft" value={analytics.programmes.draft} />
              <StatCard label="Active enrolments" value={analytics.programmes.activeEnrollments} />
              <StatCard
                label="Completed enrolments"
                value={analytics.programmes.completedEnrollments}
              />
            </div>
            {analytics.programmes.popularity.length > 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
                <p className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                  Most enrolled
                </p>
                <ul className="space-y-1">
                  {analytics.programmes.popularity.map((row) => (
                    <li key={row.programSlug} className="flex justify-between text-slate-700">
                      <span>{row.programTitle}</span>
                      <span className="font-medium">{row.enrollments}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Section>

          <Section title="Workouts">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Total logs" value={analytics.workouts.totalLogs} />
              <StatCard
                label={`Logs (${String(analytics.windowDays)}d)`}
                value={analytics.workouts.logsInWindow}
              />
              <StatCard
                label="Members active"
                value={analytics.workouts.activeMembersInWindow}
                hint="Distinct members with a log in the window"
              />
              <StatCard
                label="Volume (kg)"
                value={Math.round(analytics.workouts.totalVolumeKgInWindow)}
              />
            </div>
            {analytics.workouts.weeklyActivity.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="min-w-full text-sm">
                  <thead className="bg-slate-50 text-xs tracking-wide text-slate-500 uppercase">
                    <tr>
                      <th className="px-4 py-2 text-left">Week beginning</th>
                      <th className="px-4 py-2 text-right">Logs</th>
                      <th className="px-4 py-2 text-right">Volume (kg)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analytics.workouts.weeklyActivity.map((row) => (
                      <tr key={row.weekStart}>
                        <td className="px-4 py-2 text-slate-700">{row.weekStart}</td>
                        <td className="px-4 py-2 text-right text-slate-700">{row.logs}</td>
                        <td className="px-4 py-2 text-right text-slate-700">
                          {Math.round(row.volumeKg)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-slate-500">No workout logs in this window.</p>
            )}
          </Section>

          <Section title="Enquiries">
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <StatCard label="Total" value={analytics.enquiries.total} />
              <StatCard label="Pending" value={analytics.enquiries.pending} />
              <StatCard label="Resolved" value={analytics.enquiries.resolved} />
              <StatCard label="Spam" value={analytics.enquiries.spam} />
              <StatCard
                label="Overdue follow-ups"
                value={analytics.enquiries.overdue}
                hint="Scheduled time has passed and still unresolved"
              />
            </div>
          </Section>

          <Section title="Exports">
            <p className="text-sm text-slate-600">
              Each export is filtered and capped on the server and recorded in the audit log.
              Authentication data is never included.
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {EXPORTS.map((item) => (
                <div
                  key={item.kind}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{item.label}</p>
                    <p className="mt-1 text-xs text-slate-500">{item.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void runExport(item.kind)}
                    disabled={busyExport !== null}
                    className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                    {busyExport === item.kind ? 'Preparing…' : 'Download CSV'}
                  </button>
                </div>
              ))}
            </div>
          </Section>

          <Section title="Not tracked">
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="flex items-start gap-2 text-xs text-slate-600">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                These are listed rather than shown as zero. A zero would mean &ldquo;none
                happened&rdquo;; these have never been recorded at all.
              </p>
              <ul className="space-y-2">
                {analytics.unavailableMetrics.map((item) => (
                  <li key={item.metric} className="text-xs text-slate-700">
                    <span className="font-mono font-semibold">{item.metric}</span>
                    <span className="block text-slate-500">{item.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Section>
        </>
      ) : (
        <p className="text-sm text-slate-500">{loading ? 'Loading analytics…' : 'No data.'}</p>
      )}
    </div>
  );
}

export default function AdminAnalyticsPage() {
  const { user } = useAuth();
  return (
    <AdminGuard>
      <AdminShell title="Analytics" subtitle="Platform reporting and secure exports">
        {user?.role === 'super_admin' ? (
          <AnalyticsContent />
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Platform analytics and exports are restricted to Super Admins.
          </div>
        )}
      </AdminShell>
    </AdminGuard>
  );
}
