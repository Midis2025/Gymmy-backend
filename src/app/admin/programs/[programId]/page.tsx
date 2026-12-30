'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { ProgramEditor } from '@/components/admin/ProgramEditor';
import { getAdminProgramApi, type AdminProgramRecord } from '@/lib/api/admin';
import { ApiClientError } from '@/lib/api/client';
import { useAuth } from '@/lib/auth/AuthProvider';

export default function EditAdminProgramPage() {
  const params = useParams<{ programId: string }>();
  const programId = typeof params.programId === 'string' ? params.programId : '';
  const { user: actor } = useAuth();
  const [program, setProgram] = useState<AdminProgramRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!programId) return;
    const controller = new AbortController();
    void getAdminProgramApi(programId, controller.signal)
      .then((res) => setProgram(res.program))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiClientError ? err.message : 'Could not load this programme.');
      });
    return () => controller.abort();
  }, [programId]);

  return (
    <AdminGuard>
      <AdminShell
        title={program ? program.title : 'Programme'}
        subtitle={program ? `${program.status} · /${program.slug}` : 'Loading programme'}
      >
        <Link
          href="/admin/programs"
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to programmes
        </Link>

        {error ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {error}
          </div>
        ) : !program ? (
          <div className="h-32 animate-pulse rounded-xl bg-slate-100" />
        ) : actor?.role === 'super_admin' ? (
          <ProgramEditor programId={programId} initial={program} />
        ) : (
          <pre className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-700">
            {JSON.stringify(program, null, 2)}
          </pre>
        )}
      </AdminShell>
    </AdminGuard>
  );
}
