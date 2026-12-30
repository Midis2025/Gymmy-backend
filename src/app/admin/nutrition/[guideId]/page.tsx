'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { NutritionGuideEditor } from '@/components/admin/NutritionGuideEditor';
import { getAdminNutritionGuideApi, type AdminNutritionGuideRecord } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { useAuth } from '@/lib/auth/AuthProvider';

export default function EditAdminNutritionGuidePage() {
  const params = useParams<{ guideId: string }>();
  const guideId = typeof params.guideId === 'string' ? params.guideId : '';
  const { user: actor } = useAuth();
  const [guide, setGuide] = useState<AdminNutritionGuideRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!guideId) return;
    const controller = new AbortController();
    void getAdminNutritionGuideApi(guideId, controller.signal)
      .then((res) => setGuide(res.guide))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Could not load this guide.');
      });
    return () => controller.abort();
  }, [guideId]);

  return (
    <AdminGuard>
      <AdminShell
        title={guide ? guide.title : 'Nutrition guide'}
        subtitle={guide ? `${guide.status} · /${guide.slug}` : 'Loading guide'}
      >
        <Link
          href="/admin/nutrition"
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to nutrition
        </Link>

        {error ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {error}
          </div>
        ) : !guide ? (
          <div className="h-32 animate-pulse rounded-xl bg-slate-100" />
        ) : actor?.role === 'super_admin' ? (
          <NutritionGuideEditor guideId={guideId} initial={guide} />
        ) : (
          <pre className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-700">
            {JSON.stringify(guide, null, 2)}
          </pre>
        )}
      </AdminShell>
    </AdminGuard>
  );
}
