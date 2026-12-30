'use client';

import React from 'react';
import type { PaginationMeta } from '@/lib/api/types';

/**
 * Renders integer paise as rupees.
 *
 * Formatting is the *only* arithmetic the browser does with money. Every total,
 * refundable balance and net figure arrives already computed in paise from the
 * server, because a number the client derives is a number an attacker can
 * choose.
 */
export function formatPaise(paise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
  }).format(paise / 100);
}

export function formatDateTime(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

const TONES: Record<string, string> = {
  // payments
  captured: 'bg-emerald-100 text-emerald-800',
  authorized: 'bg-sky-100 text-sky-800',
  created: 'bg-slate-100 text-slate-700',
  failed: 'bg-rose-100 text-rose-800',
  refunded: 'bg-violet-100 text-violet-800',
  partially_refunded: 'bg-amber-100 text-amber-800',
  // subscriptions
  active: 'bg-emerald-100 text-emerald-800',
  trialing: 'bg-sky-100 text-sky-800',
  past_due: 'bg-amber-100 text-amber-800',
  pending: 'bg-slate-100 text-slate-700',
  cancelled: 'bg-slate-200 text-slate-700',
  expired: 'bg-slate-200 text-slate-600',
  // refunds
  requested: 'bg-sky-100 text-sky-800',
  processing: 'bg-amber-100 text-amber-800',
  succeeded: 'bg-emerald-100 text-emerald-800',
  // plans
  archived: 'bg-slate-200 text-slate-600',
};

export function StatusPill({ value }: { value: string }) {
  const tone = TONES[value] ?? 'bg-slate-100 text-slate-700';
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${tone}`}
    >
      {value.replace(/_/g, ' ')}
    </span>
  );
}

/**
 * Marks a row that came from the development seed.
 *
 * Shown wherever synthetic records can appear beside genuine ones, so a figure
 * on screen is never mistaken for a real member's money.
 */
export function TestDataPill({ isTestData }: { isTestData: boolean }) {
  if (!isTestData) return null;
  return (
    <span className="ml-2 inline-flex rounded-full bg-fuchsia-100 px-2 py-0.5 text-[10px] font-bold tracking-wide text-fuchsia-800 uppercase">
      Test data
    </span>
  );
}

export function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string | number;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
      {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

export function Pager({
  pagination,
  onPage,
  disabled,
}: {
  pagination: PaginationMeta;
  onPage: (page: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
      <span>
        Page {pagination.page} of {pagination.totalPages} · {pagination.totalItems} record
        {pagination.totalItems === 1 ? '' : 's'}
      </span>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={disabled || pagination.page <= 1}
          onClick={() => onPage(pagination.page - 1)}
          className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-medium disabled:opacity-40"
        >
          Previous
        </button>
        <button
          type="button"
          disabled={disabled || pagination.page >= pagination.totalPages}
          onClick={() => onPage(pagination.page + 1)}
          className="rounded-lg border border-slate-200 px-2.5 py-1.5 font-medium disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  );
}

/**
 * Standing notice that no provider account has been verified.
 *
 * Deliberately permanent rather than dismissible: an administrator reading a
 * collections figure needs to know, every time, that these numbers have not
 * been reconciled against a real Razorpay account.
 */
export function ProviderUnverifiedNotice({ verified }: { verified: boolean }) {
  if (verified) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
      <strong className="font-semibold">No payment provider is configured.</strong> Figures below
      are counted from records in this database only. Nothing here has been reconciled against a
      Razorpay account, and no refund can be dispatched until credentials are configured.
    </div>
  );
}
