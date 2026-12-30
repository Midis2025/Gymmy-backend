'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Info, Save, ShieldAlert } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { useToast } from '@/components/ui/ToastProvider';
import {
  changeAdminMemberStatusApi,
  resendAdminMemberVerificationApi,
  createAdminMemberNoteApi,
  getAdminMemberProfileApi,
  listAdminMemberActivityApi,
  listAdminMemberAuditLogsApi,
  listAdminMemberEnrollmentsApi,
  listAdminMemberNotesApi,
  listAdminMemberPaymentsApi,
  listAdminMemberServicesApi,
  listAdminMemberSubscriptionsApi,
  listAdminMemberWorkoutsApi,
  updateAdminMemberNoteApi,
  updateAdminMemberProfileApi,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import type {
  AdminEnrollmentDto,
  AdminMemberActivityItemDto,
  AdminMemberAuditLogDto,
  AdminMemberNoteDto,
  AdminMemberProfileDto,
  AdminMemberServiceRecordDto,
  AdminPaymentDto,
  AdminSubscriptionDto,
  AdminWorkoutLogDto,
  FitnessLevel,
  PreferredEnvironment,
} from '@/lib/api/types';
import { useAuth } from '@/lib/auth/AuthProvider';

const TABS = [
  'overview',
  'profile',
  'registration',
  'services',
  'enrolments',
  'nutrition',
  'membership',
  'payments',
  'workouts',
  'activity',
  'security',
  'notes',
] as const;

type TabKey = (typeof TABS)[number];

const TAB_LABELS: Record<TabKey, string> = {
  overview: 'Overview',
  profile: 'Personal Profile',
  registration: 'Registration & Verification',
  services: 'Services & Purchases',
  enrolments: 'Programme Enrolments',
  nutrition: 'Nutrition Access',
  membership: 'Subscription & Membership',
  payments: 'Payment History',
  workouts: 'Workout & Progress',
  activity: 'Activity History',
  security: 'Account & Security',
  notes: 'Administrative Notes',
};

function formatPaise(paise: number | null): string {
  if (paise === null) return '—';
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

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

function Field({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
      <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{label}</p>
      <p className="mt-0.5 text-sm text-slate-900">{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

/**
 * Marks a figure the schema does not record, so an empty panel is never read as
 * "nothing happened".
 */
function UntrackedNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
      {children}
    </section>
  );
}

function EmptyRow({ colSpan, label }: { colSpan: number; label: string }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-4 py-6 text-center text-sm text-slate-500">
        {label}
      </td>
    </tr>
  );
}

export default function AdminMemberDetailPage() {
  const params = useParams<{ memberId: string }>();
  const memberId = typeof params.memberId === 'string' ? params.memberId : '';
  const { user: actor } = useAuth();
  const { pushToast } = useToast();
  const isSuperAdmin = actor?.role === 'super_admin';

  const [tab, setTab] = useState<TabKey>('overview');
  const [member, setMember] = useState<AdminMemberProfileDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [services, setServices] = useState<{
    services: AdminMemberServiceRecordDto[];
    untrackedConcepts: string[];
  } | null>(null);
  const [enrolments, setEnrolments] = useState<AdminEnrollmentDto[] | null>(null);
  const [subscriptions, setSubscriptions] = useState<AdminSubscriptionDto[] | null>(null);
  const [payments, setPayments] = useState<AdminPaymentDto[] | null>(null);
  const [workouts, setWorkouts] = useState<{
    workouts: AdminWorkoutLogDto[];
    summary: { manualCount: number; programSessionCount: number; totalDurationMinutes: number };
  } | null>(null);
  const [activity, setActivity] = useState<AdminMemberActivityItemDto[] | null>(null);
  const [auditLogs, setAuditLogs] = useState<AdminMemberAuditLogDto[] | null>(null);
  const [notes, setNotes] = useState<AdminMemberNoteDto[] | null>(null);

  const [profileDraft, setProfileDraft] = useState<{
    name: string;
    fitnessLevel: FitnessLevel;
    preferredEnvironment: PreferredEnvironment;
    weeklyGoalSessions: number;
  } | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [noteBody, setNoteBody] = useState('');
  const [noteCategory, setNoteCategory] = useState('general');
  const [savingNote, setSavingNote] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<AdminMemberNoteDto | null>(null);
  const [archiving, setArchiving] = useState(false);

  const [statusBusy, setStatusBusy] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);

  /**
   * Suspension and reactivation.
   *
   * Suspension asks for confirmation naming the consequence, because it signs
   * the member out of every device at once rather than only blocking the next
   * login.
   */
  const changeStatus = async (next: 'active' | 'suspended') => {
    if (
      next === 'suspended' &&
      !window.confirm(
        'Suspend this account?\n\nEvery active session is revoked immediately and tokens already issued stop working. The member cannot sign in until the account is reactivated.',
      )
    ) {
      return;
    }
    const reason =
      next === 'suspended'
        ? (window.prompt('Reason for suspension (recorded in the audit log, optional):') ??
          undefined)
        : undefined;

    setStatusBusy(true);
    try {
      await changeAdminMemberStatusApi(memberId, next, reason?.trim() ? reason.trim() : undefined);
      await loadMember();
      pushToast({
        tone: 'success',
        title: next === 'suspended' ? 'Account suspended' : 'Account reactivated',
      });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not change the account status',
      });
    } finally {
      setStatusBusy(false);
    }
  };

  const resendVerification = async () => {
    setVerifyBusy(true);
    try {
      const res = await resendAdminMemberVerificationApi(memberId);
      if (res.delivered) {
        pushToast({ tone: 'success', title: 'Verification email sent' });
      } else {
        // Say plainly that nothing left, rather than implying contact was made.
        pushToast({
          tone: 'error',
          title: 'No verification email was sent',
          description: res.reason ?? 'The email provider is not configured in this environment.',
        });
      }
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not re-send verification',
      });
    } finally {
      setVerifyBusy(false);
    }
  };

  const loadMember = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await getAdminMemberProfileApi(memberId, signal);
        setMember(res.member);
        setProfileDraft({
          name: res.member.account.name,
          fitnessLevel: res.member.account.fitnessLevel,
          preferredEnvironment: res.member.account.preferredEnvironment,
          weeklyGoalSessions: res.member.account.weeklyGoalSessions,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setLoadError(err instanceof ApiClientError ? err.message : 'Could not load this member.');
      }
    },
    [memberId],
  );

  useEffect(() => {
    if (!isSuperAdmin || !memberId) return;
    const controller = new AbortController();
    void loadMember(controller.signal);
    return () => controller.abort();
  }, [isSuperAdmin, memberId, loadMember]);

  // Each tab fetches only its own slice, so opening a member never pulls every
  // related record into one request.
  useEffect(() => {
    if (!isSuperAdmin || !memberId) return;
    const controller = new AbortController();
    const signal = controller.signal;

    const fail = (what: string) => (err: unknown) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      pushToast({ tone: 'error', title: `Could not load ${what}` });
    };

    switch (tab) {
      case 'services':
        if (!services)
          void listAdminMemberServicesApi(memberId, signal)
            .then(setServices)
            .catch(fail('services & purchases'));
        break;
      case 'enrolments':
        if (!enrolments)
          void listAdminMemberEnrollmentsApi(memberId, { limit: 50 }, signal)
            .then((r) => setEnrolments(r.enrollments))
            .catch(fail('programme enrolments'));
        break;
      case 'membership':
        if (!subscriptions)
          void listAdminMemberSubscriptionsApi(memberId, { limit: 50 }, signal)
            .then((r) => setSubscriptions(r.subscriptions))
            .catch(fail('subscription history'));
        break;
      case 'payments':
        if (!payments)
          void listAdminMemberPaymentsApi(memberId, { limit: 50 }, signal)
            .then((r) => setPayments(r.payments))
            .catch(fail('payment history'));
        break;
      case 'workouts':
        if (!workouts)
          void listAdminMemberWorkoutsApi(memberId, { limit: 50 }, signal)
            .then((r) => setWorkouts({ workouts: r.workouts, summary: r.summary }))
            .catch(fail('workout history'));
        break;
      case 'activity':
        if (!activity)
          void listAdminMemberActivityApi(memberId, { limit: 50 }, signal)
            .then((r) => setActivity(r.items))
            .catch(fail('activity history'));
        break;
      case 'security':
        if (!auditLogs)
          void listAdminMemberAuditLogsApi(memberId, { limit: 50 }, signal)
            .then((r) => setAuditLogs(r.auditLogs))
            .catch(fail('security history'));
        break;
      case 'notes':
        if (!notes)
          void listAdminMemberNotesApi(memberId, { limit: 50 }, signal)
            .then((r) => setNotes(r.notes))
            .catch(fail('administrative notes'));
        break;
      default:
        break;
    }

    return () => controller.abort();
  }, [
    tab,
    isSuperAdmin,
    memberId,
    pushToast,
    services,
    enrolments,
    subscriptions,
    payments,
    workouts,
    activity,
    auditLogs,
    notes,
  ]);

  const handleSaveProfile = async () => {
    if (!profileDraft) return;
    setSavingProfile(true);
    try {
      await updateAdminMemberProfileApi(memberId, profileDraft);
      pushToast({ tone: 'success', title: 'Member profile updated' });
      await loadMember();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Update failed',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCreateNote = async () => {
    if (noteBody.trim().length === 0) return;
    setSavingNote(true);
    try {
      await createAdminMemberNoteApi(memberId, { body: noteBody.trim(), category: noteCategory });
      setNoteBody('');
      const refreshed = await listAdminMemberNotesApi(memberId, { limit: 50 });
      setNotes(refreshed.notes);
      pushToast({ tone: 'success', title: 'Note added' });
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not add the note',
      });
    } finally {
      setSavingNote(false);
    }
  };

  const handleArchiveNote = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      await updateAdminMemberNoteApi(memberId, archiveTarget.id, { status: 'archived' });
      const refreshed = await listAdminMemberNotesApi(memberId, { limit: 50 });
      setNotes(refreshed.notes);
      pushToast({ tone: 'success', title: 'Note archived' });
      setArchiveTarget(null);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: err instanceof ApiClientError ? err.message : 'Could not archive the note',
      });
    } finally {
      setArchiving(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <AdminGuard>
        <AdminShell title="Member" subtitle="Super Admin only">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-6">
            <p className="flex items-center gap-2 font-semibold text-amber-900">
              <ShieldAlert className="h-5 w-5" />
              Restricted to Super Admin
            </p>
          </div>
        </AdminShell>
      </AdminGuard>
    );
  }

  return (
    <AdminGuard>
      <AdminShell
        title={member ? member.account.name : 'Member'}
        subtitle={member ? member.account.email : 'Loading member record'}
      >
        <Link
          href="/admin/members"
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to members
        </Link>

        {loadError ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {loadError}
          </div>
        ) : null}

        <div
          role="tablist"
          aria-label="Member detail sections"
          className="mb-5 flex flex-wrap gap-1.5 border-b border-slate-200 pb-3"
        >
          {TABS.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === key
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {TAB_LABELS[key]}
            </button>
          ))}
        </div>

        {!member ? (
          <div className="h-32 animate-pulse rounded-xl bg-slate-100" />
        ) : (
          <div>
            {tab === 'overview' ? (
              <Panel title="Overview">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Field
                    label="Entitlement state"
                    value={member.entitlement.state.replace(/_/g, ' ')}
                    hint="Computed from verified subscription and account state"
                  />
                  <Field
                    label="Account status"
                    value={member.account.accountStatus.replace(/_/g, ' ')}
                  />
                  <Field
                    label="Email verified"
                    value={member.verification.emailVerified ? 'Yes' : 'No'}
                    hint={formatDateTime(member.verification.emailVerifiedAt)}
                  />
                  <Field
                    label="Subscription"
                    value={member.membership.current?.status ?? 'none'}
                    hint={member.membership.current?.planName ?? 'No plan purchased'}
                  />
                  <Field
                    label="Trial"
                    value={member.membership.trialUsed ? 'Used' : 'Not used'}
                    hint={
                      member.membership.trialEndsAt
                        ? `Ends ${formatDateTime(member.membership.trialEndsAt)}`
                        : undefined
                    }
                  />
                  <Field
                    label="Programme enrolments"
                    value={`${member.programs.activeCount} active`}
                    hint={`${member.programs.totalCount} total · max ${member.programs.maxActiveAllowed} active`}
                  />
                  <Field
                    label="Captured payments"
                    value={formatPaise(member.payments.capturedAmountPaise)}
                    hint={`${member.payments.capturedCount} captured · ${member.payments.failedCount} failed`}
                  />
                  <Field
                    label="Manual workouts"
                    value={String(member.workouts.manualCount)}
                    hint="Self-reported entries only"
                  />
                  <Field
                    label="Programme sessions"
                    value={String(member.workouts.programSessionCount)}
                    hint="Server-recorded completions only"
                  />
                </div>
                <UntrackedNote>
                  Registered is not enrolled, enrolled is not purchased, and an entitlement is not a
                  recorded visit. Each figure above reports exactly one of those concepts.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'profile' && profileDraft ? (
              <Panel title="Personal profile">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                      Name
                    </span>
                    <input
                      type="text"
                      value={profileDraft.name}
                      onChange={(e) => setProfileDraft({ ...profileDraft, name: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                      Fitness level
                    </span>
                    <select
                      value={profileDraft.fitnessLevel}
                      onChange={(e) =>
                        setProfileDraft({
                          ...profileDraft,
                          fitnessLevel: e.target.value as FitnessLevel,
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    >
                      <option value="Beginner">Beginner</option>
                      <option value="Intermediate">Intermediate</option>
                      <option value="Advanced">Advanced</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                      Preferred environment
                    </span>
                    <select
                      value={profileDraft.preferredEnvironment}
                      onChange={(e) =>
                        setProfileDraft({
                          ...profileDraft,
                          preferredEnvironment: e.target.value as PreferredEnvironment,
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    >
                      <option value="Gym">Gym</option>
                      <option value="Home">Home</option>
                      <option value="Hybrid">Hybrid</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                      Weekly goal sessions
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={7}
                      value={profileDraft.weeklyGoalSessions}
                      onChange={(e) =>
                        setProfileDraft({
                          ...profileDraft,
                          weeklyGoalSessions: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveProfile()}
                  disabled={savingProfile}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {savingProfile ? 'Saving…' : 'Save profile'}
                </button>
                <UntrackedNote>
                  Email address, role, account status and email verification cannot be changed here.
                  The API rejects those fields on this endpoint so an administrative edit can never
                  grant privilege or verify an address on a member&apos;s behalf.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'registration' ? (
              <Panel title="Registration & verification">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <Field
                    label="Registered"
                    value={formatDateTime(member.verification.registeredAt)}
                  />
                  <Field
                    label="Email verified"
                    value={member.verification.emailVerified ? 'Yes' : 'No'}
                    hint={formatDateTime(member.verification.emailVerifiedAt)}
                  />
                  <Field
                    label="Account status"
                    value={member.verification.accountStatus.replace(/_/g, ' ')}
                  />
                  <Field
                    label="Registration source"
                    value="Not tracked"
                    hint="No field records how this member arrived"
                  />
                  <Field label="Deleted at" value={formatDateTime(member.verification.deletedAt)} />
                </div>
                <UntrackedNote>
                  Verification tokens and password hashes are never returned by this API and are
                  therefore not displayed.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'services' ? (
              <Panel title="Services & purchases">
                {!services ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <>
                    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                      <table className="min-w-full divide-y divide-slate-200 text-sm">
                        <thead className="bg-slate-50 text-left text-[11px] tracking-wide text-slate-500 uppercase">
                          <tr>
                            <th className="px-4 py-3">Service</th>
                            <th className="px-4 py-3">Kind</th>
                            <th className="px-4 py-3">Stage</th>
                            <th className="px-4 py-3">Amount</th>
                            <th className="px-4 py-3">When</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {services.services.length === 0 ? (
                            <EmptyRow colSpan={5} label="No recorded services or purchases." />
                          ) : (
                            services.services.map((s) => (
                              <tr key={`${s.kind}-${s.referenceId}`}>
                                <td className="px-4 py-3 text-slate-900">{s.title}</td>
                                <td className="px-4 py-3 text-slate-600">
                                  {s.kind.replace(/_/g, ' ')}
                                </td>
                                <td className="px-4 py-3">
                                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                                    {s.stage}
                                  </span>
                                  {s.note ? (
                                    <p className="mt-1 text-xs text-slate-500">{s.note}</p>
                                  ) : null}
                                </td>
                                <td className="px-4 py-3 text-slate-700">
                                  {formatPaise(s.amountPaise)}
                                </td>
                                <td className="px-4 py-3 text-slate-600">
                                  {formatDateTime(s.occurredAt)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                    {services.untrackedConcepts.length > 0 ? (
                      <UntrackedNote>
                        Not tracked by this schema, so never shown as a service:{' '}
                        {services.untrackedConcepts.map((c) => c.replace(/_/g, ' ')).join(', ')}.
                      </UntrackedNote>
                    ) : null}
                  </>
                )}
              </Panel>
            ) : null}

            {tab === 'enrolments' ? (
              <Panel title="Programme enrolments">
                {!enrolments ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                    <table className="min-w-full divide-y divide-slate-200 text-sm">
                      <thead className="bg-slate-50 text-left text-[11px] tracking-wide text-slate-500 uppercase">
                        <tr>
                          <th className="px-4 py-3">Programme</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3">Progress</th>
                          <th className="px-4 py-3">Started</th>
                          <th className="px-4 py-3">Last session</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {enrolments.length === 0 ? (
                          <EmptyRow colSpan={5} label="This member has never enrolled." />
                        ) : (
                          enrolments.map((e) => (
                            <tr key={e.id}>
                              <td className="px-4 py-3">
                                <p className="text-slate-900">{e.programTitle}</p>
                                <p className="text-xs text-slate-500">
                                  {e.programLevel} · {e.programEnvironment} · {e.accessTier}
                                </p>
                              </td>
                              <td className="px-4 py-3 text-slate-600">{e.status}</td>
                              <td className="px-4 py-3 text-slate-700">
                                {e.completedCount}/{e.totalSessions} ({e.completionPercent}%)
                              </td>
                              <td className="px-4 py-3 text-slate-600">
                                {formatDateTime(e.startedAt)}
                              </td>
                              <td className="px-4 py-3 text-slate-600">
                                {formatDateTime(e.lastSessionCompletedAt)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            ) : null}

            {tab === 'nutrition' ? (
              <Panel title="Nutrition access">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field
                    label="Entitled guides"
                    value={String(member.nutrition.entitledGuideCount)}
                    hint="What the member may open"
                  />
                  <Field label="Free guides" value={String(member.nutrition.freeGuideCount)} />
                  <Field
                    label="Protected guides"
                    value={String(member.nutrition.protectedGuideCount)}
                  />
                  <Field
                    label="Can open protected"
                    value={member.nutrition.canAccessProtected ? 'Yes' : 'No'}
                  />
                </div>
                <UntrackedNote>
                  These figures describe entitlement only. Per-guide reads are not recorded
                  anywhere, so this page cannot and does not claim that the member read any guide.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'membership' ? (
              <Panel title="Subscription & membership">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field
                    label="Current status"
                    value={member.membership.current?.status ?? 'none'}
                  />
                  <Field label="Plan" value={member.membership.current?.planName ?? '—'} />
                  <Field
                    label="Period ends"
                    value={formatDateTime(member.membership.current?.currentPeriodEnd ?? null)}
                  />
                  <Field
                    label="Trial"
                    value={member.membership.trialUsed ? 'Used' : 'Not used'}
                    hint={formatDateTime(member.membership.trialEndsAt)}
                  />
                </div>
                {!subscriptions ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                    <table className="min-w-full divide-y divide-slate-200 text-sm">
                      <thead className="bg-slate-50 text-left text-[11px] tracking-wide text-slate-500 uppercase">
                        <tr>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3">Kind</th>
                          <th className="px-4 py-3">Plan</th>
                          <th className="px-4 py-3">Amount</th>
                          <th className="px-4 py-3">Period</th>
                          <th className="px-4 py-3">Created</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {subscriptions.length === 0 ? (
                          <EmptyRow colSpan={6} label="No subscription records." />
                        ) : (
                          subscriptions.map((s) => (
                            <tr key={s.id}>
                              <td className="px-4 py-3 text-slate-900">{s.status}</td>
                              <td className="px-4 py-3 text-slate-600">
                                {s.kind.replace(/_/g, ' ')}
                              </td>
                              <td className="px-4 py-3 text-slate-600">{s.planName ?? '—'}</td>
                              <td className="px-4 py-3 text-slate-700">
                                {formatPaise(s.amountPaise)}
                              </td>
                              <td className="px-4 py-3 text-xs text-slate-600">
                                {formatDateTime(s.currentPeriodStart)} →{' '}
                                {formatDateTime(s.currentPeriodEnd)}
                              </td>
                              <td className="px-4 py-3 text-slate-600">
                                {formatDateTime(s.createdAt)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
                <UntrackedNote>
                  Subscription state is provider-authoritative. It is written only by verified
                  Razorpay responses and signed webhook events, never by an administrative edit.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'payments' ? (
              <Panel title="Payment history">
                {!payments ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                    <table className="min-w-full divide-y divide-slate-200 text-sm">
                      <thead className="bg-slate-50 text-left text-[11px] tracking-wide text-slate-500 uppercase">
                        <tr>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3">Amount</th>
                          <th className="px-4 py-3">Plan</th>
                          <th className="px-4 py-3">Signature</th>
                          <th className="px-4 py-3">Refunded</th>
                          <th className="px-4 py-3">Created</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {payments.length === 0 ? (
                          <EmptyRow colSpan={6} label="No payment records." />
                        ) : (
                          payments.map((p) => (
                            <tr key={p.id}>
                              <td className="px-4 py-3 text-slate-900">
                                {p.status}
                                {p.failureCode ? (
                                  <p className="text-xs text-rose-600">code: {p.failureCode}</p>
                                ) : null}
                              </td>
                              <td className="px-4 py-3 text-slate-700">
                                {formatPaise(p.amountPaise)}
                              </td>
                              <td className="px-4 py-3 text-slate-600">{p.planName ?? '—'}</td>
                              <td className="px-4 py-3">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                    p.signatureVerified
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-slate-200 text-slate-700'
                                  }`}
                                >
                                  {p.signatureVerified ? 'verified' : 'unverified'}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-slate-700">
                                {formatPaise(p.refundedAmountPaise)}
                              </td>
                              <td className="px-4 py-3 text-slate-600">
                                {formatDateTime(p.createdAt)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
                <UntrackedNote>
                  Card details, provider secrets and signatures are never stored or displayed. Only
                  provider identifiers, amounts and verification outcomes appear here.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'workouts' ? (
              <Panel title="Workout & progress">
                {!workouts ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Field
                        label="Manual entries"
                        value={String(workouts.summary.manualCount)}
                        hint="Self-reported; never counted as programme progress"
                      />
                      <Field
                        label="Programme sessions"
                        value={String(workouts.summary.programSessionCount)}
                        hint="Server-recorded completions"
                      />
                      <Field
                        label="Total duration"
                        value={`${workouts.summary.totalDurationMinutes} min`}
                      />
                    </div>
                    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                      <table className="min-w-full divide-y divide-slate-200 text-sm">
                        <thead className="bg-slate-50 text-left text-[11px] tracking-wide text-slate-500 uppercase">
                          <tr>
                            <th className="px-4 py-3">Workout</th>
                            <th className="px-4 py-3">Source</th>
                            <th className="px-4 py-3">Performed</th>
                            <th className="px-4 py-3">Duration</th>
                            <th className="px-4 py-3">Volume</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {workouts.workouts.length === 0 ? (
                            <EmptyRow colSpan={5} label="No workouts recorded." />
                          ) : (
                            workouts.workouts.map((w) => (
                              <tr key={w.id}>
                                <td className="px-4 py-3">
                                  <p className="text-slate-900">{w.title}</p>
                                  <p className="text-xs text-slate-500">{w.category}</p>
                                </td>
                                <td className="px-4 py-3 text-slate-600">
                                  {w.source === 'manual' ? 'manual' : 'programme session'}
                                </td>
                                <td className="px-4 py-3 text-slate-600">
                                  {formatDateTime(w.performedAt)}
                                </td>
                                <td className="px-4 py-3 text-slate-700">
                                  {w.durationMinutes} min
                                </td>
                                <td className="px-4 py-3 text-slate-700">{w.totalVolumeKg} kg</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </Panel>
            ) : null}

            {tab === 'activity' ? (
              <Panel title="Activity history">
                {!activity ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                    {activity.length === 0 ? (
                      <li className="px-4 py-6 text-center text-sm text-slate-500">
                        No recorded activity.
                      </li>
                    ) : (
                      activity.map((a) => (
                        <li key={a.id} className="px-4 py-3">
                          <p className="text-sm text-slate-900">{a.title}</p>
                          <p className="text-xs text-slate-500">
                            {a.action} · {formatDateTime(a.occurredAt)}
                          </p>
                        </li>
                      ))
                    )}
                  </ul>
                )}
                <UntrackedNote>
                  Activity is reconstructed from audit records. Page views and content reads are not
                  tracked, so they never appear here.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'security' ? (
              <Panel title="Account & security">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field
                    label="Active sessions"
                    value={String(member.security.activeSessionCount)}
                  />
                  <Field
                    label="Last login"
                    value={
                      member.security.lastLoginTracked
                        ? formatDateTime(member.security.lastLoginAt)
                        : 'Not tracked'
                    }
                  />
                  <Field label="Token version" value={String(member.security.tokenVersion)} />
                  <Field
                    label="Password changed"
                    value={formatDateTime(member.security.passwordChangedAt)}
                  />
                </div>
                {!auditLogs ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                    {auditLogs.length === 0 ? (
                      <li className="px-4 py-6 text-center text-sm text-slate-500">
                        No audit records.
                      </li>
                    ) : (
                      auditLogs.map((l) => (
                        <li key={l.id} className="flex items-baseline justify-between px-4 py-2.5">
                          <span className="text-sm text-slate-900">{l.action}</span>
                          <span className="text-xs text-slate-500">
                            {formatDateTime(l.createdAt)}
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                )}
                {isSuperAdmin ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-4">
                    <h3 className="text-sm font-semibold text-slate-900">Account controls</h3>
                    <p className="mt-1 text-xs text-slate-500">
                      Suspending an account revokes every active session immediately and invalidates
                      tokens already issued. Both actions are recorded in the audit log against your
                      account.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {member.account.accountStatus === 'suspended' ? (
                        <button
                          type="button"
                          disabled={statusBusy}
                          onClick={() => void changeStatus('active')}
                          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                        >
                          {statusBusy ? 'Working…' : 'Reactivate account'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={statusBusy || member.account.accountStatus === 'deleted'}
                          onClick={() => void changeStatus('suspended')}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                        >
                          {statusBusy ? 'Working…' : 'Suspend account'}
                        </button>
                      )}

                      {!member.account.emailVerified ? (
                        <button
                          type="button"
                          disabled={verifyBusy}
                          onClick={() => void resendVerification()}
                          className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {verifyBusy ? 'Sending…' : 'Re-send verification email'}
                        </button>
                      ) : null}
                    </div>
                    <p className="mt-3 text-xs text-slate-500">
                      There is no control here to mark an email address as verified. Only the member
                      can do that, by following the link sent to their address.
                    </p>
                  </div>
                ) : null}

                <UntrackedNote>
                  Access tokens, refresh tokens and password hashes are never returned by this API.
                </UntrackedNote>
              </Panel>
            ) : null}

            {tab === 'notes' ? (
              <Panel title="Administrative notes">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <label className="block">
                    <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">
                      New note
                    </span>
                    <textarea
                      value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)}
                      rows={3}
                      maxLength={4000}
                      className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                      placeholder="Internal note. Never visible to the member."
                    />
                  </label>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select
                      value={noteCategory}
                      onChange={(e) => setNoteCategory(e.target.value)}
                      className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
                      aria-label="Note category"
                    >
                      <option value="general">General</option>
                      <option value="support">Support</option>
                      <option value="billing">Billing</option>
                      <option value="compliance">Compliance</option>
                      <option value="retention">Retention</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleCreateNote()}
                      disabled={savingNote || noteBody.trim().length === 0}
                      className="rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {savingNote ? 'Saving…' : 'Add note'}
                    </button>
                  </div>
                </div>

                {!notes ? (
                  <div className="h-24 animate-pulse rounded-xl bg-slate-100" />
                ) : (
                  <ul className="space-y-2">
                    {notes.length === 0 ? (
                      <li className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-center text-sm text-slate-500">
                        No administrative notes.
                      </li>
                    ) : (
                      notes.map((n) => (
                        <li
                          key={n.id}
                          className="rounded-xl border border-slate-200 bg-white px-4 py-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm whitespace-pre-wrap text-slate-900">{n.body}</p>
                              <p className="mt-1 text-xs text-slate-500">
                                {n.category} · {n.authorName} ({n.authorRole}) ·{' '}
                                {formatDateTime(n.createdAt)}
                              </p>
                            </div>
                            {n.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => setArchiveTarget(n)}
                                className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Archive
                              </button>
                            ) : (
                              <span className="shrink-0 rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                                archived
                              </span>
                            )}
                          </div>
                        </li>
                      ))
                    )}
                  </ul>
                )}

                <UntrackedNote>
                  Notes are internal. They are never returned by any member-facing endpoint, and
                  archiving keeps the record rather than deleting it.
                </UntrackedNote>
              </Panel>
            ) : null}
          </div>
        )}

        <ConfirmDialog
          open={archiveTarget !== null}
          title="Archive this note?"
          description="The note stays on the record and remains visible to Super Admin, marked as archived."
          confirmLabel="Archive note"
          busy={archiving}
          onCancel={() => setArchiveTarget(null)}
          onConfirm={() => void handleArchiveNote()}
        />
      </AdminShell>
    </AdminGuard>
  );
}
