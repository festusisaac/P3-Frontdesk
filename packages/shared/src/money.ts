/** Prices are stored as integer kobo: ₦10,000 = 1_000_000 (§4). */
export const KOBO_PER_NAIRA = 100;

export function nairaToKobo(naira: number): number {
  return Math.round(naira * KOBO_PER_NAIRA);
}

export function koboToNaira(kobo: number): number {
  return kobo / KOBO_PER_NAIRA;
}

/** Formats kobo as "₦25,000" (or "₦25,000.50" when there are kobo). */
export function formatNaira(kobo: number): string {
  const naira = kobo / KOBO_PER_NAIRA;
  const hasFraction = kobo % KOBO_PER_NAIRA !== 0;
  return (
    '₦' +
    naira.toLocaleString('en-NG', {
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: 2,
    })
  );
}
