'use client';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Slant } from './brand';
import { ErrorState, Loading } from './ui/states';

/** Top of a customer page: a back link with the business name, then the page title. */
export function PortalTop({ slug, business, title, sub }: { slug: string; business?: string; title: string; sub?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-col gap-3">
      <Link href={`/b/${slug}`} className="-ml-2 flex min-h-11 items-center gap-1.5 self-start rounded-[var(--radius-control)] px-2 text-sm font-semibold text-ink-soft hover:text-ink">
        <ArrowLeft className="size-[18px]" strokeWidth={2} aria-hidden /> {business ?? 'Back'}
      </Link>
      <div className="flex flex-col gap-1.5">
        <Slant />
        <h1 className="font-heading text-display leading-none font-bold uppercase">{title}</h1>
        {sub && <p className="text-base text-ink-soft">{sub}</p>}
      </div>
    </header>
  );
}

/** Loading / not-found wrapper for pages that need the business first. */
export function PortalGate({ q, children }: { q: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown }; children: () => ReactNode }) {
  if (q.isPending) return <Loading />;
  if (q.isError) {
    const notFound = (q.error as { status?: number })?.status === 404;
    return notFound ? (
      <div className="flex flex-col gap-2 py-10">
        <h1 className="font-heading text-display font-bold uppercase">Page not found</h1>
        <p className="text-base text-ink-soft">This business link isn’t working. Check the link you were sent.</p>
      </div>
    ) : (
      <ErrorState error={q.error} retry={() => void q.refetch()} />
    );
  }
  return <>{children()}</>;
}
