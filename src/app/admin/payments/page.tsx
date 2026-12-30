'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, Search } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import {
  formatDateTime,
  formatPaise,
  Pager,
  StatusPill,
  TestDataPill,
} from '@/components/admin/BillingShared';
import { useToast } from '@/components/ui/ToastProvider';
import { createAdminRefundApi, listAdminPaymentsApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { AdminPaymentRowDto, PaginationMeta, RefundReason } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const STATUS_OPTIONS = [
  'all',
  'created',
  'authorized',
  'captured',
  'failed',
  'refunded',
  'partially_refunded',
] as const;

const REASON_OPTIONS: RefundReason[] = [
  'member_request',
  'duplicate_payment',
  'service_not_delivered',
  'billing_error',
  'goodwill',
  'other',
];

export default function AdminPaymentsPage() {
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [rows, setRows] = useState<AdminPaymentRowDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    totalItems: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>('all');
  const [reconciliation, setReconciliation] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refundFor, setRefundFor] = useState<AdminPaymentRowDto | null>(null);
  const [refundRupees, setRefundRupees] = useState('');
  const [refundReason, setRefundReason] = useState<RefundReason>('member_request');
  const [refundNote, setRefundNote] = useState('');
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
        const res = await listAdminPaymentsApi(
          { page, limit: 20, status, reconciliation, search: search || undefined },
          signal,
        );
        setRows(res.items);
        setPagination(res.pagination);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Could not load payments.');
      } finally {
        setLoading(false);
      }
    },
    [page, status, reconciliation, search],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openRefund = (payment: AdminPaymentRowDto) => {
    setRefundFor(payment);
    setRefundRupees((payment.refundableAmountPaise / 100).toFixed(2));
    setRefundReason('member_request');
    setRefundNote('');
  };

  const submitRefund = async () => {
    if (!refundFor) return;
    const trimmed = refundRupees.trim();
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(trimmed)) {
      pushToast({ tone: 'error', title: 'Enter a refund amount in rupees' });
      return;
    }
    const amountPaise = Math.round(Number(trimmed) * 100);
    if (amountPaise < 1 || amountPaise > refundFor.refundableAmountPaise) {
      pushToast({
        tone: 'error',
        title: `The most that can be refunded is ${formatPaise(refundFor.refundableAmountPaise)}`,
      });
      return;
    }
    if (
      !window.confirm(
        `Refund ${formatPaise(amountPaise)} to ${refundFor.memberName ?? 'this member'}?\n\nThis is sent to the payment provider. It cannot be undone once the provider confirms it.`,
      )
    ) {
      return;
    }

    setBusy(true);
    try {
      /**
       * A fresh key per confirmed press. If the response is lost to a timeout
       * and the administrator presses again, the server returns the original
       * outcome for that key instead of refunding a second time.
       */
      const idempotencyKey = `ui-${refundFor.id}-${String(Date.now())}-${Math.random()
        .toString(36)
        .slice(2, 10)}`;

      const res = await createAdminRefundApi({
        paymentId: refundFor.id,
        amountPaise,
        reason: refundReason,
        ...(refundNote.trim() ? { note: refundNote.trim() } : {}),
        idempotencyKey,
      });

      setRefundFor(null);
      await load();

      if (res.refund.status === 'succeeded') {
        pushToast({ tone: 'success', title: 'Refund confirmed by the provider' });
      } else {
        pushToast({
          tone: 'error',
          title: 'The refund was not completed',
          description:
            res.refund.failureCode === 'PROVIDER_NOT_CONFIGURED'
              ? 'No payment provider is configured, so nothing was sent. The request is recorded.'
              : `The provider reported ${res.refund.failureCode ?? 'an error'}. The request is recorded and can be retried.`,
        });
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not request the refund',
      });
    } finally {
      setBusy(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <AdminGuard>
        <AdminShell title="Payments" subtitle="Collections, reconciliation and refunds">
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Payment administration is restricted to Super Admins.
          </div>
        </AdminShell>
      </AdminGuard>
    );
  }

  return (
    <AdminGuard>
      <AdminShell title="Payments" subtitle="Collections, reconciliation and refunds">
        <div className="space-y-4">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              {error}
            </div>
          ) : null}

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
              value={reconciliation}
              onChange={(e) => {
                setReconciliation(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
            >
              <option value="all">All records</option>
              <option value="reconciled">Reconciled</option>
              <option value="unreconciled">Needs reconciling</option>
            </select>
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
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-[11px] tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Member</th>
                  <th className="px-4 py-2.5 font-semibold">Amount</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold">Verified</th>
                  <th className="px-4 py-2.5 font-semibold">Captured</th>
                  <th className="px-4 py-2.5 font-semibold">Refunded</th>
                  <th className="px-4 py-2.5 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                      {loading ? 'Loading…' : 'No payment matches these filters.'}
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
                        <p className="font-medium text-slate-900">{formatPaise(row.amountPaise)}</p>
                        <p className="text-xs text-slate-500">
                          {row.planName ?? row.planCode ?? '—'}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <StatusPill value={row.status} />
                        {row.failureCode ? (
                          <p className="mt-1 text-[11px] text-rose-700">{row.failureCode}</p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {row.reconciled ? (
                          <span className="text-emerald-700">
                            Signature verified
                            <span className="block text-slate-500">via {row.verifiedBy}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-amber-700">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            Not verified
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {formatDateTime(row.capturedAt)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {row.refundedAmountPaise > 0 ? (
                          <>
                            {formatPaise(row.refundedAmountPaise)}
                            <span className="block text-slate-400">
                              {formatPaise(row.refundableAmountPaise)} left
                            </span>
                          </>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {row.reconciled && row.refundableAmountPaise > 0 ? (
                          <button
                            type="button"
                            onClick={() => openRefund(row)}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Refund
                          </button>
                        ) : (
                          <span
                            className="text-xs text-slate-400"
                            title={
                              row.reconciled
                                ? 'Nothing left to refund'
                                : 'A payment must be captured and signature-verified before it can be refunded'
                            }
                          >
                            —
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <Pager pagination={pagination} onPage={setPage} disabled={loading} />
          </div>

          <p className="text-xs text-slate-500">
            Only a captured payment whose provider signature was verified can be refunded. A payment
            that shows as captured without a verified signature has not been reconciled and is
            listed under “Needs reconciling” for investigation rather than being refundable.
          </p>

          {refundFor ? (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
              <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-lg">
                <h2 className="text-sm font-semibold text-slate-900">Request a refund</h2>
                <p className="mt-1 text-xs text-slate-500">
                  {refundFor.memberName ?? 'Member'} · {formatPaise(refundFor.amountPaise)} paid ·
                  up to {formatPaise(refundFor.refundableAmountPaise)} refundable
                </p>

                <label className="mt-4 block text-xs font-medium text-slate-700">
                  Amount (₹)
                  <input
                    value={refundRupees}
                    onChange={(e) => setRefundRupees(e.target.value)}
                    inputMode="decimal"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                  />
                </label>

                <label className="mt-3 block text-xs font-medium text-slate-700">
                  Reason
                  <select
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value as RefundReason)}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                  >
                    {REASON_OPTIONS.map((r) => (
                      <option key={r} value={r}>
                        {r.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="mt-3 block text-xs font-medium text-slate-700">
                  Internal note (optional)
                  <textarea
                    value={refundNote}
                    onChange={(e) => setRefundNote(e.target.value)}
                    rows={2}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                  />
                </label>

                <p className="mt-3 rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-600">
                  This records the request and asks the payment provider to carry it out. The refund
                  is only marked as paid if the provider confirms it.
                </p>

                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setRefundFor(null)}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submitRefund()}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    {busy ? 'Requesting…' : 'Request refund'}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </AdminShell>
    </AdminGuard>
  );
}
