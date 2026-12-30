'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Save } from 'lucide-react';
import {
  ListField,
  RemoveButton,
  RepeatableSection,
  SelectField,
  TextAreaField,
  TextField,
} from '@/components/admin/ContentEditorFields';
import { useToast } from '@/components/ui/ToastProvider';
import {
  createAdminProgramApi,
  updateAdminProgramApi,
  type AdminProgramInput,
  type AdminProgramSessionInput,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';

const LEVELS = ['Beginner', 'Intermediate', 'Advanced'] as const;
const ENVIRONMENTS = ['Gym', 'Home', 'Hybrid'] as const;
const ACCESS_TIERS = ['free', 'trial_or_paid', 'paid_only'] as const;

export function emptyProgram(): AdminProgramInput {
  return {
    slug: '',
    title: '',
    summary: '',
    category: '',
    tags: [],
    level: 'Beginner',
    environment: 'Gym',
    durationWeeks: 4,
    sessionsPerWeek: 3,
    sessionLengthMinutes: 45,
    equipment: [],
    whoItIsFor: [],
    highlights: [],
    safetyNote: '',
    weeklyStructure: [],
    sessions: [],
    accessTier: 'free',
    sortOrder: 0,
  };
}

function emptySession(): AdminProgramSessionInput {
  return {
    sessionKey: '',
    weekNumber: 1,
    orderInWeek: 1,
    title: '',
    category: '',
    estimatedMinutes: 45,
    isFreePreview: false,
    exercises: [],
  };
}

/**
 * Programme authoring form.
 *
 * It submits exactly the fields the API accepts and nothing more: `status` is
 * absent, because publishing is a separate audited action on its own endpoint.
 * The routine content itself is written by the administrator; this form never
 * supplies exercises or coaching guidance of its own.
 */
export function ProgramEditor({
  programId,
  initial,
}: {
  programId?: string;
  initial: AdminProgramInput;
}) {
  const router = useRouter();
  const { pushToast } = useToast();
  const [form, setForm] = useState<AdminProgramInput>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = (changes: Partial<AdminProgramInput>) => setForm({ ...form, ...changes });

  const handleSubmit = async () => {
    setSaving(true);
    setError(null);
    try {
      const payload: AdminProgramInput = {
        ...form,
        safetyNote:
          form.safetyNote && form.safetyNote.trim().length > 0 ? form.safetyNote : undefined,
      };
      if (programId) {
        await updateAdminProgramApi(programId, payload);
        pushToast({ tone: 'success', title: 'Programme updated' });
      } else {
        const created = await createAdminProgramApi(payload);
        pushToast({ tone: 'success', title: 'Programme created as a draft' });
        router.replace(`/admin/programs/${created.program._id}`);
        return;
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not save the programme.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {error ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {error}
        </div>
      ) : null}

      <section className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
        <TextField
          label="Slug"
          value={form.slug}
          required
          onChange={(v) => patch({ slug: v })}
          hint="Lowercase words separated by hyphens; used in the public URL"
        />
        <TextField
          label="Title"
          value={form.title}
          required
          onChange={(v) => patch({ title: v })}
        />
        <div className="sm:col-span-2">
          <TextAreaField
            label="Summary"
            value={form.summary}
            onChange={(v) => patch({ summary: v })}
            hint="Shown in the public catalogue"
          />
        </div>
        <TextField
          label="Category"
          value={form.category}
          required
          onChange={(v) => patch({ category: v })}
        />
        <SelectField
          label="Level"
          value={form.level}
          options={LEVELS}
          onChange={(v) => patch({ level: v })}
        />
        <SelectField
          label="Environment"
          value={form.environment}
          options={ENVIRONMENTS}
          onChange={(v) => patch({ environment: v })}
        />
        <SelectField
          label="Access tier"
          value={form.accessTier}
          options={ACCESS_TIERS}
          onChange={(v) => patch({ accessTier: v })}
        />
        <TextField
          label="Duration (weeks)"
          type="number"
          min={1}
          max={104}
          value={form.durationWeeks}
          onChange={(v) => patch({ durationWeeks: Number(v) })}
        />
        <TextField
          label="Sessions per week"
          type="number"
          min={1}
          max={14}
          value={form.sessionsPerWeek}
          onChange={(v) => patch({ sessionsPerWeek: Number(v) })}
        />
        <TextField
          label="Session length (minutes)"
          type="number"
          min={5}
          max={600}
          value={form.sessionLengthMinutes}
          onChange={(v) => patch({ sessionLengthMinutes: Number(v) })}
        />
        <TextField
          label="Sort order"
          type="number"
          min={0}
          max={10000}
          value={form.sortOrder}
          onChange={(v) => patch({ sortOrder: Number(v) })}
        />
        <ListField label="Tags" values={form.tags} onChange={(v) => patch({ tags: v })} />
        <ListField
          label="Equipment"
          values={form.equipment}
          onChange={(v) => patch({ equipment: v })}
        />
        <ListField
          label="Who it is for"
          values={form.whoItIsFor}
          onChange={(v) => patch({ whoItIsFor: v })}
        />
        <ListField
          label="Highlights"
          values={form.highlights}
          onChange={(v) => patch({ highlights: v })}
        />
        <div className="sm:col-span-2">
          <TextAreaField
            label="Safety note"
            value={form.safetyNote ?? ''}
            rows={2}
            onChange={(v) => patch({ safetyNote: v })}
          />
        </div>
      </section>

      <RepeatableSection
        title="Weekly structure"
        description="One entry per week of the programme."
        addLabel="Add week"
        onAdd={() =>
          patch({
            weeklyStructure: [
              ...form.weeklyStructure,
              { weekNumber: form.weeklyStructure.length + 1, theme: '', summary: '' },
            ],
          })
        }
      >
        {form.weeklyStructure.map((w, idx) => (
          <div
            key={idx}
            className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-4"
          >
            <TextField
              label="Week"
              type="number"
              min={1}
              value={w.weekNumber}
              onChange={(v) => {
                const next = [...form.weeklyStructure];
                next[idx] = { ...w, weekNumber: Number(v) };
                patch({ weeklyStructure: next });
              }}
            />
            <TextField
              label="Theme"
              value={w.theme}
              onChange={(v) => {
                const next = [...form.weeklyStructure];
                next[idx] = { ...w, theme: v };
                patch({ weeklyStructure: next });
              }}
            />
            <TextField
              label="Summary"
              value={w.summary}
              onChange={(v) => {
                const next = [...form.weeklyStructure];
                next[idx] = { ...w, summary: v };
                patch({ weeklyStructure: next });
              }}
            />
            <div className="flex items-end">
              <RemoveButton
                label="Remove week"
                onClick={() =>
                  patch({ weeklyStructure: form.weeklyStructure.filter((_, i) => i !== idx) })
                }
              />
            </div>
          </div>
        ))}
      </RepeatableSection>

      <RepeatableSection
        title="Sessions"
        description="A programme needs at least one session before it can be published."
        addLabel="Add session"
        onAdd={() => patch({ sessions: [...form.sessions, emptySession()] })}
      >
        {form.sessions.map((s, idx) => {
          const updateSession = (changes: Partial<AdminProgramSessionInput>) => {
            const next = [...form.sessions];
            next[idx] = { ...s, ...changes };
            patch({ sessions: next });
          };
          return (
            <div key={idx} className="rounded-lg border border-slate-200 p-3">
              <div className="grid gap-2 sm:grid-cols-3">
                <TextField
                  label="Session key"
                  value={s.sessionKey}
                  required
                  hint="URL-safe and unique within the programme"
                  onChange={(v) => updateSession({ sessionKey: v })}
                />
                <TextField
                  label="Title"
                  value={s.title}
                  onChange={(v) => updateSession({ title: v })}
                />
                <TextField
                  label="Category"
                  value={s.category}
                  onChange={(v) => updateSession({ category: v })}
                />
                <TextField
                  label="Week"
                  type="number"
                  min={1}
                  value={s.weekNumber}
                  onChange={(v) => updateSession({ weekNumber: Number(v) })}
                />
                <TextField
                  label="Order in week"
                  type="number"
                  min={1}
                  value={s.orderInWeek}
                  onChange={(v) => updateSession({ orderInWeek: Number(v) })}
                />
                <TextField
                  label="Estimated minutes"
                  type="number"
                  min={1}
                  value={s.estimatedMinutes}
                  onChange={(v) => updateSession({ estimatedMinutes: Number(v) })}
                />
              </div>

              <label className="mt-2 flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={s.isFreePreview}
                  onChange={(e) => updateSession({ isFreePreview: e.target.checked })}
                />
                Free preview session
              </label>

              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                    Exercises
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      updateSession({
                        exercises: [
                          ...s.exercises,
                          { name: '', sets: '', reps: '', restSeconds: 60, coachingCue: '' },
                        ],
                      })
                    }
                    className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Add exercise
                  </button>
                </div>
                {s.exercises.map((ex, exIdx) => (
                  <div
                    key={exIdx}
                    className="grid gap-2 rounded-lg bg-slate-50 p-2.5 sm:grid-cols-5"
                  >
                    <TextField
                      label="Name"
                      value={ex.name}
                      onChange={(v) => {
                        const next = [...s.exercises];
                        next[exIdx] = { ...ex, name: v };
                        updateSession({ exercises: next });
                      }}
                    />
                    <TextField
                      label="Sets"
                      value={ex.sets}
                      onChange={(v) => {
                        const next = [...s.exercises];
                        next[exIdx] = { ...ex, sets: v };
                        updateSession({ exercises: next });
                      }}
                    />
                    <TextField
                      label="Reps"
                      value={ex.reps}
                      onChange={(v) => {
                        const next = [...s.exercises];
                        next[exIdx] = { ...ex, reps: v };
                        updateSession({ exercises: next });
                      }}
                    />
                    <TextField
                      label="Rest (s)"
                      type="number"
                      min={0}
                      value={ex.restSeconds}
                      onChange={(v) => {
                        const next = [...s.exercises];
                        next[exIdx] = { ...ex, restSeconds: Number(v) };
                        updateSession({ exercises: next });
                      }}
                    />
                    <div className="flex items-end">
                      <RemoveButton
                        label="Remove"
                        onClick={() =>
                          updateSession({ exercises: s.exercises.filter((_, i) => i !== exIdx) })
                        }
                      />
                    </div>
                    <div className="sm:col-span-5">
                      <TextField
                        label="Coaching cue"
                        value={ex.coachingCue ?? ''}
                        onChange={(v) => {
                          const next = [...s.exercises];
                          next[exIdx] = { ...ex, coachingCue: v };
                          updateSession({ exercises: next });
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-3">
                <RemoveButton
                  label="Remove session"
                  onClick={() => patch({ sessions: form.sessions.filter((_, i) => i !== idx) })}
                />
              </div>
            </div>
          );
        })}
      </RepeatableSection>

      <button
        type="button"
        onClick={() => void handleSubmit()}
        disabled={saving}
        className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
      >
        <Save className="h-4 w-4" />
        {saving ? 'Saving…' : programId ? 'Save changes' : 'Create draft'}
      </button>
      {!programId ? (
        <p className="text-xs text-slate-500">
          New programmes are created as drafts. Publish them from the programme list once the
          content is complete.
        </p>
      ) : null}
    </div>
  );
}
