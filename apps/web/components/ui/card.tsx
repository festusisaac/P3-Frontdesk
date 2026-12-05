import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Card({ className, ...props }: ComponentProps<'section'>) {
  return <section className={cn('rounded-[var(--radius-card)] border border-line bg-card p-5 sm:p-6', className)} {...props} />;
}

/** Section heading inside a card: Oswald capitals, body size (the scale has only three sizes). */
export function CardTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('font-heading text-base font-semibold tracking-[0.04em] uppercase', className)} {...props} />;
}

export function CardHeader({ title, action, className }: { title: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('mb-4 flex flex-wrap items-center justify-between gap-3', className)}>
      {typeof title === 'string' ? <CardTitle>{title}</CardTitle> : title}
      {action}
    </div>
  );
}

/** A big-number tile (home, admin overview). */
export function StatTile({
  label,
  value,
  note,
  tone = 'plain',
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  tone?: 'plain' | 'leaf';
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-1.5 rounded-[var(--radius-card)] border p-5',
        tone === 'leaf' ? 'border-leaf-line bg-leaf' : 'border-line bg-card',
      )}
    >
      <span className={cn('text-sm font-medium', tone === 'leaf' ? 'font-semibold text-deep' : 'text-ink-soft')}>{label}</span>
      <span className={cn('font-heading text-display font-semibold', tone === 'leaf' ? 'text-deep' : 'text-green')}>{value}</span>
      {note && <span className={cn('text-sm', tone === 'leaf' ? 'text-deep' : 'text-ink-soft')}>{note}</span>}
    </div>
  );
}
