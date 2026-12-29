import React from 'react';
import { Dumbbell } from 'lucide-react';

export function GymmyLogo({ subtitle = 'Admin Console' }: { subtitle?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
        <Dumbbell className="h-5 w-5" />
      </div>
      <div className="leading-tight">
        <span className="block text-base font-bold tracking-tight text-slate-900">Gymmy</span>
        <span className="block text-[11px] font-medium text-slate-500">{subtitle}</span>
      </div>
    </div>
  );
}
