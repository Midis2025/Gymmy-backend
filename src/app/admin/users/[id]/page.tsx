'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Save, Trash2, UserCheck, UserX } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { useToast } from '@/components/ui/ToastProvider';
import {
  deleteAdminUserApi,
  getAdminUserDetailApi,
  updateAdminUserApi,
  updateAdminUserStatusApi,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { AdminUserDto, FitnessLevel, PreferredEnvironment } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

export default function AdminUserDetailPage() {
  const params = useParams<{ id: string }>();
  const userId = params.id;
  const router = useRouter();
  const { user: actor } = useAuth();
  const { pushToast } = useToast();

  const [targetUser, setTargetUser] = useState<AdminUserDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [fitnessLevel, setFitnessLevel] = useState<FitnessLevel>('Beginner');
  const [preferredEnvironment, setPreferredEnvironment] = useState<PreferredEnvironment>('Hybrid');
  const [weeklyGoalSessions, setWeeklyGoalSessions] = useState(3);
  const [saving, setSaving] = useState(false);

  const [confirmStatus, setConfirmStatus] = useState<'active' | 'suspended' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadUser = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const { user } = await getAdminUserDetailApi(userId, signal);
        setTargetUser(user);
        setName(user.name);
        setRole(user.role === 'admin' ? 'admin' : 'member');
        setFitnessLevel(user.fitnessLevel);
        setPreferredEnvironment(user.preferredEnvironment);
        setWeeklyGoalSessions(user.weeklyGoalSessions);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Failed to load user details.');
      } finally {
        setLoading(false);
      }
    },
    [userId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadUser(controller.signal);
    return () => controller.abort();
  }, [loadUser]);

  const isSuperAdmin = actor?.role === 'super_admin';
  const isSelf = targetUser?.id === actor?.id;
  const canEditProfile = Boolean(targetUser && (isSuperAdmin || targetUser.role === 'member'));
  const canEditRole = Boolean(
    targetUser && isSuperAdmin && targetUser.role !== 'super_admin' && !isSelf,
  );
  const canMutateStatusOrDelete = Boolean(
    targetUser && targetUser.role !== 'super_admin' && !isSelf && canEditProfile,
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetUser) return;
    setSaving(true);
    try {
      const { user } = await updateAdminUserApi(targetUser.id, {
        name,
        fitnessLevel,
        preferredEnvironment,
        weeklyGoalSessions,
        ...(canEditRole ? { role } : {}),
      });
      setTargetUser(user);
      pushToast({ tone: 'success', title: 'User profile updated' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Failed to update user',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async () => {
    if (!targetUser || !confirmStatus) return;
    setBusy(true);
    try {
      const { user } = await updateAdminUserStatusApi(targetUser.id, {
        accountStatus: confirmStatus,
      });
      setTargetUser(user);
      setConfirmStatus(null);
      pushToast({
        tone: 'success',
        title: confirmStatus === 'suspended' ? 'Account suspended' : 'Account reactivated',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Status update failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!targetUser) return;
    setBusy(true);
    try {
      await deleteAdminUserApi(targetUser.id);
      pushToast({ tone: 'success', title: `Deleted ${targetUser.email}` });
      router.replace('/admin/users');
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Delete failed',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminGuard>
      <AdminShell title="User Detail" subtitle="Inspect and manage account attributes">
        <div className="mb-5">
          <Link
            href="/admin/users"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Users
          </Link>
        </div>

        {loading ? (
          <div className="h-64 animate-pulse rounded-2xl border border-slate-200 bg-white p-6" />
        ) : error ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
          >
            {error}
          </div>
        ) : targetUser ? (
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="text-base font-semibold text-slate-900">{targetUser.name}</h2>
              <p className="text-sm text-slate-500">{targetUser.email}</p>

              <dl className="mt-5 space-y-2.5 text-sm">
                <div className="flex justify-between border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">ID</dt>
                  <dd className="font-mono text-xs text-slate-900">{targetUser.id}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">Role</dt>
                  <dd className="font-semibold text-slate-900">{targetUser.role}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">Status</dt>
                  <dd className="font-medium text-slate-900">{targetUser.accountStatus}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">Email Verified</dt>
                  <dd className="text-slate-900">{targetUser.emailVerified ? 'Yes' : 'No'}</dd>
                </div>
                <div className="flex justify-between pb-1">
                  <dt className="text-slate-500">Created</dt>
                  <dd className="text-xs text-slate-700">
                    {new Date(targetUser.createdAt).toLocaleString()}
                  </dd>
                </div>
              </dl>

              {canMutateStatusOrDelete ? (
                <div className="mt-6 flex flex-wrap gap-2">
                  {targetUser.accountStatus === 'suspended' ? (
                    <button
                      type="button"
                      onClick={() => setConfirmStatus('active')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      Reactivate
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmStatus('suspended')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700"
                    >
                      <UserX className="h-3.5 w-3.5" />
                      Suspend
                    </button>
                  )}

                  {isSuperAdmin ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-2">
              <h2 className="text-base font-semibold text-slate-900">Edit Account Fields</h2>
              <form onSubmit={(e) => void handleSave(e)} className="mt-4 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Full Name</label>
                  <input
                    type="text"
                    disabled={!canEditProfile}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                  />
                </div>

                {canEditRole ? (
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Role</label>
                    <select
                      value={role}
                      onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
                      className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="member">member</option>
                      <option value="admin">admin</option>
                    </select>
                  </div>
                ) : null}

                <div className="grid gap-4 sm:grid-cols-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Fitness Level
                    </label>
                    <select
                      disabled={!canEditProfile}
                      value={fitnessLevel}
                      onChange={(e) => setFitnessLevel(e.target.value as FitnessLevel)}
                      className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    >
                      <option value="Beginner">Beginner</option>
                      <option value="Intermediate">Intermediate</option>
                      <option value="Advanced">Advanced</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">Environment</label>
                    <select
                      disabled={!canEditProfile}
                      value={preferredEnvironment}
                      onChange={(e) =>
                        setPreferredEnvironment(e.target.value as PreferredEnvironment)
                      }
                      className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    >
                      <option value="Gym">Gym</option>
                      <option value="Home">Home</option>
                      <option value="Hybrid">Hybrid</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Weekly Goal (1–7)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={7}
                      disabled={!canEditProfile}
                      value={weeklyGoalSessions}
                      onChange={(e) => setWeeklyGoalSessions(Number(e.target.value))}
                      className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-50"
                    />
                  </div>
                </div>

                {canEditProfile ? (
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <Save className="h-4 w-4" />
                    {saving ? 'Saving...' : 'Save Changes'}
                  </button>
                ) : (
                  <p className="text-xs text-slate-500">
                    Your current role does not have permission to edit this account.
                  </p>
                )}
              </form>
            </div>
          </div>
        ) : null}

        <ConfirmDialog
          open={Boolean(confirmStatus)}
          title={confirmStatus === 'suspended' ? 'Suspend Account' : 'Reactivate Account'}
          description={`Confirm status change for ${targetUser?.email ?? ''}?`}
          confirmLabel={confirmStatus === 'suspended' ? 'Suspend' : 'Reactivate'}
          danger={confirmStatus === 'suspended'}
          busy={busy}
          onCancel={() => setConfirmStatus(null)}
          onConfirm={() => void handleStatusChange()}
        />

        <ConfirmDialog
          open={confirmDelete}
          title="Delete User Account"
          description={`Permanently delete ${targetUser?.email ?? ''}? This cannot be undone.`}
          confirmLabel="Delete Account"
          danger
          busy={busy}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void handleDelete()}
        />
      </AdminShell>
    </AdminGuard>
  );
}
