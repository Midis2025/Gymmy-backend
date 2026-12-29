'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { MailPlus, RefreshCw, Send, Shield, ShieldCheck, X } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { useToast } from '@/components/ui/ToastProvider';
import {
  createAdminInvitationApi,
  listAdminInvitationsApi,
  listAdminUsersApi,
  resendAdminInvitationApi,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { AdminInvitationDto, AdminUserDto, InvitationDeliveryDto } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

export default function AdminAdministratorsPage() {
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [admins, setAdmins] = useState<AdminUserDto[]>([]);
  const [invitations, setInvitations] = useState<AdminInvitationDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [latestDelivery, setLatestDelivery] = useState<InvitationDeliveryDto | null>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const [superRes, adminRes, inviteRes] = await Promise.all([
          listAdminUsersApi({ role: 'super_admin', limit: 20 }, signal),
          listAdminUsersApi({ role: 'admin', limit: 100 }, signal),
          isSuperAdmin
            ? listAdminInvitationsApi({ limit: 50 }, signal)
            : Promise.resolve({ invitations: [] }),
        ]);

        setAdmins([...superRes.users, ...adminRes.users]);
        setInvitations(inviteRes.invitations);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Failed to load administrators.');
      } finally {
        setLoading(false);
      }
    },
    [isSuperAdmin],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  const handleResend = async (invitationId: string) => {
    try {
      const res = await resendAdminInvitationApi(invitationId);
      setLatestDelivery(res.delivery);
      pushToast({ tone: 'success', title: 'Invitation rotated and resent' });
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Failed to resend invitation',
      });
    }
  };

  return (
    <AdminGuard>
      <AdminShell
        title="Administrators & Invitations"
        subtitle="Manage privileged platform operators and secure onboarding invitations"
      >
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            Only the Super Admin can invite new administrators or modify administrator accounts.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
            {isSuperAdmin ? (
              <button
                type="button"
                onClick={() => setInviteOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                <MailPlus className="h-4 w-4" />
                Invite Administrator
              </button>
            ) : null}
          </div>
        </div>

        {error ? (
          <div
            role="alert"
            className="mb-5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            {error}
          </div>
        ) : null}

        {latestDelivery ? (
          <div className="mb-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-900">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-semibold">Latest Invitation Delivery Status</p>
                <p className="mt-1">{latestDelivery.message}</p>
                {latestDelivery.setupPath ? (
                  <p className="mt-2 font-mono text-xs break-all text-slate-900">
                    Setup path: {latestDelivery.setupPath}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setLatestDelivery(null)}
                className="rounded p-1 text-emerald-700 hover:bg-emerald-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : null}

        <div className="space-y-6">
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-200 px-5 py-4">
              <h2 className="text-sm font-semibold text-slate-900">Active & Existing Operators</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 uppercase">
                  <tr>
                    <th className="px-4 py-3">Administrator</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-400">
                        Loading administrators...
                      </td>
                    </tr>
                  ) : admins.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-500">
                        No administrators found.
                      </td>
                    </tr>
                  ) : (
                    admins.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <Link
                            href={`/admin/users/${item.id}`}
                            className="font-medium text-slate-900 hover:text-emerald-700"
                          >
                            {item.name}
                          </Link>
                          <div className="text-xs text-slate-500">{item.email}</div>
                        </td>
                        <td className="px-4 py-3">
                          {item.role === 'super_admin' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                              <ShieldCheck className="h-3 w-3" />
                              super_admin
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-800">
                              <Shield className="h-3 w-3" />
                              admin
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">{item.accountStatus}</td>
                        <td className="px-4 py-3 text-xs text-slate-500">
                          {new Date(item.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {isSuperAdmin ? (
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
              <div className="border-b border-slate-200 px-5 py-4">
                <h2 className="text-sm font-semibold text-slate-900">Administrator Invitations</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Cryptographic single-use invitations; raw tokens are never stored in MongoDB or
                  logs.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500 uppercase">
                    <tr>
                      <th className="px-4 py-3">Invitee</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Expires</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invitations.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-8 text-center text-sm text-slate-500">
                          No administrator invitations have been issued yet.
                        </td>
                      </tr>
                    ) : (
                      invitations.map((inv) => (
                        <tr key={inv.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900">{inv.name}</div>
                            <div className="text-xs text-slate-500">{inv.email}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                              {inv.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500">
                            {new Date(inv.expiresAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {inv.status === 'pending' ? (
                              <button
                                type="button"
                                onClick={() => void handleResend(inv.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                <Send className="h-3 w-3" />
                                Resend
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
              </div>
            </section>
          ) : null}
        </div>

        {inviteOpen && isSuperAdmin ? (
          <InviteModal
            onClose={() => setInviteOpen(false)}
            onCreated={(delivery) => {
              setInviteOpen(false);
              setLatestDelivery(delivery);
              void loadData();
            }}
          />
        ) : null}
      </AdminShell>
    </AdminGuard>
  );
}

function InviteModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (delivery: InvitationDeliveryDto) => void;
}) {
  const { pushToast } = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    setBusy(true);
    try {
      const res = await createAdminInvitationApi({ name, email });
      pushToast({ tone: 'success', title: `Invitation issued for ${email}` });
      onCreated(res.delivery);
    } catch (err) {
      setErrMsg(err instanceof ApiClientError ? err.message : 'Failed to create invitation.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Invite New Administrator</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400">
            <X className="h-4 w-4" />
          </button>
        </div>

        {errMsg ? (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {errMsg}
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-slate-700">Full Name</label>
            <input
              type="text"
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Email Address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {busy ? 'Issuing...' : 'Send Invitation'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
