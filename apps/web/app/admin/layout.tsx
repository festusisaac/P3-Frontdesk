'use client';
import type { ReactNode } from 'react';
import { AdminShell } from '@/components/admin-shell';
import { Guard } from '@/components/guard';

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <Guard need="platform">{(s) => <AdminShell session={s}>{children}</AdminShell>}</Guard>;
}
