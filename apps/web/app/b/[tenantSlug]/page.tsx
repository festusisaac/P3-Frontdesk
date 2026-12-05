'use client';
import { CalendarCheck, MapPin, MessageCircle, Users } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Slant } from '@/components/brand';
import { PortalGate } from '@/components/portal';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/states';
import { minutes, openNow, pub, useBusiness, usePublicRooms, usePublicServices } from '@/lib/portal';
import { cn } from '@/lib/utils';

export default function BusinessHome() {
  const { tenantSlug: slug } = useParams<{ tenantSlug: string }>();
  const biz = useBusiness(slug);
  const hotel = biz.data?.vertical === 'hotel';
  const services = usePublicServices(slug, !!biz.data && !hotel);
  const rooms = usePublicRooms(slug, !!biz.data && hotel);
  const queue = useQuery({
    queryKey: ['public', slug, 'queue'],
    queryFn: () => pub<{ open: boolean; reason: string | null }>(slug, '/queue'),
    enabled: !!biz.data?.queueEnabled,
  });

  return (
    <PortalGate q={biz}>
      {() => {
        const b = biz.data!;
        const status = openNow(b.hours, b.timezone);
        const wa = b.waDisplayPhone?.replace(/\D/g, '');
        return (
          <div className="flex flex-col gap-6">
            <header className="flex flex-col gap-2 pt-4">
              <Slant className="h-3 w-12" />
              <h1 className="font-heading text-display leading-none font-bold uppercase">{b.name}</h1>
              {b.address && (
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(b.address)}`}
                  className="flex items-start gap-2 text-base text-ink-soft hover:text-ink"
                  target="_blank"
                  rel="noreferrer"
                >
                  <MapPin className="mt-0.5 size-[18px] shrink-0" strokeWidth={2} aria-hidden /> {b.address}
                </a>
              )}
              <span className={cn('self-start rounded-full px-2.5 py-1 text-sm font-semibold', status.open ? 'bg-leaf text-deep' : 'bg-stone text-stone-ink')}>{status.text}</span>
            </header>

            <nav aria-label="What would you like to do?" className="flex flex-col gap-3">
              <ButtonLink href={`/b/${slug}/book`} size="lg" block className="justify-start">
                <CalendarCheck strokeWidth={2} aria-hidden /> {hotel ? 'Book a room' : 'Book a time'}
              </ButtonLink>
              {b.queueEnabled && (
                <ButtonLink href={`/b/${slug}/queue`} variant="outline" size="lg" block className="justify-between">
                  <span className="flex items-center gap-2">
                    <Users strokeWidth={2} aria-hidden /> Join the walk-in queue
                  </span>
                  {queue.data && <span className="text-sm font-medium text-ink-soft">{queue.data.open ? 'Open' : 'Closed now'}</span>}
                </ButtonLink>
              )}
              {wa && (
                <ButtonLink href={`https://wa.me/${wa}`} variant="secondary" size="lg" block className="justify-start" target="_blank" rel="noreferrer">
                  <MessageCircle strokeWidth={2} aria-hidden /> Chat with us on WhatsApp
                </ButtonLink>
              )}
            </nav>

            <section aria-labelledby="list-title" className="flex flex-col gap-3">
              <h2 id="list-title" className="font-heading text-base font-semibold tracking-[0.04em] uppercase">
                {hotel ? 'Rooms' : 'Services'}
              </h2>
              {(hotel ? rooms : services).isPending ? (
                <Skeleton rows={3} />
              ) : (
                <ul className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-card">
                  {hotel
                    ? (rooms.data ?? []).map((r) => (
                        <li key={r.id} className="border-t border-line-soft first:border-t-0">
                          <Link href={`/b/${slug}/book?room=${r.id}`} className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 hover:bg-page">
                            <span className="flex flex-col">
                              <span className="font-semibold">{r.name}</span>
                              <span className="text-sm text-ink-soft">Up to {r.maxGuests} guests</span>
                            </span>
                            <span className="text-right text-sm whitespace-nowrap text-ink-soft">
                              from <span className="text-base font-semibold text-ink">{r.from}</span>
                            </span>
                          </Link>
                        </li>
                      ))
                    : (services.data ?? []).map((s) => (
                        <li key={s.id} className="border-t border-line-soft first:border-t-0">
                          <Link href={`/b/${slug}/book?service=${s.id}`} className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 hover:bg-page">
                            <span className="flex flex-col">
                              <span className="font-semibold">{s.name}</span>
                              <span className="text-sm text-ink-soft">{minutes(s.durationMinutes)}</span>
                            </span>
                            <span className="font-semibold whitespace-nowrap">{s.price}</span>
                          </Link>
                        </li>
                      ))}
                </ul>
              )}
              <p className="text-sm text-ink-soft">Opening hours: {b.hoursSummary}</p>
            </section>
          </div>
        );
      }}
    </PortalGate>
  );
}
