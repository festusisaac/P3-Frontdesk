'use client';
import { Maximize } from 'lucide-react';
import Link from 'next/link';
import { Logo, Slant } from '@/components/brand';
import { useAuth } from '@/lib/auth';
import { useTenant } from '@/lib/queries';
import { useQueueBoard } from '@/lib/queue';

/*
 * Waiting-room TV. Three sizes only, scaled to the screen so they read from across the room:
 * small (labels), mid (ticket numbers in lists, business name) and huge (the ticket being called).
 */
const SMALL = 'text-[clamp(18px,1.5vw,28px)]';
const MID = 'text-[clamp(36px,3.6vw,64px)]';
const HUGE = 'text-[clamp(88px,11vw,190px)]';

export default function QueueDisplayPage() {
  const { session } = useAuth();
  const tenant = useTenant();
  const board = useQueueBoard(15_000);
  const b = board.data;
  const calling = b?.columns.called ?? [];
  const serving = b?.columns.serving ?? [];
  const next = (b?.columns.waiting ?? []).slice(0, 4);
  const lastWait = b?.columns.waiting.at(-1)?.wait?.text;
  const joinUrl = tenant.data ? `${tenant.data.publicUrl.replace(/^https?:\/\//, '')}/queue` : '';
  const closed = b && (!b.open.open || b.settings.queuePaused);

  return (
    <div className="on-dark flex min-h-dvh flex-col gap-[3vw] overflow-hidden bg-ink px-[5vw] py-[4vw] text-white">
      <header className="flex items-center justify-between gap-6">
        <div className="flex flex-col gap-1.5">
          <span className={`font-heading ${MID} font-bold tracking-[0.02em] uppercase`}>{session?.tenant?.name}</span>
          <span className={`${SMALL} text-night-ink`}>
            {closed ? (b?.settings.queuePaused ? 'Walk-in queue paused for a few minutes' : (b?.open.reason ?? 'Walk-in queue closed')) : lastWait ? `Walk-in queue · ${lastWait} wait` : 'Walk-in queue · no wait'}
          </span>
        </div>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => void document.documentElement.requestFullscreen?.()}
            className="flex size-11 items-center justify-center rounded-lg text-night-ink hover:bg-white/10"
            aria-label="Full screen"
          >
            <Maximize className="size-5" strokeWidth={2} aria-hidden />
          </button>
          <Logo on="dark" width={120} />
        </div>
      </header>

      <div className="grid flex-1 grid-cols-1 gap-[3vw] lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="flex flex-col gap-[1.6vw]" aria-live="assertive">
          <div className="flex items-center gap-3.5">
            <Slant className="h-4 w-16" />
            <h1 className={`font-heading ${SMALL} font-semibold tracking-[0.08em] text-leaf uppercase`}>Now calling</h1>
          </div>
          {calling.length ? (
            calling.slice(0, 1).map((t) => (
              <div key={t.id} className="flex flex-wrap items-center justify-between gap-6 rounded-[20px] bg-leaf px-[2.6vw] py-[2vw] text-ink">
                <span className={`font-heading ${HUGE} leading-[0.9] font-bold`}>{t.ticketNo}</span>
                <span className="flex flex-col gap-2 text-right">
                  <span className={`${SMALL} font-bold`}>Please come to</span>
                  <span className={`font-heading ${MID} font-bold text-deep uppercase`}>Front desk</span>
                </span>
              </div>
            ))
          ) : (
            <div className={`rounded-[20px] border border-night-line px-[2.6vw] py-[2vw] ${SMALL} text-night-ink`}>Nobody is being called right now.</div>
          )}
          {calling.length > 1 && (
            <div className="flex flex-wrap gap-4">
              {calling.slice(1).map((t) => (
                <span key={t.id} className={`font-heading ${MID} rounded-2xl bg-leaf px-6 py-2 font-semibold text-ink`}>
                  {t.ticketNo}
                </span>
              ))}
            </div>
          )}
          {serving.length > 0 && (
            <>
              <span className={`${SMALL} font-semibold text-night-ink`}>Being served</span>
              <div className="grid grid-cols-2 gap-5">
                {serving.slice(0, 4).map((t) => (
                  <div key={t.id} className="flex items-center justify-between rounded-2xl border border-night-line px-6 py-4">
                    <span className={`font-heading ${MID} font-semibold`}>{t.ticketNo}</span>
                    <span className={`${SMALL} text-night-ink`}>{t.service?.name ?? ''}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        <section className="flex flex-col gap-[1.2vw] rounded-[20px] bg-night p-[2.2vw]">
          <h2 className={`font-heading ${SMALL} font-semibold tracking-[0.08em] uppercase`}>Up next</h2>
          {next.length ? (
            <ol className="flex flex-col">
              {next.map((t, i) => (
                <li key={t.id} className={`font-heading ${MID} border-b border-night-line py-2 font-semibold last:border-b-0 ${i === next.length - 1 && next.length > 2 ? 'text-night-ink' : ''}`}>
                  {t.ticketNo}
                </li>
              ))}
            </ol>
          ) : (
            <span className={`${SMALL} text-night-ink`}>Nobody waiting.</span>
          )}
          {joinUrl && (
            <span className={`mt-auto ${SMALL} text-[#E6E7E1]`}>
              Join from your phone: <span className="font-bold text-white">{joinUrl}</span>
            </span>
          )}
        </section>
      </div>
      <Link href="/dashboard/queue" className="sr-only focus:not-sr-only">
        Back to the queue board
      </Link>
    </div>
  );
}
