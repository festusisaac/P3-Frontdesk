import { cva, type VariantProps } from 'class-variance-authority';
import Link from 'next/link';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** Button variants from the brand rules: Deep Green primary, red only for destructive actions. */
export const buttonVariants = cva(
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius-control)] px-4 text-base font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-[18px] [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-deep text-white hover:bg-[#243904]',
        outline: 'border-[1.5px] border-ink bg-transparent text-ink hover:bg-ink/5',
        secondary: 'border border-line bg-card text-ink hover:bg-stone',
        ghost: 'text-ink hover:bg-ink/5',
        destructive: 'bg-danger text-white hover:bg-[#6f2114]',
        'destructive-outline': 'border-[1.5px] border-danger bg-transparent text-danger hover:bg-danger-tint',
        link: 'min-h-0 px-0 text-deep underline-offset-4 hover:underline',
        'on-dark': 'border border-night-line bg-night text-white hover:bg-[#262626]',
      },
      size: {
        default: '',
        sm: 'min-h-11 px-3',
        icon: 'size-11 px-0',
        lg: 'min-h-12 px-5',
      },
      block: { true: 'w-full' },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

type Variants = VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, block, type = 'button', ...props }: ComponentProps<'button'> & Variants) {
  return <button type={type} className={cn(buttonVariants({ variant, size, block }), className)} {...props} />;
}

export function ButtonLink({ className, variant, size, block, ...props }: ComponentProps<typeof Link> & Variants) {
  return <Link className={cn(buttonVariants({ variant, size, block }), className)} {...props} />;
}
