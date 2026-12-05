'use client';
import { useQuery } from '@tanstack/react-query';
import {
  BedDouble,
  BookOpen,
  CalendarDays,
  Check,
  ChevronDown,
  Contact,
  Home,
  Inbox,
  LayoutGrid,
  ListOrdered,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, errorMessage, type Session } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { initials, ROLE_LABEL, VERTICAL_LABEL } from '@/lib/format';
import { useStaffRealtime } from '@/lib/socket';
import { cn } from '@/lib/utils';
import { Logo } from './brand';
import { Button } from './ui/button';

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
}

function useBadges(enabled: boolean) {
  const inbox = useQuery({
    queryKey: ['conversations', 'counts'],
    queryFn: () => api<{ counts: Record<string, number> }>('/admin/conversations?status=open&limit=1'),
    enabled,
    refetchInterval: 60_000,
  });
  const queue = useQuery({
    queryKey: ['queue', 'board'],
    queryFn: () => api<{ columns: { waiting: unknown[] } }>('/admin/queue'),
    enabled,
    refetchInterval: 60_000,
  });
  return { human: inbox.data?.counts.HUMAN ?? 0, waiting: queue.data?.columns.waiting.length ?? 0 };
}

function navFor(s: Session, badges: { human: number; waiting: number }): NavItem[] {
  const hotel = s.tenant?.vertical === 'hotel';
  return [
    { href: '/dashboard', label: 'Home', icon: Home },
    { href: '/dashboard/inbox', label: 'Inbox', icon: Inbox, badge: badges.human },
    { href: '/dashboard/calendar', label: 'Calendar', icon: CalendarDays },
    ...(hotel ? [] : [{ href: '/dashboard/queue', label: 'Queue', icon: ListOrdered, badge: badges.waiting }]),
    { href: '/dashboard/catalog', label: hotel ? 'Room types' : 'Services', icon: hotel ? BedDouble : LayoutGrid },
    { href: '/dashboard/staff', label: hotel ? 'Team' : 'Staff and hours', icon: Users },
    { href: '/dashboard/customers', label: 'Customers', icon: Contact },
    { href: '/dashboard/knowledge', label: 'Knowledge base', icon: BookOpen },
    { href: '/dashboard/settings', label: 'Settings', icon: Settings },
  ];
}

