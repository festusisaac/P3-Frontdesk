import type { ReactNode } from 'react';
import { Logo } from '@/components/brand';

/** Customer pages: mobile-first, one column. Most visitors arrive from a WhatsApp link. */
export default function PortalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-5 pb-8">
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
      <footer className="mt-10 flex items-center justify-center gap-3 text-sm text-ink-soft">
        <span>Powered by</span>
        <Logo width={80} />
      </footer>
    </div>
  );
}
