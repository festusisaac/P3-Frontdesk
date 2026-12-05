import type { ReactNode } from 'react';
import { Logo, Slant } from './brand';

/** The sign-in layout: a black brand panel and the form on the page background. */
export function AuthSplit({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <section className="on-dark relative flex flex-col justify-between gap-12 bg-ink px-[8%] py-10 text-white md:w-1/2 md:py-16">
        <Logo on="dark" width={120} />
        <div className="flex max-w-[520px] flex-col gap-5">
          <Slant className="h-3.5 w-24" />
          <h1 className="font-heading text-display leading-[1.05] font-bold uppercase">
            Your front desk, open <span className="text-leaf">24/7</span>
          </h1>
          <p className="text-base text-[#E6E7E1]">We answer your WhatsApp, book your customers and run your walk-in queue, even while you sleep.</p>
        </div>
        <span className="text-sm text-night-ink">P3 FrontDesk · by P3 Consulting</span>
      </section>
      <section className="flex flex-1 items-center justify-center px-[8%] py-12 md:py-16">{children}</section>
    </div>
  );
}
