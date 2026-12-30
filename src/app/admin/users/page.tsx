'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  Edit3,
  Eye,
  MailPlus,
  Plus,
  Search,
  Trash2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { useToast } from '@/components/ui/ToastProvider';
import {
  createAdminInvitationApi,
  createAdminUserApi,
  deleteAdminUserApi,
  getAdminUserDetailApi,
  listAdminUsersApi,
  updateAdminUserApi,
  updateAdminUserStatusApi,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type {
  AccountStatus,
  AdminUserDto,
  FitnessLevel,
  InvitationDeliveryDto,
  PaginationMeta,
  PreferredEnvironment,
  UserRole,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

export default function AdminUsersPage() {
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [users, setUsers] = useState<AdminUserDto[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 10,
    totalItems: 0,
    totalPages: 1,
  });
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<UserRole | ''>('');
  const [statusFilter, setStatusFilter] = useState<AccountStatus | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [detailUser, setDetailUser] = useState<AdminUserDto | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AdminUserDto | null>(null);
  const [statusTarget, setStatusTarget] = useState<{
    user: AdminUserDto;
    nextStatus: 'active' | 'suspended';
  } | null>(null);
  const [statusReason, setStatusReason] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AdminUserDto | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(searchInput.trim());
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const fetchUsers = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listAdminUsersApi(
          {
            page,
            limit: 10,
            search: debouncedSearch,
            role: roleFilter,
            status: statusFilter,
          },
          signal,
        );
        setUsers(res.users);
        setPagination(res.pagination);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Failed to load users.');
      } finally {
        setLoading(false);
      }
    },
    [page, debouncedSearch, roleFilter, statusFilter],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchUsers(controller.signal);
    return () => controller.abort();
  }, [fetchUsers]);

  const handleViewUser = async (userId: string) => {
    try {
      const { user } = await getAdminUserDetailApi(userId);
      setDetailUser(user);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not fetch user details',
      });
    }
  };

  const handleConfirmStatusChange = async () => {
    if (!statusTarget) return;
    setActionBusy(true);
    try {
      await updateAdminUserStatusApi(statusTarget.user.id, {
        accountStatus: statusTarget.nextStatus,
        ...(statusReason.trim().length >= 2 ? { reason: statusReason.trim() } : {}),
      });
      pushToast({
        tone: 'success',
        title:
          statusTarget.nextStatus === 'suspended'
            ? `Suspended ${statusTarget.user.email}`
            : `Reactivated ${statusTarget.user.email}`,
      });
      setStatusTarget(null);
      setStatusReason('');
      await fetchUsers();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Failed to update status',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setActionBusy(true);
    try {
      await deleteAdminUserApi(deleteTarget.id);
      pushToast({ tone: 'success', title: `Deleted user ${deleteTarget.email}` });
      setDeleteTarget(null);
      await fetchUsers();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Failed to delete user',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const canModifyRow = (row: AdminUserDto) => {
    void row;
    return isSuperAdmin;
  };

  return (
    <AdminGuard>
      <AdminShell title="Users Management" subtitle="Search, inspect, and manage platform accounts">
        <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-3">
            <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                aria-label="Search users by name or email"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search name or email..."
                className="block w-full rounded-xl border border-slate-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter by role"
              value={roleFilter}
              onChange={(e) => {
                setPage(1);
                setRoleFilter(e.target.value as UserRole | '');
              }}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-emerald-600 focus:outline-none"
            >
              <option value="">All roles</option>
              {isSuperAdmin ? <option value="member">Member</option> : null}
              <option value="admin">Admin</option>
              <option value="super_admin">Super Admin</option>
            </select>

            <select
              aria-label="Filter by account status"
              value={statusFilter}
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value as AccountStatus | '');
              }}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-emerald-600 focus:outline-none"
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="pending_verification">Pending verification</option>
            </select>
          </div>

          {isSuperAdmin ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setInviteOpen(true)}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-600 bg-white px-4 py-2 text-sm font-semibold text-emerald-700 shadow-xs hover:bg-emerald-50"
              >
                <MailPlus className="h-4 w-4" />
                Invite Admin
              </button>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-emerald-700"
              >
                <Plus className="h-4 w-4" />
                Create User
              </button>
            </div>
          ) : null}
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
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Account Status</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  Array.from({ length: 4 }).map((_, i) => (
                    <tr key={i}>
                      <td colSpan={5} className="px-4 py-4">
                        <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
                      </td>
                    </tr>
                  ))
                ) : users.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-sm text-slate-500">
                      No accounts match the active search or filters.
                    </td>
                  </tr>
                ) : (
                  users.map((row) => {
                    const isSelf = row.id === actor?.id;
                    const editable = canModifyRow(row);
                    return (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <Link
                            href={`/admin/users/${row.id}`}
                            className="font-medium text-slate-900 hover:text-emerald-700"
                          >
                            {row.name}
                          </Link>
                          <div className="text-xs text-slate-500">{row.email}</div>
                        </td>
                        <td className="px-4 py-3">
                          <RoleBadge role={row.role} />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={row.accountStatus} />
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500">
                          {new Date(row.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label={`Inspect ${row.email}`}
                              onClick={() => void handleViewUser(row.id)}
                              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                            >
                              <Eye className="h-4 w-4" />
                            </button>

                            {editable ? (
                              <button
                                type="button"
                                aria-label={`Edit ${row.email}`}
                                onClick={() => setEditTarget(row)}
                                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                              >
                                <Edit3 className="h-4 w-4" />
                              </button>
                            ) : null}

                            {editable && !isSelf && row.role !== 'super_admin' ? (
                              row.accountStatus === 'suspended' ? (
                                <button
                                  type="button"
                                  aria-label={`Reactivate ${row.email}`}
                                  onClick={() =>
                                    setStatusTarget({ user: row, nextStatus: 'active' })
                                  }
                                  className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50"
                                >
                                  <UserCheck className="h-4 w-4" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={`Suspend ${row.email}`}
                                  onClick={() =>
                                    setStatusTarget({ user: row, nextStatus: 'suspended' })
                                  }
                                  className="rounded-lg p-1.5 text-amber-600 hover:bg-amber-50"
                                >
                                  <UserX className="h-4 w-4" />
                                </button>
                              )
                            ) : null}

                            {isSuperAdmin && !isSelf && row.role !== 'super_admin' ? (
                              <button
                                type="button"
                                aria-label={`Delete ${row.email}`}
                                onClick={() => setDeleteTarget(row)}
                                className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.totalItems} total)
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

        {detailUser ? (
          <UserDetailModal user={detailUser} onClose={() => setDetailUser(null)} />
        ) : null}

        {createOpen && isSuperAdmin ? (
          <CreateUserModal
            onClose={() => setCreateOpen(false)}
            onCreated={() => {
              setCreateOpen(false);
              void fetchUsers();
            }}
          />
        ) : null}

        {inviteOpen && isSuperAdmin ? (
          <InviteAdminModal onClose={() => setInviteOpen(false)} />
        ) : null}

        {editTarget ? (
          <EditUserModal
            user={editTarget}
            canEditRole={Boolean(
              isSuperAdmin && editTarget.role !== 'super_admin' && editTarget.id !== actor?.id,
            )}
            onClose={() => setEditTarget(null)}
            onSaved={() => {
              setEditTarget(null);
              void fetchUsers();
            }}
          />
        ) : null}

        <ConfirmDialog
          open={Boolean(statusTarget)}
          title={
            statusTarget?.nextStatus === 'suspended' ? 'Suspend Account' : 'Reactivate Account'
          }
          description={
            statusTarget?.nextStatus === 'suspended'
              ? `Suspending ${statusTarget?.user.email ?? ''} immediately revokes all active sessions and blocks sign-in.`
              : `Reactivate ${statusTarget?.user.email ?? ''} so the user can sign in again.`
          }
          confirmLabel={
            statusTarget?.nextStatus === 'suspended' ? 'Suspend Account' : 'Reactivate Account'
          }
          danger={statusTarget?.nextStatus === 'suspended'}
          busy={actionBusy}
          onCancel={() => {
            setStatusTarget(null);
            setStatusReason('');
          }}
          onConfirm={() => void handleConfirmStatusChange()}
        >
          <label htmlFor="status-reason" className="block text-xs font-medium text-slate-700">
            Audit reason (optional)
          </label>
          <input
            id="status-reason"
            type="text"
            maxLength={256}
            value={statusReason}
            onChange={(e) => setStatusReason(e.target.value)}
            placeholder="e.g. policy_review"
            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
          />
        </ConfirmDialog>

        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title="Delete User Account"
          description={`Permanently delete ${deleteTarget?.email ?? ''}? Active sessions will be revoked and this action will be recorded in audit logs.`}
          confirmLabel="Delete Account"
          danger
          busy={actionBusy}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleConfirmDelete()}
        />
      </AdminShell>
    </AdminGuard>
  );
}

function RoleBadge({ role }: { role: UserRole }) {
  const styles: Record<UserRole, string> = {
    super_admin: 'bg-emerald-100 text-emerald-800',
    admin: 'bg-sky-100 text-sky-800',
    member: 'bg-slate-100 text-slate-700',
  };
  return (
    <span
      className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${styles[role]}`}
    >
      {role}
    </span>
  );
}

function StatusBadge({ status }: { status: AccountStatus }) {
  const styles: Record<AccountStatus, string> = {
    active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    suspended: 'bg-rose-50 text-rose-700 border-rose-200',
    pending_verification: 'bg-amber-50 text-amber-700 border-amber-200',
    deleted: 'bg-slate-100 text-slate-600 border-slate-300',
  };
  return (
    <span
      className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      {status}
    </span>
  );
}

function UserDetailModal({ user, onClose }: { user: AdminUserDto; onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Account Details</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <dl className="mt-4 space-y-2.5 text-sm">
          <DetailRow label="User ID" value={user.id} mono />
          <DetailRow label="Name" value={user.name} />
          <DetailRow label="Email" value={user.email} />
          <DetailRow label="Role" value={user.role} />
          <DetailRow label="Status" value={user.accountStatus} />
          <DetailRow label="Email Verified" value={user.emailVerified ? 'Yes' : 'No'} />
          <DetailRow label="Fitness Level" value={user.fitnessLevel} />
          <DetailRow label="Environment" value={user.preferredEnvironment} />
          <DetailRow label="Weekly Goal" value={`${String(user.weeklyGoalSessions)} sessions`} />
          <DetailRow label="Created" value={new Date(user.createdAt).toLocaleString()} />
        </dl>
        <div className="mt-5 flex justify-end">
          <Link
            href={`/admin/users/${user.id}`}
            className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Open Full User Page →
          </Link>
        </div>
      </div>
    </div>
  );
}

function DetailRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-2">
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className={`text-right text-slate-900 ${mono ? 'font-mono text-xs' : 'text-sm'}`}>
        {value}
      </dd>
    </div>
  );
}

function InviteAdminModal({ onClose }: { onClose: () => void }) {
  const { pushToast } = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<InvitationDeliveryDto | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    setBusy(true);
    try {
      const res = await createAdminInvitationApi({ name, email });
      setDelivery(res.delivery);
      pushToast({ tone: 'success', title: `Administrator invitation created for ${email}` });
    } catch (err) {
      setErrMsg(err instanceof ApiClientError ? err.message : 'Could not send invitation.');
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
          <h2 className="text-base font-semibold text-slate-900">Invite Administrator</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400">
            <X className="h-4 w-4" />
          </button>
        </div>

        {delivery ? (
          <div className="mt-4 space-y-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900">
              <p className="font-semibold">Invitation Ready</p>
              <p className="mt-1">{delivery.message}</p>
            </div>
            {delivery.setupPath ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <p className="text-[11px] font-semibold text-slate-600 uppercase">
                  Local Development Onboarding Link
                </p>
                <p className="mt-1 font-mono text-xs break-all text-slate-900">
                  {delivery.setupPath}
                </p>
              </div>
            ) : null}
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
            <p className="text-xs text-slate-500">
              Generates a single-use cryptographic invitation link so the administrator sets their
              own password securely.
            </p>
            {errMsg ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {errMsg}
              </div>
            ) : null}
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
              <label className="block text-xs font-medium text-slate-700">Email</label>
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
                {busy ? 'Sending...' : 'Send Invitation'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function CreateUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { pushToast } = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [accountStatus, setAccountStatus] = useState<'active' | 'pending_verification'>('active');
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    setBusy(true);
    try {
      await createAdminUserApi({ name, email, password, role, accountStatus });
      pushToast({ tone: 'success', title: `Created ${role} account for ${email}` });
      onCreated();
    } catch (err) {
      setErrMsg(err instanceof ApiClientError ? err.message : 'Could not create user.');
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
          <h2 className="text-base font-semibold text-slate-900">Create User (Super Admin)</h2>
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
            <label className="block text-xs font-medium text-slate-700">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Temporary Password</label>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Role</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Status</label>
              <select
                value={accountStatus}
                onChange={(e) =>
                  setAccountStatus(e.target.value as 'active' | 'pending_verification')
                }
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="active">active</option>
                <option value="pending_verification">pending_verification</option>
              </select>
            </div>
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
              {busy ? 'Creating...' : 'Create Account'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function EditUserModal({
  user,
  canEditRole,
  onClose,
  onSaved,
}: {
  user: AdminUserDto;
  canEditRole: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { pushToast } = useToast();
  const [name, setName] = useState(user.name);
  const [role, setRole] = useState<'member' | 'admin'>(user.role === 'admin' ? 'admin' : 'member');
  const [fitnessLevel, setFitnessLevel] = useState<FitnessLevel>(user.fitnessLevel);
  const [preferredEnvironment, setPreferredEnvironment] = useState<PreferredEnvironment>(
    user.preferredEnvironment,
  );
  const [weeklyGoalSessions, setWeeklyGoalSessions] = useState(user.weeklyGoalSessions);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    setBusy(true);
    try {
      await updateAdminUserApi(user.id, {
        name,
        fitnessLevel,
        preferredEnvironment,
        weeklyGoalSessions,
        ...(canEditRole ? { role } : {}),
      });
      pushToast({ tone: 'success', title: `Updated ${user.email}` });
      onSaved();
    } catch (err) {
      setErrMsg(err instanceof ApiClientError ? err.message : 'Could not update user.');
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
          <h2 className="text-base font-semibold text-slate-900">Edit User</h2>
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
          {canEditRole ? (
            <div>
              <label className="block text-xs font-medium text-slate-700">Role</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Fitness Level</label>
              <select
                value={fitnessLevel}
                onChange={(e) => setFitnessLevel(e.target.value as FitnessLevel)}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="Beginner">Beginner</option>
                <option value="Intermediate">Intermediate</option>
                <option value="Advanced">Advanced</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Environment</label>
              <select
                value={preferredEnvironment}
                onChange={(e) => setPreferredEnvironment(e.target.value as PreferredEnvironment)}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="Gym">Gym</option>
                <option value="Home">Home</option>
                <option value="Hybrid">Hybrid</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Weekly Goal (1-7)</label>
            <input
              type="number"
              min={1}
              max={7}
              value={weeklyGoalSessions}
              onChange={(e) => setWeeklyGoalSessions(Number(e.target.value))}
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
              {busy ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
