'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import {
  formatDateTime,
  formatPaise,
  Pager,
  ProviderUnverifiedNotice,
  StatCard,
  StatusPill,
} from '@/components/admin/BillingShared';
import { useToast } from '@/components/ui/ToastProvider';
import {
  cancelAdminRefundApi,
  changeAdminPlanStatusApi,
  createAdminPlanApi,
  getAdminBillingAnalyticsApi,
  listAdminPlansApi,
  listAdminRefundsApi,
  updateAdminPlanApi,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type {
  AdminBillingAnalyticsDto,
  AdminMembershipPlanDto,
  AdminRefundRowDto,
  PaginationMeta,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const PLAN_CODES = ['monthly', 'quarterly', 'annual'] as const;

interface PlanDraft {
  code: string;
  name: string;
  description: string;
  rupees: string;
  intervalMonths: string;
  trialDays: string;
  features: string;
  sortOrder: string;
}

const EMPTY_DRAFT: PlanDraft = {
  code: 'monthly',
  name: '',
  description: '',
  rupees: '',
  intervalMonths: '1',
  trialDays: '7',
  features: '',
  sortOrder: '0',
};

/**
 * Converts a rupee figure typed by a human into integer paise.
 *
 * Returns null rather than a rounded guess when the input is not a clean
 * two-decimal amount, so a typo is refused at the form instead of becoming a
 * silently wrong price.
 */
function rupeesToPaise(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(trimmed)) return null;
  const paise = Math.round(Number(trimmed) * 100);
  return Number.isInteger(paise) && paise >= 100 ? paise : null;
}

export default function AdminBillingPage() {
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [analytics, setAnalytics] = useState<AdminBillingAnalyticsDto | null>(null);
  const [plans, setPlans] = useState<AdminMembershipPlanDto[]>([]);
  const [refunds, setRefunds] = useState<AdminRefundRowDto[]>([]);
  const [refundPagination, setRefundPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    totalItems: 0,
    totalPages: 1,
  });
  const [refundPage, setRefundPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<string | null>(null);
  const [editRupees, setEditRupees] = useState('');

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [a, p, r] = await Promise.all([
          getAdminBillingAnalyticsApi(signal),
          listAdminPlansApi({ status: 'all' }, signal),
          listAdminRefundsApi({ page: refundPage, limit: 20 }, signal),
        ]);
        setAnalytics(a.analytics);
        setPlans(p.plans);
        setRefunds(r.items);
        setRefundPagination(r.pagination);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Could not load billing data.');
      } finally {
        setLoading(false);
      }
    },
    [refundPage],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const submitPlan = async () => {
    const amountPaise = rupeesToPaise(draft.rupees);
    if (amountPaise === null) {
      pushToast({
        tone: 'error',
        title: 'Enter a price of at least ₹1.00, with at most two decimal places',
      });
      return;
    }
    setBusy('create');
    try {
      await createAdminPlanApi({
        code: draft.code,
        name: draft.name.trim(),
        description: draft.description.trim(),
        amountPaise,
        intervalMonths: Number(draft.intervalMonths),
        trialDays: Number(draft.trialDays),
        features: draft.features
          .split('\n')
          .map((f) => f.trim())
          .filter((f) => f.length > 0),
        sortOrder: Number(draft.sortOrder),
      });
      setDraft(EMPTY_DRAFT);
      setShowCreate(false);
      await load();
      pushToast({
        tone: 'success',
        title: 'Plan created as a draft',
        description: 'Activate it when you are ready for it to appear on the public pricing page.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not create the plan',
      });
    } finally {
      setBusy(null);
    }
  };

  const savePrice = async (plan: AdminMembershipPlanDto) => {
    const amountPaise = rupeesToPaise(editRupees);
    if (amountPaise === null) {
      pushToast({ tone: 'error', title: 'Enter a valid price in rupees' });
      return;
    }
    setBusy(plan.id);
    try {
      await updateAdminPlanApi(plan.id, { amountPaise });
      setEditing(null);
      await load();
      pushToast({
        tone: 'success',
        title: 'Price updated for new purchases',
        description: 'Existing subscriptions keep the price they were sold at.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not update the price',
      });
    } finally {
      setBusy(null);
    }
  };

  const toggleStatus = async (plan: AdminMembershipPlanDto) => {
    const next = plan.status === 'active' ? 'archived' : 'active';
    if (
      next === 'archived' &&
      !window.confirm(
        `Archive "${plan.name}"? It will stop appearing on the public pricing page. Members already on this plan keep their membership and their agreed price.`,
      )
    ) {
      return;
    }
    setBusy(plan.id);
    try {
      await changeAdminPlanStatusApi(plan.id, next);
      await load();
      pushToast({ tone: 'success', title: next === 'active' ? 'Plan activated' : 'Plan archived' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not change the plan status',
      });
    } finally {
      setBusy(null);
    }
  };

  const cancelRefund = async (refund: AdminRefundRowDto) => {
    if (!window.confirm('Cancel this refund request? It will not be sent to the provider.')) return;
    setBusy(refund.id);
    try {
      await cancelAdminRefundApi(refund.id);
      await load();
      pushToast({ tone: 'success', title: 'Refund request cancelled' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not cancel the request',
      });
    } finally {
      setBusy(null);
    }
  };

  if (!isSuperAdmin) {
    return (
      <AdminGuard>
        <AdminShell title="Billing" subtitle="Plans, collections and refunds">
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
            Billing administration is restricted to Super Admins.
          </div>
        </AdminShell>
      </AdminGuard>
    );
  }

  return (
    <AdminGuard>
      <AdminShell title="Billing" subtitle="Plans, collections and refunds">
        <div className="space-y-6">
          {error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              {error}
            </div>
          ) : null}

          {analytics ? <ProviderUnverifiedNotice verified={analytics.providerVerified} /> : null}

          <section aria-label="Collections">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Collections</h2>
              <button
                type="button"
                onClick={() => void load()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            </div>
            {analytics ? (
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <StatCard
                  label="Gross collected"
                  value={formatPaise(analytics.payments.grossPaise)}
                  hint={`${analytics.payments.successful} successful payment${analytics.payments.successful === 1 ? '' : 's'}`}
                />
                <StatCard
                  label="Refunded"
                  value={formatPaise(analytics.refunds.confirmedPaise)}
                  hint="Provider-confirmed only"
                />
                <StatCard
                  label="Net collected"
                  value={formatPaise(analytics.netPaise)}
                  hint="Gross less confirmed refunds"
                />
                <StatCard
                  label="Needs reconciling"
                  value={analytics.payments.unreconciled}
                  hint={
                    analytics.payments.unreconciled > 0
                      ? 'Captured without a verified signature'
                      : 'Every captured payment is verified'
                  }
                />
                <StatCard
                  label="Active subscriptions"
                  value={analytics.subscriptions.active}
                  hint={`${analytics.subscriptions.trialing} on trial`}
                />
                <StatCard
                  label="Past due"
                  value={analytics.subscriptions.pastDue}
                  hint="Renewal not collected"
                />
                <StatCard
                  label="Cancelled"
                  value={analytics.subscriptions.cancelled}
                  hint={`${analytics.subscriptions.expired} expired`}
                />
                <StatCard
                  label="Failed payments"
                  value={analytics.payments.failed}
                  hint={`${analytics.payments.pending} awaiting completion`}
                />
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                {loading ? 'Loading…' : 'No analytics available.'}
              </div>
            )}
          </section>

          {/* ------------------------------------------------------ plans */}
          <section aria-label="Membership plans">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Membership plans</h2>
              <button
                type="button"
                onClick={() => setShowCreate((s) => !s)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                New plan
              </button>
            </div>

            {showCreate ? (
              <div className="mb-3 rounded-xl border border-slate-200 bg-white p-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-medium text-slate-700">
                    Code
                    <select
                      value={draft.code}
                      onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    >
                      {PLAN_CODES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Name
                    <input
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Price (₹)
                    <input
                      value={draft.rupees}
                      onChange={(e) => setDraft({ ...draft, rupees: e.target.value })}
                      inputMode="decimal"
                      placeholder="399"
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Billing interval (months)
                    <input
                      value={draft.intervalMonths}
                      onChange={(e) => setDraft({ ...draft, intervalMonths: e.target.value })}
                      inputMode="numeric"
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Trial days
                    <input
                      value={draft.trialDays}
                      onChange={(e) => setDraft({ ...draft, trialDays: e.target.value })}
                      inputMode="numeric"
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Sort order
                    <input
                      value={draft.sortOrder}
                      onChange={(e) => setDraft({ ...draft, sortOrder: e.target.value })}
                      inputMode="numeric"
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="text-xs font-medium text-slate-700 sm:col-span-2">
                    Description
                    <textarea
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      rows={2}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    />
                  </label>
                  <label className="text-xs font-medium text-slate-700 sm:col-span-2">
                    Features, one per line
                    <textarea
                      value={draft.features}
                      onChange={(e) => setDraft({ ...draft, features: e.target.value })}
                      rows={3}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"
                    />
                  </label>
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  A new plan is saved as a draft and does not appear on the public pricing page
                  until you activate it.
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={busy === 'create'}
                    onClick={() => void submitPlan()}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    {busy === 'create' ? 'Saving…' : 'Save draft'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreate(false)}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-[11px] tracking-wide text-slate-500 uppercase">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Plan</th>
                    <th className="px-4 py-2.5 font-semibold">Price</th>
                    <th className="px-4 py-2.5 font-semibold">Interval</th>
                    <th className="px-4 py-2.5 font-semibold">Trial</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {plans.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        {loading ? 'Loading…' : 'No membership plans exist yet.'}
                      </td>
                    </tr>
                  ) : (
                    plans.map((plan) => (
                      <tr key={plan.id}>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">{plan.name}</p>
                          <p className="text-xs text-slate-500">{plan.code}</p>
                        </td>
                        <td className="px-4 py-3">
                          {editing === plan.id ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                value={editRupees}
                                onChange={(e) => setEditRupees(e.target.value)}
                                inputMode="decimal"
                                className="w-24 rounded-lg border border-slate-200 px-2 py-1 text-sm"
                              />
                              <button
                                type="button"
                                disabled={busy === plan.id}
                                onClick={() => void savePrice(plan)}
                                className="rounded-lg bg-slate-900 px-2 py-1 text-xs font-semibold text-white disabled:opacity-50"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditing(null)}
                                className="rounded-lg border border-slate-200 px-2 py-1 text-xs"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditing(plan.id);
                                setEditRupees((plan.amountPaise / 100).toFixed(2));
                              }}
                              className="font-medium text-slate-900 underline decoration-dotted underline-offset-2"
                            >
                              {formatPaise(plan.amountPaise)}
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {plan.intervalMonths} month{plan.intervalMonths === 1 ? '' : 's'}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {plan.trialDays > 0 ? `${plan.trialDays} days` : 'None'}
                        </td>
                        <td className="px-4 py-3">
                          <StatusPill value={plan.status} />
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            disabled={busy === plan.id}
                            onClick={() => void toggleStatus(plan)}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {plan.status === 'active' ? 'Archive' : 'Activate'}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* ---------------------------------------------------- refunds */}
          <section aria-label="Refund requests">
            <h2 className="mb-3 text-sm font-semibold text-slate-900">Refund requests</h2>
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-[11px] tracking-wide text-slate-500 uppercase">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Requested</th>
                    <th className="px-4 py-2.5 font-semibold">Amount</th>
                    <th className="px-4 py-2.5 font-semibold">Reason</th>
                    <th className="px-4 py-2.5 font-semibold">By</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    <th className="px-4 py-2.5 font-semibold">Provider</th>
                    <th className="px-4 py-2.5 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {refunds.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        {loading ? 'Loading…' : 'No refund has been requested.'}
                      </td>
                    </tr>
                  ) : (
                    refunds.map((refund) => (
                      <tr key={refund.id}>
                        <td className="px-4 py-3 text-slate-600">
                          {formatDateTime(refund.createdAt)}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900">
                          {formatPaise(refund.amountPaise)}
                        </td>
                        <td className="px-4 py-3 text-slate-600 capitalize">
                          {refund.reason.replace(/_/g, ' ')}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{refund.requestedByName}</td>
                        <td className="px-4 py-3">
                          <StatusPill value={refund.status} />
                          {refund.failureCode ? (
                            <p className="mt-1 text-[11px] text-rose-700">{refund.failureCode}</p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500">
                          {refund.providerConfirmedAt ? (
                            <>
                              <span className="block font-mono">{refund.providerRefundId}</span>
                              <span>confirmed {formatDateTime(refund.providerConfirmedAt)}</span>
                            </>
                          ) : (
                            <span className="text-slate-400">Not confirmed by the provider</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {refund.status === 'requested' || refund.status === 'processing' ? (
                            <button
                              type="button"
                              disabled={busy === refund.id}
                              onClick={() => void cancelRefund(refund)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              Cancel
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
              <Pager pagination={refundPagination} onPage={setRefundPage} disabled={loading} />
            </div>
          </section>
        </div>
      </AdminShell>
    </AdminGuard>
  );
}
