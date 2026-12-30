'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus, Search } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { useToast } from '@/components/ui/ToastProvider';
import { changeAdminProgramStatusApi, listAdminProgramsApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { AdminProgramListItemDto, ContentStatus, PaginationMeta } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const STATUS_TONES: Record<string, string> = {
  published: 'bg-emerald-100 text-emerald-800',
  draft: 'bg-amber-100 text-amber-800',
  archived: 'bg-slate-200 text-slate-700',
};

export default function AdminProgramsPage() {
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const canManage = actor?.role === 'super_admin';

  const [programs, setPrograms] = useState<AdminProgramListItemDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    totalItems: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<ContentStatus | 'all'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    program: AdminProgramListItemDto;
    next: ContentStatus;
  } | null>(null);
  const [busy, setBusy] = useState(false);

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
        const res = await listAdminProgramsApi(
          { page, limit: 20, status, search: search || undefined },
          signal,
        );
        setPrograms(res.programs);
        setPagination(res.pagination);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Could not load programmes.');
      } finally {
        setLoading(false);
      }
    },
    [page, status, search],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const applyStatus = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      await changeAdminProgramStatusApi(pending.program.id, pending.next);
      pushToast({ tone: 'success', title: `Programme ${pending.next}` });
      setPending(null);
      await load();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Status change failed',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminGuard>
      <AdminShell title="Programmes" subtitle="Training programme catalogue">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <label className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <span className="sr-only">Search programmes</span>
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by title, slug or category"
              className="w-full rounded-lg border border-slate-200 py-2 pr-3 pl-9 text-sm"
            />
          </label>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as ContentStatus | 'all');
              setPage(1);
            }}
            aria-label="Filter by status"
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
          >
            <option value="all">All statuses</option>
            <option value="draft">Draft</option>
            <option value="published">Published</option>
            <option value="archived">Archived</option>
          </select>
          {canManage ? (
            <Link
              href="/admin/programs/new"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700"
            >
              <Plus className="h-4 w-4" />
              New programme
            </Link>
          ) : null}
        </div>

        {error ? (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {error}
          </div>
        ) : null}

        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-[11px] tracking-wide text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-3">Programme</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Access</th>
                <th className="px-4 py-3">Sessions</th>
                <th className="px-4 py-3">Enrolments</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    Loading programmes…
                  </td>
                </tr>
              ) : programs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    No programmes match these filters.
                  </td>
                </tr>
              ) : (
                programs.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900">{p.title}</p>
                      <p className="text-xs text-slate-500">
                        /{p.slug} · {p.category} · {p.level} · {p.environment}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          STATUS_TONES[p.status] ?? 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{p.accessTier}</td>
                    <td className="px-4 py-3 text-slate-700">{p.sessionCount}</td>
                    <td className="px-4 py-3 text-slate-700">{p.enrollmentCount}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Link
                          href={`/admin/programs/${p.id}`}
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          {canManage ? 'Edit' : 'View'}
                        </Link>
                        {canManage && p.status !== 'published' ? (
                          <button
                            type="button"
                            onClick={() => setPending({ program: p, next: 'published' })}
                            className="rounded-lg border border-emerald-200 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                          >
                            Publish
                          </button>
                        ) : null}
                        {canManage && p.status === 'published' ? (
                          <button
                            type="button"
                            onClick={() => setPending({ program: p, next: 'draft' })}
                            className="rounded-lg border border-amber-200 px-2.5 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50"
                          >
                            Unpublish
                          </button>
                        ) : null}
                        {canManage && p.status !== 'archived' ? (
                          <button
                            type="button"
                            onClick={() => setPending({ program: p, next: 'archived' })}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                          >
                            Archive
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
          <p>
            Page {pagination.page} of {pagination.totalPages} · {pagination.totalItems} programmes
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pagination.page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>

        <ConfirmDialog
          open={pending !== null}
          title={
            pending?.next === 'published'
              ? 'Publish this programme?'
              : pending?.next === 'archived'
                ? 'Archive this programme?'
                : 'Unpublish this programme?'
          }
          description={
            pending?.next === 'published'
              ? 'It becomes visible in the public catalogue immediately.'
              : pending?.next === 'archived'
                ? 'Archiving is refused while members still hold active enrolments.'
                : 'It is withdrawn from the public catalogue. Existing enrolments are unaffected.'
          }
          confirmLabel={
            pending?.next === 'published'
              ? 'Publish'
              : pending?.next === 'archived'
                ? 'Archive'
                : 'Unpublish'
          }
          danger={pending?.next === 'archived'}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => void applyStatus()}
        />
      </AdminShell>
    </AdminGuard>
  );
}
