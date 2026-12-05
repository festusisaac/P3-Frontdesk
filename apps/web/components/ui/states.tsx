import { AlertTriangle, Loader2, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from './button';

export function Loading({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn('flex items-center gap-3 py-8 text-ink-soft', className)}>
      <Loader2 className="size-5 animate-spin" strokeWidth={2} aria-hidden />
      <span className="text-base">{label}</span>
    </div>
  );
}

/** Grey placeholder blocks while a list loads. */
export function Skeleton({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn('flex flex-col gap-3', className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-12 animate-pulse rounded-[var(--radius-control)] bg-stone" />
      ))}
    </div>
  );
}

export function Empty({
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-start gap-2 py-8', className)}>
      {Icon && <Icon className="size-6 text-green" strokeWidth={2} aria-hidden />}
      <p className="text-base font-semibold">{title}</p>
      {children && <p className="max-w-prose text-base text-ink-soft">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry, className }: { error: unknown; retry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn('flex flex-col items-start gap-3 py-6', className)}>
      <div className="flex items-center gap-2 text-danger">
        <AlertTriangle className="size-5" strokeWidth={2} aria-hidden />
        <span className="text-base font-semibold">We couldn’t load this.</span>
      </div>
      <p className="text-base text-ink-soft">{errorMessage(error)}</p>
      {retry && (
        <Button variant="secondary" onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}
