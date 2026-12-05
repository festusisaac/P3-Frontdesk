'use client';
import type { ReactNode } from 'react';
import { Guard } from '@/components/guard';
import { StaffShell } from '@/components/staff-shell';

/** Staff dashboard: a business must be selected. The TV queue display has its own full-screen layout. */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <Guard need="tenant">{(s) => <StaffShell session={s}>{children}</StaffShell>}</Guard>;
}
