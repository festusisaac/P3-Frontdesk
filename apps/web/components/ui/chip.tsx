import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type ChipTone = 'good' | 'dark' | 'neutral' | 'bad' | 'outline';

const TONES: Record<ChipTone, string> = {
  good: 'bg-leaf text-deep',
  dark: 'bg-ink text-white',
  neutral: 'bg-stone text-stone-ink',
  bad: 'bg-danger-tint text-danger',
  outline: 'border border-field text-ink',
};

export function Chip({ tone = 'neutral', children, className }: { tone?: ChipTone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2.5 py-1 text-sm leading-none font-semibold whitespace-nowrap', TONES[tone], className)}>
      {children}
    </span>
  );
}

const BOOKING: Record<string, [string, ChipTone]> = {
  CONFIRMED: ['Confirmed', 'good'],
  CHECKED_IN: ['Checked in', 'dark'],
  COMPLETED: ['Completed', 'neutral'],
  CANCELLED: ['Cancelled', 'outline'],
  NO_SHOW: ['No-show', 'bad'],
};
export function BookingChip({ status }: { status: string }) {
  const [label, tone] = BOOKING[status] ?? [status, 'neutral'];
  return <Chip tone={tone}>{label}</Chip>;
}

const TENANT: Record<string, [string, ChipTone]> = {
  active: ['Active', 'good'],
  onboarding: ['Setting up', 'neutral'],
  suspended: ['Suspended', 'dark'],
};
export function TenantChip({ status }: { status: string }) {
  const [label, tone] = TENANT[status] ?? [status, 'neutral'];
  return <Chip tone={tone}>{label}</Chip>;
}

const TEMPLATE: Record<string, [string, ChipTone]> = {
  APPROVED: ['Approved', 'good'],
  PENDING: ['Waiting for Meta', 'neutral'],
  IN_APPEAL: ['In appeal', 'neutral'],
  REJECTED: ['Rejected', 'bad'],
  PAUSED: ['Paused', 'bad'],
  DISABLED: ['Disabled', 'bad'],
  NOT_SUBMITTED: ['Not sent yet', 'outline'],
};
export function TemplateChip({ status }: { status: string | null | undefined }) {
  const [label, tone] = TEMPLATE[status ?? 'NOT_SUBMITTED'] ?? [status ?? 'Unknown', 'neutral'];
  return <Chip tone={tone}>{label}</Chip>;
}
