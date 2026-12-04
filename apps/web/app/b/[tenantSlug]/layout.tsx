import type { ReactNode } from 'react';

/** Public portal shell: mobile-first and light — most visitors come from a WhatsApp link (§11.2). */
export default function PortalLayout({ children }: { children: ReactNode }) {
  return <div className="mx-auto min-h-dvh max-w-md px-4 py-6">{children}</div>;
}