function BusinessSwitcher({ session }: { session: Session }) {
  const { switchTenant } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = session.memberships.find((m) => m.tenantId === session.tenant?.id);
  const others = session.memberships.filter((m) => m.tenantId !== session.tenant?.id);
  const canSwitch = others.length > 0 || session.user.isPlatformAdmin;

  async function pick(id: string) {
    setError(null);
    try {
      await switchTenant(id);
      setOpen(false);
      router.push('/dashboard');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="relative mb-5">
      <button
        type="button"
        aria-expanded={canSwitch ? open : undefined}
        aria-controls="business-list"
        disabled={!canSwitch}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-14 w-full items-center justify-between gap-2 rounded-[10px] border border-night-line bg-night px-3 py-2.5 text-left disabled:cursor-default"
      >
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-semibold text-white">{session.tenant?.name}</span>
          <span className="text-sm text-night-ink">
            {VERTICAL_LABEL[session.tenant?.vertical ?? ''] ?? ''}
            {current?.status === 'onboarding' ? ' · Setting up' : ''}
          </span>
        </span>
        {canSwitch && <ChevronDown className="size-4 shrink-0 text-leaf" strokeWidth={2} aria-hidden />}
        {canSwitch && <span className="sr-only">Switch business</span>}
      </button>
      {open && (
        <div id="business-list" className="absolute inset-x-0 top-full z-20 mt-1 flex flex-col rounded-[10px] border border-night-line bg-night p-1">
          {session.memberships.map((m) => (
            <button
              key={m.tenantId}
              type="button"
              onClick={() => (m.tenantId === session.tenant?.id ? setOpen(false) : void pick(m.tenantId))}
              className="flex min-h-11 items-center justify-between gap-2 rounded-md px-3 text-left text-sm text-white hover:bg-white/5"
            >
              <span className="truncate">{m.name}</span>
              {m.tenantId === session.tenant?.id && <Check className="size-4 text-leaf" strokeWidth={2} aria-label="Current" />}
            </button>
          ))}
          {session.user.isPlatformAdmin && (
            <Link href="/admin" className="flex min-h-11 items-center gap-2 rounded-md px-3 text-sm text-leaf hover:bg-white/5">
              <ShieldCheck className="size-4" strokeWidth={2} aria-hidden />
              P3 Hub admin
            </Link>
          )}
          {error && <p className="px-3 py-2 text-sm text-[#F4B8AC]">{error}</p>}
        </div>
      )}
    </div>
  );
}

function SidebarBody({ session, items, onNavigate }: { session: Session; items: NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { logout } = useAuth();
  const router = useRouter();
  const role = session.tenant?.role ?? 'owner';
  return (
    <>
      <div className="flex items-center gap-3 px-2 pb-5">
        <Logo on="dark" width={80} />
        <span className="font-heading text-base font-semibold tracking-[0.12em] text-leaf">FRONTDESK</span>
      </div>
      <BusinessSwitcher session={session} />
      <nav aria-label="Main" className="flex flex-1 flex-col gap-0.5">
        {items.map((item) => {
          const active = item.href === '/dashboard' ? pathname === '/dashboard' : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm no-underline',
                active ? 'bg-night-active font-semibold text-white' : 'font-medium text-[#E6E7E1] hover:bg-white/5',
              )}
            >
              <item.icon className={cn('size-5', active ? 'text-green' : 'text-night-ink')} strokeWidth={2} aria-hidden />
              <span className="flex-1">{item.label}</span>
              {!!item.badge && (
                <span className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-deep px-1.5 text-sm font-bold text-white">
                  {item.badge}
                  <span className="sr-only"> waiting</span>
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="mt-4 flex items-center gap-3 border-t border-night-line px-2 pt-4">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-leaf text-sm font-bold text-deep">
          {initials(session.user.name ?? session.user.email)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-semibold">{session.user.name ?? session.user.email}</span>
          <span className="text-sm text-night-ink">{ROLE_LABEL[role]}</span>
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="text-night-ink hover:bg-white/5 hover:text-white"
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

/** Shown on every page of a P3 Hub support tab, so nobody forgets whose business they are in. */
function SupportBanner({ session }: { session: Session }) {
  const { logout } = useAuth();
  const router = useRouter();
  const ends = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(session.support!.expiresAt));
  return (
    <div role="status" className="on-dark mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] bg-deep px-4 py-3 text-white">
      <span className="flex items-center gap-2 text-base">
        <ShieldCheck className="size-5 shrink-0 text-leaf" strokeWidth={2} aria-hidden />
        <span>
          <strong>P3 Hub support session</strong> in {session.tenant?.name}. Every change is recorded. Ends at {ends}.
        </span>
      </span>
      <Button
        variant="on-dark"
        size="sm"
        onClick={async () => {
          await logout();
          router.replace('/admin');
        }}
      >
        End support session
      </Button>
    </div>
  );
}

/** Black left sidebar on laptops and tablets; a top bar with a menu drawer on phones. */
export function StaffShell({ session, children }: { session: Session; children: ReactNode }) {
  const badges = useBadges(!!session.tenant);
  useStaffRealtime(session.tenant?.id);
  const items = navFor(session, badges);
  const [drawer, setDrawer] = useState(false);
  const pathname = usePathname();
  useEffect(() => {
    setDrawer(false);
  }, [pathname]);

  // The TV queue screen and the setup wizard fill the whole screen, with no sidebar.
  if (pathname === '/dashboard/queue/display' || pathname === '/dashboard/onboarding') return <>{children}</>;

  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-card focus:p-3">
        Skip to content
      </a>
      {/* Phone / small tablet top bar */}
      <div className="on-dark sticky top-0 z-30 flex items-center justify-between bg-ink px-4 py-2 text-white lg:hidden">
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
        <div className="on-dark fixed inset-0 top-[60px] z-20 flex flex-col overflow-y-auto bg-ink px-4 py-6 text-white lg:hidden">
          <SidebarBody session={session} items={items} onNavigate={() => setDrawer(false)} />
        </div>
      )}
      <aside className="on-dark sticky top-0 hidden h-dvh w-60 shrink-0 flex-col overflow-y-auto bg-ink px-4 py-6 text-white lg:flex">
        <SidebarBody session={session} items={items} />
      </aside>
      <main id="main" className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        {session.support && <SupportBanner session={session} />}
        {children}
      </main>
    </div>
  );
}
