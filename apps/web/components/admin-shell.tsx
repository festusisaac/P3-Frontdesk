'use client';
import { Building2, ChartColumn, LayoutDashboard, LogOut, Menu, X, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';
import { Logo } from './brand';
import { Button } from './ui/button';

const NAV: { href: string; label: string; icon: LucideIcon }[] = [
  { href: '/admin', label: 'Overview', icon: LayoutDashboard },
  { href: '/admin/businesses', label: 'Businesses', icon: Building2 },
  { href: '/admin/plans', label: 'Plans and usage', icon: ChartColumn },
];

function Body({ session, onNavigate }: { session: Session; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { logout } = useAuth();
  const router = useRouter();
  return (
    <>
      <div className="flex flex-col gap-2.5 px-2 pb-6">
        <Logo on="dark" width={80} />
        <span className="font-heading text-base font-semibold tracking-[0.12em] text-leaf">PLATFORM ADMIN</span>
      </div>
      <nav aria-label="P3 Hub admin" className="flex flex-1 flex-col gap-0.5">
        {NAV.map((item) => {
          const active = item.href === '/admin' ? pathname === '/admin' : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm text-white no-underline',
                active ? 'bg-ink font-bold' : 'font-medium hover:bg-white/10',
              )}
            >
              <item.icon className="size-5 text-leaf" strokeWidth={2} aria-hidden />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="mt-4 flex items-center gap-3 border-t border-white/20 px-2 pt-4">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-semibold">{session.user.name ?? session.user.email}</span>
          <span className="text-sm text-leaf">P3 Hub admin</span>
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="text-leaf hover:bg-white/10 hover:text-white"
          aria-label="Sign out"
          onClick={async () => {
            await logout();
            router.replace('/login');
          }}
        >
          <LogOut strokeWidth={2} aria-hidden />
        </Button>
      </div>
    </>
  );
}

/** P3 Hub admin: Deep Green sidebar. */
export function AdminShell({ session, children }: { session: Session; children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const pathname = usePathname();
  useEffect(() => {
    setDrawer(false);
  }, [pathname]);
  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
      <div className="on-dark sticky top-0 z-30 flex items-center justify-between bg-deep px-4 py-2 text-white lg:hidden">
        <Logo on="dark" width={80} />
        <Button
          variant="ghost"
          size="icon"
          className="text-white hover:bg-white/10"
          aria-label={drawer ? 'Close menu' : 'Open menu'}
          aria-expanded={drawer}
          onClick={() => setDrawer((d) => !d)}
        >
          {drawer ? <X strokeWidth={2} aria-hidden /> : <Menu strokeWidth={2} aria-hidden />}
        </Button>
      </div>
      {drawer && (
        <div className="on-dark fixed inset-0 top-[60px] z-20 flex flex-col overflow-y-auto bg-deep px-4 py-6 text-white lg:hidden">
          <Body session={session} onNavigate={() => setDrawer(false)} />
        </div>
      )}
      <aside className="on-dark sticky top-0 hidden h-dvh w-60 shrink-0 flex-col overflow-y-auto bg-deep px-4 py-6 text-white lg:flex">
        <Body session={session} />
      </aside>
      <main id="main" className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        {children}
      </main>
    </div>
  );
}
