'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { formatDateTime, Pager, StatCard, TestDataPill } from '@/components/admin/BillingShared';
import { useToast } from '@/components/ui/ToastProvider';
import {
  deleteTestDataApi,
  getTestDataSummaryApi,
  listTestUsersApi,
  previewTestDataDeletionApi,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type {
  PaginationMeta,
  TestDataDeletionPreviewDto,
  TestDataSummaryDto,
  TestUserDto,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const CONFIRM_PHRASE = 'DELETE TEST DATA';

interface PendingDeletion {
  scope: 'selected' | 'all';
  preview: TestDataDeletionPreviewDto;
}

function TestDataContent() {
  const { pushToast } = useToast();
  const [summary, setSummary] = useState<TestDataSummaryDto | null>(null);
  const [users, setUsers] = useState<TestUserDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PendingDeletion | null>(null);
  const [typedConfirm, setTypedConfirm] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [summaryRes, usersRes] = await Promise.all([
        getTestDataSummaryApi(),
        listTestUsersApi({ page, limit: 20, ...(search ? { search } : {}) }),
      ]);
      setSummary(summaryRes.summary);
      setUsers(usersRes.users);
      setPagination(usersRes.pagination);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not load test data.',
      });
    } finally {
      setLoading(false);
    }
  }, [page, search, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /**
   * Asks the server exactly what a deletion would remove.
   *
   * The counts shown in the dialog come from this call, not from anything the
   * page worked out: what the operator confirms is what the server has already
   * resolved.
   */
  const openConfirm = useCallback(
    async (scope: 'selected' | 'all') => {
      setBusy(true);
      try {
        const input = scope === 'all' ? { all: true as const } : { userIds: [...selected] };
        const res = await previewTestDataDeletionApi(input);
        setPending({ scope, preview: res.preview });
        setTypedConfirm('');
      } catch (err) {
        pushToast({
          tone: 'error',
          title: err instanceof ApiClientError ? err.message : 'Could not prepare the deletion.',
        });
      } finally {
        setBusy(false);
      }
    },
    [selected, pushToast],
  );

  const confirmDeletion = useCallback(async () => {
    if (!pending || typedConfirm !== CONFIRM_PHRASE) return;
    setBusy(true);
    try {
      const input =
        pending.scope === 'all' ? { all: true as const } : { userIds: pending.preview.userIds };
      const res = await deleteTestDataApi(input);
      pushToast({
        tone: 'success',
        title: `${String(res.result.deletedUserCount)} synthetic member(s) removed`,
        description: `${String(res.result.deletedRecordCount)} associated record(s) deleted.`,
      });
      setPending(null);
      setSelected(new Set());
      setPage(1);
      await load();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Deletion failed.',
      });
    } finally {
      setBusy(false);
    }
  }, [pending, typedConfirm, pushToast, load]);

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-fuchsia-200 bg-fuchsia-50 p-4 text-sm text-fuchsia-900">
        <strong className="font-semibold">Everything on this page is synthetic.</strong> These
        accounts were written by the development seed (
        <code className="rounded bg-white/70 px-1">npm run db:seed-test-data</code>) and are marked{' '}
        <code className="rounded bg-white/70 px-1">isTestData: true</code> on the server. Genuine
        members never appear here and cannot be deleted through these controls.
      </div>

      {summary ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Synthetic members" value={summary.totalTestUsers} />
          <StatCard
            label="Synthetic records"
            value={summary.totalTestRecords}
            hint="Members plus everything they own"
          />
          <StatCard
            label="Batches"
            value={summary.batches.length}
            hint={summary.batches.map((b) => b.batchId ?? 'unbatched').join(', ') || '—'}
          />
          <StatCard
            label="First created"
            value={
              summary.batches[0]?.earliestCreatedAt
                ? formatDateTime(summary.batches[0].earliestCreatedAt)
                : '—'
            }
          />
        </div>
      ) : null}

      {summary && summary.totalTestRecords > 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
            Records by collection
          </p>
          <ul className="grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(summary.recordsByCollection).map(([collection, count]) => (
              <li key={collection} className="flex justify-between text-slate-700">
                <span>{collection}</span>
                <span className="font-medium">{count}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(searchInput.trim());
          }}
          className="flex gap-2"
        >
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search synthetic members"
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
          />
          <button
            type="submit"
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            Search
          </button>
        </form>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-50"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Refresh
        </button>
        <div className="grow" />
        <button
          type="button"
          onClick={() => void openConfirm('selected')}
          disabled={busy || selected.size === 0}
          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-700 disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete selected ({selected.size})
        </button>
        <button
          type="button"
          onClick={() => void openConfirm('all')}
          disabled={busy || !summary || summary.totalTestUsers === 0}
          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete all synthetic data
        </button>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-xs tracking-wide text-slate-500 uppercase">
            <tr>
              <th className="px-4 py-2 text-left">
                <span className="sr-only">Select</span>
              </th>
              <th className="px-4 py-2 text-left">Member</th>
              <th className="px-4 py-2 text-left">Status</th>
              <th className="px-4 py-2 text-left">Batch</th>
              <th className="px-4 py-2 text-left">Created</th>
              <th className="px-4 py-2 text-right">Owned records</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {users.map((user) => {
              const owned = Object.values(user.relatedRecords).reduce((a, b) => a + b, 0);
              return (
                <tr key={user.id} className={selected.has(user.id) ? 'bg-rose-50/40' : undefined}>
                  <td className="px-4 py-2">
                    <input
                      type="checkbox"
                      checked={selected.has(user.id)}
                      onChange={() => toggle(user.id)}
                      aria-label={`Select ${user.name}`}
                    />
                  </td>
                  <td className="px-4 py-2">
                    <div className="font-medium text-slate-900">
                      {user.name}
                      <TestDataPill isTestData />
                    </div>
                    <div className="text-xs text-slate-500">{user.email}</div>
                  </td>
                  <td className="px-4 py-2 text-slate-700">
                    {user.accountStatus}
                    {user.emailVerified ? '' : ' · unverified'}
                  </td>
                  <td className="px-4 py-2 text-xs text-slate-500">
                    {user.testDataBatchId ?? '—'}
                  </td>
                  <td className="px-4 py-2 text-xs text-slate-500">
                    {formatDateTime(user.createdAt)}
                  </td>
                  <td className="px-4 py-2 text-right text-slate-700">{owned}</td>
                </tr>
              );
            })}
            {users.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-sm text-slate-500">
                  {loading ? 'Loading…' : 'No synthetic members. Run npm run db:seed-test-data.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {pagination ? <Pager pagination={pagination} onPage={setPage} disabled={loading} /> : null}
      </div>

      {pending ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-lg space-y-4 rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" aria-hidden />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Delete {pending.scope === 'all' ? 'all synthetic data' : 'the selected members'}?
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  This removes {pending.preview.userCount} synthetic member
                  {pending.preview.userCount === 1 ? '' : 's'} and {pending.preview.totalRecords}{' '}
                  associated record
                  {pending.preview.totalRecords === 1 ? '' : 's'}. It cannot be undone.
                </p>
              </div>
            </div>

            <ul className="space-y-1 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
              {Object.entries(pending.preview.recordsByCollection).map(([collection, count]) => (
                <li key={collection} className="flex justify-between">
                  <span>{collection}</span>
                  <span className="font-medium">{count}</span>
                </li>
              ))}
            </ul>

            {pending.preview.refusals.length > 0 ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                {pending.preview.refusals.map((refusal) => (
                  <p key={refusal.reason}>
                    <strong className="font-semibold">{refusal.count} not eligible.</strong>{' '}
                    {refusal.reason}
                  </p>
                ))}
              </div>
            ) : null}

            {!pending.preview.transactional ? (
              <p className="text-xs text-slate-500">
                This database does not support transactions, so records are removed before their
                members. An interruption leaves members whose records are gone; running the deletion
                again finishes the job.
              </p>
            ) : null}

            <label className="block text-xs font-medium text-slate-600">
              Type <code className="rounded bg-slate-100 px-1">{CONFIRM_PHRASE}</code> to confirm
              <input
                value={typedConfirm}
                onChange={(e) => setTypedConfirm(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
                autoComplete="off"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPending(null)}
                disabled={busy}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmDeletion()}
                disabled={busy || typedConfirm !== CONFIRM_PHRASE}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                {busy ? 'Deleting…' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function AdminTestDataPage() {
  const { user } = useAuth();
  return (
    <AdminGuard>
      <AdminShell title="Test Data" subtitle="Synthetic development records">
        {user?.role === 'super_admin' ? (
          <TestDataContent />
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Test-data management is restricted to Super Admins.
          </div>
        )}
      </AdminShell>
    </AdminGuard>
  );
}
