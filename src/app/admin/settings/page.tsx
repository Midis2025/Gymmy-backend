'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { KeyRound, LogOut, Save } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { useToast } from '@/components/ui/ToastProvider';
import { changePasswordApi, updateOwnProfileApi } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type { FitnessLevel, PreferredEnvironment } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

export default function AdminAccountSettingsPage() {
  const { user, refreshUser, logoutAll } = useAuth();
  const { pushToast } = useToast();
  const router = useRouter();

  const [name, setName] = useState('');
  const [fitnessLevel, setFitnessLevel] = useState<FitnessLevel>('Beginner');
  const [preferredEnvironment, setPreferredEnvironment] = useState<PreferredEnvironment>('Hybrid');
  const [weeklyGoalSessions, setWeeklyGoalSessions] = useState(3);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [logoutAllOpen, setLogoutAllOpen] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);

  useEffect(() => {
    if (user) {
      setName(user.name);
      setFitnessLevel(user.fitnessLevel);
      setPreferredEnvironment(user.preferredEnvironment);
      setWeeklyGoalSessions(user.weeklyGoalSessions);
    }
  }, [user]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await updateOwnProfileApi({
        name,
        fitnessLevel,
        preferredEnvironment,
        weeklyGoalSessions,
      });
      await refreshUser();
      pushToast({ tone: 'success', title: 'Profile preferences saved' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Failed to update profile',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangingPassword(true);
    try {
      await changePasswordApi({ currentPassword, newPassword, confirmNewPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      pushToast({
        tone: 'success',
        title: 'Password updated',
        description: 'All prior sessions were invalidated cleanly.',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Failed to update password',
      });
    } finally {
      setChangingPassword(false);
    }
  };

  const handleLogoutAll = async () => {
    setRevokingAll(true);
    try {
      await logoutAll();
      setLogoutAllOpen(false);
      pushToast({ tone: 'success', title: 'All sessions signed out' });
      router.replace('/admin/login');
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Failed to revoke sessions',
      });
    } finally {
      setRevokingAll(false);
    }
  };

  return (
    <AdminGuard>
      <AdminShell
        title="Account Settings"
        subtitle="Manage your profile details, password credentials, and active sessions"
      >
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h2 className="text-base font-semibold text-slate-900">Administrator Profile</h2>
            <p className="mt-1 text-xs text-slate-500">
              Role ({user?.role}) and status ({user?.accountStatus}) are managed server-side.
            </p>

            <form onSubmit={(e) => void handleSaveProfile(e)} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Email (read-only)
                </label>
                <input
                  type="email"
                  disabled
                  value={user?.email ?? ''}
                  className="mt-1 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500"
                />
              </div>
              <div>
                <label htmlFor="settings-name" className="block text-xs font-medium text-slate-700">
                  Full Name
                </label>
                <input
                  id="settings-name"
                  type="text"
                  required
                  minLength={2}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">Fitness Level</label>
                  <select
                    value={fitnessLevel}
                    onChange={(e) => setFitnessLevel(e.target.value as FitnessLevel)}
                    className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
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
                    onChange={(e) =>
                      setPreferredEnvironment(e.target.value as PreferredEnvironment)
                    }
                    className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="Gym">Gym</option>
                    <option value="Home">Home</option>
                    <option value="Hybrid">Hybrid</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Weekly Goal Sessions (1–7)
                </label>
                <input
                  type="number"
                  min={1}
                  max={7}
                  value={weeklyGoalSessions}
                  onChange={(e) => setWeeklyGoalSessions(Number(e.target.value))}
                  className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Save className="h-4 w-4" />
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </form>
          </section>

          <div className="space-y-6">
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="text-base font-semibold text-slate-900">Change Password</h2>
              <p className="mt-1 text-xs text-slate-500">
                Updating your password revokes all existing sessions across devices.
              </p>

              <form onSubmit={(e) => void handleChangePassword(e)} className="mt-5 space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Current Password
                  </label>
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">New Password</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Confirm New Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={changingPassword}
                  className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" />
                  {changingPassword ? 'Updating...' : 'Update Password'}
                </button>
              </form>
            </section>

            <section className="rounded-2xl border border-rose-200 bg-white p-6 shadow-xs">
              <h2 className="text-base font-semibold text-slate-900">Session Security</h2>
              <p className="mt-1 text-xs text-slate-500">
                Revoke every active access token and refresh session bound to your account.
              </p>
              <button
                type="button"
                onClick={() => setLogoutAllOpen(true)}
                className="mt-4 inline-flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100"
              >
                <LogOut className="h-4 w-4" />
                Sign Out All Sessions
              </button>
            </section>
          </div>
        </div>

        <ConfirmDialog
          open={logoutAllOpen}
          title="Sign Out All Sessions"
          description="This will revoke all active refresh sessions and invalidate existing access tokens across every browser and device."
          confirmLabel="Sign Out Everywhere"
          danger
          busy={revokingAll}
          onCancel={() => setLogoutAllOpen(false)}
          onConfirm={() => void handleLogoutAll()}
        />
      </AdminShell>
    </AdminGuard>
  );
}
