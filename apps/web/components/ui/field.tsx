import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

const control =
  'min-h-12 w-full rounded-[var(--radius-control)] border border-field bg-card px-3.5 text-base font-normal text-ink placeholder:text-ink-soft/80 disabled:bg-stone aria-[invalid=true]:border-danger';

export const Input = ({ className, ...p }: ComponentProps<'input'>) => <input className={cn(control, className)} {...p} />;
export const Select = ({ className, ...p }: ComponentProps<'select'>) => <select className={cn(control, 'pr-8', className)} {...p} />;
export const Textarea = ({ className, ...p }: ComponentProps<'textarea'>) => (
  <textarea className={cn(control, 'min-h-24 py-3', className)} {...p} />
);

/**
 * Label + control + hint/error. The child receives id, aria-invalid and aria-describedby through a
 * render function so every input is properly labelled.
 */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  className?: string;
  children: (a: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  const describedBy = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      {children({ id, 'aria-invalid': !!error, 'aria-describedby': describedBy })}
      {error ? (
        <span id={`${id}-err`} className="text-sm text-danger">
          {error}
        </span>
      ) : hint ? (
        <span id={`${id}-hint`} className="text-sm text-ink-soft">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/** A large, 44px+ checkbox row. */
export function Checkbox({ label, hint, className, ...p }: ComponentProps<'input'> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <label className={cn('flex min-h-11 cursor-pointer items-start gap-3 py-2', className)}>
      <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[#2F4A05]" {...p} />
      <span className="flex flex-col gap-0.5">
        <span className="text-base font-medium">{label}</span>
        {hint && <span className="text-sm text-ink-soft">{hint}</span>}
      </span>
    </label>
  );
}

/** Message shown above a form when the server rejects it. */
export function FormError({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-[var(--radius-control)] bg-danger-tint px-3.5 py-3 text-sm font-medium text-danger">
      {children}
    </p>
  );
}
