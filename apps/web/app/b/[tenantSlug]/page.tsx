import Link from 'next/link';
import { API_URL } from '@/lib/api';

interface PublicBusiness {
  name: string;
  slug: string;
  vertical: string;
  address?: string;
  logoUrl?: string;
  brandColor?: string;
  waDisplayPhone?: string;
  queueEnabled?: boolean;
}

/** Server Component: read-only business home (§11.2). */
async function getBusiness(slug: string): Promise<PublicBusiness | null> {
  try {
    const res = await fetch(`${API_URL}/api/public/${encodeURIComponent(slug)}`, { next: { revalidate: 60 } });
    return res.ok ? ((await res.json()) as PublicBusiness) : null;
  } catch {
    return null;
  }
}

export default async function BusinessHome({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  const biz = await getBusiness(tenantSlug);
  const name = biz?.name ?? tenantSlug;
  const wa = biz?.waDisplayPhone?.replace(/\D/g, '');

  return (
    <main className="space-y-6" style={biz?.brandColor ? ({ '--brand': biz.brandColor } as React.CSSProperties) : undefined}>
      <header>
        <h1 className="text-2xl font-semibold">{name}</h1>
        {biz?.address && <p className="text-sm text-muted-foreground">{biz.address}</p>}
      </header>
      <div className="grid gap-3">
        <Link href={`/b/${tenantSlug}/book`} className="rounded-lg bg-brand px-4 py-3 text-center font-medium text-white">
          Book now
        </Link>
        {biz?.queueEnabled !== false && (
          <Link href={`/b/${tenantSlug}/queue`} className="rounded-lg border px-4 py-3 text-center font-medium">
            Join the queue
          </Link>
        )}
        {wa && (
          <a href={`https://wa.me/${wa}`} className="rounded-lg border px-4 py-3 text-center font-medium">
            Chat on WhatsApp
          </a>
        )}
        <Link href={`/b/${tenantSlug}/services`} className="text-center text-sm underline">
          See services and prices
        </Link>
      </div>
    </main>
  );
}
