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
  createAdminNutritionGuideApi,
  updateAdminNutritionGuideApi,
  type AdminNutritionGuideInput,
} from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';

// Mirrors NUTRITION_CATEGORIES in the nutrition guide model.
const CATEGORIES = [
  'Balanced Meal Guides',
  'Vegetarian Ideas',
  'Non-Vegetarian Ideas',
  'Nutrition Education',
  'Healthy Habits',
  'Hydration Guidance',
] as const;
const ACCESS_TIERS = ['free', 'trial_or_paid', 'paid_only'] as const;

export function emptyNutritionGuide(): AdminNutritionGuideInput {
  return {
    slug: '',
    title: '',
    category: 'Balanced Meal Guides',
    readTimeMinutes: 5,
    summary: '',
    keyTakeaways: [],
    exampleMeals: [],
    guidancePoints: [],
    disclaimer: '',
    accessTier: 'free',
    sortOrder: 0,
  };
}

/**
 * Nutrition guide authoring form.
 *
 * As with programmes, the guidance itself is written by the administrator. The
 * form stores what is entered and never supplies nutritional recommendations.
 */
export function NutritionGuideEditor({
  guideId,
  initial,
}: {
  guideId?: string;
  initial: AdminNutritionGuideInput;
}) {
  const router = useRouter();
  const { pushToast } = useToast();
  const [form, setForm] = useState<AdminNutritionGuideInput>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = (changes: Partial<AdminNutritionGuideInput>) => setForm({ ...form, ...changes });

  const handleSubmit = async () => {
    setSaving(true);
    setError(null);
    try {
      const payload: AdminNutritionGuideInput = {
        ...form,
        disclaimer:
          form.disclaimer && form.disclaimer.trim().length > 0 ? form.disclaimer : undefined,
      };
      if (guideId) {
        await updateAdminNutritionGuideApi(guideId, payload);
        pushToast({ tone: 'success', title: 'Nutrition guide updated' });
      } else {
        const created = await createAdminNutritionGuideApi(payload);
        pushToast({ tone: 'success', title: 'Nutrition guide created as a draft' });
        router.replace(`/admin/nutrition/${created.guide._id}`);
        return;
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not save the guide.');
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
          hint="Lowercase words separated by hyphens"
        />
        <TextField
          label="Title"
          value={form.title}
          required
          onChange={(v) => patch({ title: v })}
        />
        <SelectField
          label="Category"
          value={form.category as (typeof CATEGORIES)[number]}
          options={CATEGORIES}
          onChange={(v) => patch({ category: v })}
        />
        <SelectField
          label="Access tier"
          value={form.accessTier}
          options={ACCESS_TIERS}
          onChange={(v) => patch({ accessTier: v })}
        />
        <TextField
          label="Read time (minutes)"
          type="number"
          min={1}
          max={120}
          value={form.readTimeMinutes}
          onChange={(v) => patch({ readTimeMinutes: Number(v) })}
        />
        <TextField
          label="Sort order"
          type="number"
          min={0}
          max={10000}
          value={form.sortOrder}
          onChange={(v) => patch({ sortOrder: Number(v) })}
        />
        <div className="sm:col-span-2">
          <TextAreaField
            label="Summary"
            value={form.summary}
            onChange={(v) => patch({ summary: v })}
          />
        </div>
        <ListField
          label="Key takeaways"
          values={form.keyTakeaways}
          onChange={(v) => patch({ keyTakeaways: v })}
        />
        <ListField
          label="Guidance points"
          values={form.guidancePoints}
          onChange={(v) => patch({ guidancePoints: v })}
        />
        <div className="sm:col-span-2">
          <TextAreaField
            label="Disclaimer"
            value={form.disclaimer ?? ''}
            rows={2}
            onChange={(v) => patch({ disclaimer: v })}
          />
        </div>
      </section>

      <RepeatableSection
        title="Example meals"
        addLabel="Add meal"
        onAdd={() =>
          patch({
            exampleMeals: [...form.exampleMeals, { mealTime: '', title: '', description: '' }],
          })
        }
      >
        {form.exampleMeals.map((m, idx) => (
          <div
            key={idx}
            className="grid gap-2 rounded-lg border border-slate-200 p-3 sm:grid-cols-4"
          >
            <TextField
              label="Meal time"
              value={m.mealTime}
              onChange={(v) => {
                const next = [...form.exampleMeals];
                next[idx] = { ...m, mealTime: v };
                patch({ exampleMeals: next });
              }}
            />
            <TextField
              label="Title"
              value={m.title}
              onChange={(v) => {
                const next = [...form.exampleMeals];
                next[idx] = { ...m, title: v };
                patch({ exampleMeals: next });
              }}
            />
            <TextField
              label="Description"
              value={m.description}
              onChange={(v) => {
                const next = [...form.exampleMeals];
                next[idx] = { ...m, description: v };
                patch({ exampleMeals: next });
              }}
            />
            <div className="flex items-end">
              <RemoveButton
                label="Remove meal"
                onClick={() =>
                  patch({ exampleMeals: form.exampleMeals.filter((_, i) => i !== idx) })
                }
              />
            </div>
          </div>
        ))}
      </RepeatableSection>

      <button
        type="button"
        onClick={() => void handleSubmit()}
        disabled={saving}
        className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
      >
        <Save className="h-4 w-4" />
        {saving ? 'Saving…' : guideId ? 'Save changes' : 'Create draft'}
      </button>
    </div>
  );
}
