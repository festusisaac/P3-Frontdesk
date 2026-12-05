import Image from 'next/image';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The official P3 Consulting logo files, never redrawn or recoloured.
 * "dark" is the white-lettered version for black and deep-green backgrounds.
 */
export function Logo({ on = 'light', width = 80, className }: { on?: 'light' | 'dark'; width?: number; className?: string }) {
  const w = Math.max(80, width);
  return (
    <Image
      src={on === 'dark' ? '/brand/p3-logo-dark-bg.png' : '/brand/p3-logo.png'}
      alt="P3 Consulting"
      width={w}
      height={Math.round((w * 195) / 240)}
      priority
      className={cn('block h-auto', className)}
      style={{ width: w }}
    />
  );
}

/** The brand's slanted green bar (skewX -20deg). Two per screen at most. */
export function Slant({ className }: { className?: string }) {
  return <span aria-hidden className={cn('slant h-2.5 w-7', className)} />;
}

/** Page heading: an optional overline, an Oswald capitals title, and actions on the right. */
export function PageHeader({
  overline,
  title,
  description,
  actions,
  className,
}: {
  overline?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn('flex flex-wrap items-end justify-between gap-4', className)}>
      <div className="flex min-w-0 flex-col gap-1.5">
        {overline && <span className="text-sm font-semibold tracking-[0.08em] text-deep uppercase">{overline}</span>}
        <h1 className="font-heading text-display font-bold tracking-[0.01em] uppercase">{title}</h1>
        {description && <p className="max-w-prose text-base text-ink-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-3">{actions}</div>}
    </header>
  );
}
