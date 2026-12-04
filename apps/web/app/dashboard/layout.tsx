import Link from 'next/link';
import type { ReactNode } from 'react';
import { Providers } from '../providers';
import { DASHBOARD_NAV } from './nav';

export const metadata = { title: 'Dashboard' };

/** Staff dashboard shell — laptop / tablet at the front desk (§11.1). */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Providers>
      <div className="flex min-h-dvh">
        <aside className="hidden w-56 shrink-0 border-r bg-muted/50 p-4 md:block">
          <div className="mb-6 text-lg font-semibold">P3 FrontDesk</div>
          <nav className="space-y-1">
            {DASHBOARD_NAV.map((item) => (
              <Link key={item.href} href={item.href} className="block rounded-md px-3 py-2 text-sm hover:bg-muted">
                {item.label}
              </Link>
            ))}
          </nav>
        </aside>
        <main className="flex-1 p-6">{children}</main>
      </div>
    </Providers>
  );
}
