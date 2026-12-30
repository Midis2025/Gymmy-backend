'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { AdminGuard } from '@/components/admin/AdminGuard';
import { AdminShell } from '@/components/admin/AdminShell';
import { ProgramEditor, emptyProgram } from '@/components/admin/ProgramEditor';
import { useAuth } from '@/lib/auth/AuthProvider';

export default function NewAdminProgramPage() {
  const { user: actor } = useAuth();

  return (
    <AdminGuard>
      <AdminShell title="New programme" subtitle="Created as a draft">
        <Link
          href="/admin/programs"
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to programmes
        </Link>

        {actor?.role === 'super_admin' ? (
          <ProgramEditor initial={emptyProgram()} />
        ) : (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-6">
            <p className="flex items-center gap-2 font-semibold text-amber-900">
              <ShieldAlert className="h-5 w-5" />
              Only a Super Admin can create catalogue content
            </p>
          </div>
        )}
      </AdminShell>
    </AdminGuard>
  );
}
