import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Our type scale has custom sizes (sm, base, display). Without this, tailwind-merge reads
// "text-display" as a colour and drops it when a colour class like "text-green" follows.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['sm', 'base', 'display'] }] } },
});

/** shadcn/ui class helper */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
