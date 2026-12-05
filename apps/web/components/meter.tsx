import { cn } from '@/lib/utils';

/** A labelled usage bar. Green below 80%, black from 80% so it stands out without using red. */
export function Meter({ label, value, pct, note }: { label: string; value: string; pct: number | null; note?: string }) {
  const p = pct == null ? 0 : Math.min(100, Math.max(0, pct));
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{label}</span>
        <span className="text-sm text-ink-soft">{value}</span>
      </div>
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(p)}
        aria-valuetext={pct == null ? 'No limit' : `${Math.round(p)}%`}
        className="block h-2.5 overflow-hidden rounded-full bg-stone"
      >
        <span className={cn('block h-full rounded-full', p >= 80 ? 'bg-ink' : 'bg-green')} style={{ width: `${pct == null ? 0 : Math.max(p, 1)}%` }} />
      </span>
      {note && <span className="text-sm text-ink-soft">{note}</span>}
    </div>
  );
}
