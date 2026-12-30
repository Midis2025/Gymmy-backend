'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Info, RefreshCw, Search } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { useToast } from '@/components/ui/ToastProvider';
import {
  addAdminEnquiryNoteApi,
  getAdminEnquiryAnalyticsApi,
  listAdminEnquiriesApi,
  updateAdminEnquiryApi,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type {
  EnquiryAdminDto,
  EnquiryAnalyticsDto,
  EnquiryPriority,
  EnquiryStatus,
  EnquiryType,
  PaginationMeta,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const STATUS_TONES: Record<EnquiryStatus, string> = {
  new: 'bg-sky-100 text-sky-800',
  open: 'bg-emerald-100 text-emerald-800',
  awaiting_member: 'bg-amber-100 text-amber-800',
  resolved: 'bg-slate-200 text-slate-700',
  closed: 'bg-slate-200 text-slate-600',
  spam: 'bg-rose-100 text-rose-800',
};

const STATUS_OPTIONS: EnquiryStatus[] = [
  'new',
  'open',
  'awaiting_member',
  'resolved',
  'closed',
  'spam',
];
const PRIORITY_OPTIONS: EnquiryPriority[] = ['low', 'normal', 'high', 'urgent'];

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AdminEnquiriesPage() {
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [analytics, setAnalytics] = useState<EnquiryAnalyticsDto | null>(null);
  const [enquiries, setEnquiries] = useState<EnquiryAdminDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    totalItems: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<EnquiryStatus | 'all' | 'unresolved'>('unresolved');
  const [type, setType] = useState<EnquiryType | 'all'>('all');
  const [priority, setPriority] = useState<EnquiryPriority | 'all'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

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
        const res = await getAdminEnquiryAnalyticsApi(signal);
        setAnalytics(res.analytics);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        pushToast({ tone: 'error', title: 'Could not load enquiry analytics' });
      }
    },
    [pushToast],
  );

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listAdminEnquiriesApi(
          { page, limit: 20, status, type, priority, search: search || undefined },
          signal,
        );
        setEnquiries(res.enquiries);
        setPagination(res.pagination);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Could not load enquiries.');
      } finally {
        setLoading(false);
      }
    },
    [page, status, type, priority, search],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAnalytics(controller.signal);
    return () => controller.abort();
  }, [loadAnalytics]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const applyChange = async (
    enquiry: EnquiryAdminDto,
    change: { status?: EnquiryStatus; priority?: EnquiryPriority },
  ) => {
    setBusyId(enquiry.id);
    try {
      const res = await updateAdminEnquiryApi(enquiry.id, change);
      setEnquiries((prev) => prev.map((e) => (e.id === enquiry.id ? res.enquiry : e)));
      await loadAnalytics();
      pushToast({ tone: 'success', title: 'Enquiry updated' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Update failed',
      });
    } finally {
      setBusyId(null);
    }
  };

  const addNote = async (enquiry: EnquiryAdminDto) => {
    if (noteDraft.trim().length === 0) return;
    setBusyId(enquiry.id);
    try {
      const res = await addAdminEnquiryNoteApi(enquiry.id, { body: noteDraft.trim() });
      setEnquiries((prev) => prev.map((e) => (e.id === enquiry.id ? res.enquiry : e)));
      setNoteDraft('');
      pushToast({ tone: 'success', title: 'Internal note added' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not add the note',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AdminGuard>
      <AdminShell title="Enquiries" subtitle="Contact and support submissions">
        <section aria-label="Enquiry analytics" className="mb-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Queue</h2>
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
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {(
                [
                  ['Open', analytics.open, `${analytics.total} received in total`],
                  ['New', analytics.byStatus.new, 'Not yet triaged'],
                  ['Awaiting member', analytics.byStatus.awaiting_member, 'Replied, waiting'],
                  ['Flagged as spam', analytics.byStatus.spam, 'Kept, not deleted'],
                ] as const
              ).map(([label, value, hint]) => (
                <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                    {label}
                  </p>
                  <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{hint}</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
          )}
        </section>

        <div className="mb-4 flex flex-wrap items-center gap-2">
          <label className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <span className="sr-only">Search enquiries</span>
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by subject, name or email"
              className="w-full rounded-lg border border-slate-200 py-2 pr-3 pl-9 text-sm"
            />
          </label>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as EnquiryStatus | 'all' | 'unresolved');
              setPage(1);
            }}
            aria-label="Filter by status"
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
          >
            <option value="unresolved">Unresolved</option>
            <option value="all">All statuses</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
          <select
            value={type}
            onChange={(e) => {
              setType(e.target.value as EnquiryType | 'all');
              setPage(1);
            }}
            aria-label="Filter by type"
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
          >
            <option value="all">All types</option>
            <option value="general">General</option>
            <option value="program">Programme</option>
            <option value="membership">Membership</option>
            <option value="support">Support</option>
          </select>
          <select
            value={priority}
            onChange={(e) => {
              setPriority(e.target.value as EnquiryPriority | 'all');
              setPage(1);
            }}
            aria-label="Filter by priority"
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-700"
          >
            <option value="all">Any priority</option>
            {PRIORITY_OPTIONS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>

        {error ? (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {error}
          </div>
        ) : null}

        {loading ? (
          <div className="h-32 animate-pulse rounded-xl bg-slate-100" />
        ) : enquiries.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">
            No enquiries match these filters.
          </div>
        ) : (
          <ul className="space-y-2">
            {enquiries.map((e) => (
              <li key={e.id} className="rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">{e.subject}</p>
                    <p className="text-xs text-slate-500">
                      {e.type} · {e.name} &lt;{e.email}&gt;
                      {e.phone ? ` · ${e.phone}` : ''} · {formatDateTime(e.createdAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONES[e.status]}`}
                    >
                      {e.status.replace(/_/g, ' ')}
                    </span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      {e.priority}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setExpanded(expanded === e.id ? null : e.id);
                        setNoteDraft('');
                      }}
                      className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      {expanded === e.id ? 'Close' : 'Open'}
                    </button>
                  </div>
                </div>

                {expanded === e.id ? (
                  <div className="space-y-3 border-t border-slate-100 px-4 py-3">
                    <p className="text-sm whitespace-pre-wrap text-slate-800">{e.message}</p>
                    {e.referenceSlug ? (
                      <p className="text-xs text-slate-500">Reference: /{e.referenceSlug}</p>
                    ) : null}
                    {e.spamSignals.length > 0 ? (
                      <p className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                          Automated spam signals: {e.spamSignals.join(', ')}. The submission is kept
                          on record and can be reclassified.
                        </span>
                      </p>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={e.status}
                        disabled={busyId === e.id}
                        onChange={(ev) =>
                          void applyChange(e, { status: ev.target.value as EnquiryStatus })
                        }
                        aria-label="Change status"
                        className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
                      >
                        {STATUS_OPTIONS.filter(
                          (s) => s !== 'spam' || isSuperAdmin || e.status === 'spam',
                        ).map((s) => (
                          <option key={s} value={s}>
                            {s.replace(/_/g, ' ')}
                          </option>
                        ))}
                      </select>
                      <select
                        value={e.priority}
                        disabled={busyId === e.id}
                        onChange={(ev) =>
                          void applyChange(e, { priority: ev.target.value as EnquiryPriority })
                        }
                        aria-label="Change priority"
                        className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
                      >
                        {PRIORITY_OPTIONS.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                        Internal notes
                      </p>
                      <ul className="mt-1 space-y-1">
                        {e.internalNotes.length === 0 ? (
                          <li className="text-xs text-slate-500">No internal notes yet.</li>
                        ) : (
                          e.internalNotes.map((n, i) => (
                            <li key={i} className="rounded-lg bg-slate-50 px-3 py-2">
                              <p className="text-sm whitespace-pre-wrap text-slate-800">{n.body}</p>
                              <p className="text-xs text-slate-500">
                                {n.authorName} · {formatDateTime(n.createdAt)}
                              </p>
                            </li>
                          ))
                        )}
                      </ul>
                      <div className="mt-2 flex flex-wrap items-start gap-2">
                        <textarea
                          value={noteDraft}
                          rows={2}
                          maxLength={4000}
                          onChange={(ev) => setNoteDraft(ev.target.value)}
                          placeholder="Internal note. Never sent to the enquirer."
                          className="min-w-[220px] flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => void addNote(e)}
                          disabled={busyId === e.id || noteDraft.trim().length === 0}
                          className="rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Add note
                        </button>
                      </div>
                    </div>

                    <p className="text-xs text-slate-500">
                      GYMMY does not send email from this screen. Replies are sent from the team
                      mailbox; this record tracks status, priority and internal notes only.
                    </p>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
          <p>
            Page {pagination.page} of {pagination.totalPages} · {pagination.totalItems} enquiries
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
      </AdminShell>
    </AdminGuard>
  );
}
