'use client';
import type { WeeklyHours } from '@p3/shared';
import { WEEKDAY_LABEL, WEEKDAYS, type Weekday } from '@/lib/types';
import { Input } from './ui/field';

/** Checks one window per day: both times set and closing after opening. */
export function hoursProblem(h: WeeklyHours): string | null {
  for (const d of WEEKDAYS) {
    for (const w of h[d] ?? []) {
      if (!w.open || !w.close) return `Set both times for ${WEEKDAY_LABEL[d]}.`;
      if (w.close <= w.open) return `${WEEKDAY_LABEL[d]}: closing time must be after opening time.`;
    }
  }
  return null;
}

/**
 * A week of opening hours: a checkbox per day and one open/close window. Extra windows saved
 * through the API are kept as they are.
 */
export function HoursEditor({
  value,
  onChange,
  defaultWindow = { open: '09:00', close: '18:00' },
  disabled,
}: {
  value: WeeklyHours;
  onChange: (v: WeeklyHours) => void;
  defaultWindow?: { open: string; close: string };
  disabled?: boolean;
}) {
  const set = (d: Weekday, windows: { open: string; close: string }[]) => onChange({ ...value, [d]: windows });
  return (
    <fieldset className="flex flex-col divide-y divide-line-soft" disabled={disabled}>
      <legend className="sr-only">Opening hours</legend>
      {WEEKDAYS.map((d) => {
        const windows = value[d] ?? [];
        const open = windows.length > 0;
        const first = windows[0] ?? defaultWindow;
        return (
          <div key={d} className="grid grid-cols-[minmax(0,1fr)] items-center gap-2 py-2 sm:grid-cols-[180px_minmax(0,1fr)]">
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="size-5 accent-[#2F4A05]"
                checked={open}
                onChange={(e) => set(d, e.target.checked ? [defaultWindow] : [])}
              />
              <span className="text-base font-medium">{WEEKDAY_LABEL[d]}</span>
            </label>
            {open ? (
              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor={`${d}-open`}>
                  {WEEKDAY_LABEL[d]} opening time
                </label>
                <Input
                  id={`${d}-open`}
                  type="time"
                  className="w-36"
                  value={first.open}
                  onChange={(e) => set(d, [{ ...first, open: e.target.value }, ...windows.slice(1)])}
                />
                <span className="text-base text-ink-soft">to</span>
                <label className="sr-only" htmlFor={`${d}-close`}>
                  {WEEKDAY_LABEL[d]} closing time
                </label>
                <Input
                  id={`${d}-close`}
                  type="time"
                  className="w-36"
                  value={first.close}
                  onChange={(e) => set(d, [{ ...first, close: e.target.value }, ...windows.slice(1)])}
                />
                {windows.length > 1 && <span className="text-sm text-ink-soft">+ {windows.length - 1} more</span>}
              </div>
            ) : (
              <span className="text-base text-ink-soft">Closed</span>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}
