'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Activity, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { listAdminAuditLogsApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { AdminAuditLogDto, PaginationMeta } from '@/lib/api/types';

export default function AdminAuditLogsPage() {
  const [logs, setLogs] = useState<AdminAuditLogDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    totalItems: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState('');
  const [targetTypeFilter, setTargetTypeFilter] = useState('');
  const [actorFilter, setActorFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listAdminAuditLogsApi(
          {
            page,
            limit: 20,
            action: actionFilter,
            targetType: targetTypeFilter,
            actorUserId: actorFilter,
          },
          signal,
        );
        setLogs(res.auditLogs);
        setPagination(res.pagination);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Failed to load audit logs.');
      } finally {
        setLoading(false);
      }
    },
    [page, actionFilter, targetTypeFilter, actorFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadLogs(controller.signal);
    return () => controller.abort();
  }, [loadLogs]);

  return (
    <AdminGuard>
      <AdminShell
        title="Audit Logs"
        subtitle="Immutable chronological ledger of authentication and administrative events"
      >
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <input
            type="text"
            aria-label="Filter by exact action name"
            value={actionFilter}
            onChange={(e) => {
              setPage(1);
              setActionFilter(e.target.value);
            }}
            placeholder="Action (e.g. ADMIN_USER_CREATED)"
            className="min-w-[200px] flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
          />
          <select
            aria-label="Filter by target type"
            value={targetTypeFilter}
            onChange={(e) => {
              setPage(1);
              setTargetTypeFilter(e.target.value);
            }}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-emerald-600 focus:outline-none"
          >
            <option value="">All target types</option>
            <option value="User">User</option>
            <option value="Session">Session</option>
            <option value="AdminInvitation">AdminInvitation</option>
          </select>
          <input
            type="text"
            aria-label="Filter by actor user ObjectId"
            value={actorFilter}
            onChange={(e) => {
              setPage(1);
              setActorFilter(e.target.value);
            }}
            placeholder="Actor User ID (ObjectId)"
            className="min-w-[200px] rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs focus:border-emerald-600 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
        </div>

        {error ? (
          <div
            role="alert"
            className="mb-5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            {error}
          </div>
        ) : null}

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Metadata</th>
                  <th className="px-4 py-3">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={5} className="px-4 py-4">
                        <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
                      </td>
                    </tr>
                  ))
                ) : logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-sm text-slate-500">
                      <Activity className="mx-auto mb-2 h-6 w-6 text-slate-400" />
                      No audit records match the active filters.
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr key={log.id} className="align-top hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                        {log.action}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {log.actorUserId ?? 'SYSTEM'}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <span className="font-medium">{log.targetType}</span>
                        {log.targetId ? (
                          <span className="block font-mono text-[11px] text-slate-500">
                            {log.targetId}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                        {JSON.stringify(log.metadata)}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap text-slate-500">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.totalItems} events)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </AdminShell>
    </AdminGuard>
  );
}
