/**
 * §7.4 price check: every money amount in the AI's reply must appear in a tool result from this
 * turn or earlier in the conversation. Amounts are compared in kobo.
 */

const toKobo = (num: string, frac?: string, thousands = false) => {
  const n = Number(num.replace(/,/g, '')) + (frac ? Number(`0.${frac}`) : 0);
  return Math.round(n * (thousands ? 1000 : 1) * 100);
};

const PATTERNS: { re: RegExp; k?: (m: RegExpExecArray) => boolean }[] = [
  // ₦25,000 · ₦ 25000 · ₦25k · NGN 25,000 · N25,000 (N only with thousands separators)
  { re: /(?:₦|\bNGN|\bN(?=\d{1,3}(?:,\d{3})+))\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(\s?k\b)?/gi, k: (m) => !!m[3] },
  // 25,000 naira · 25000 NGN
  { re: /\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(?:naira|ngn)\b/gi },
  // 25k naira or bare "25k"
  { re: /\b(\d+)(?:\.(\d{1,2}))?\s?k\b(?!\s*(?:m|km|g|b)\b)/gi, k: () => true },
];

/** All money amounts mentioned in text, in kobo. */
export function extractAmounts(text: string): number[] {
  const found = new Map<number, number>(); // start index → kobo, so overlapping patterns count once
  for (const { re, k } of PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const overlapping = [...found.keys()].some((i) => Math.abs(i - m!.index) < 3);
      if (overlapping) continue;
      found.set(m.index, toKobo(m[1]!, m[2], k?.(m) ?? false));
    }
  }
  return [...found.values()];
}

/** Every amount a tool result legitimately put on the table: *_kobo fields and formatted prices. */
export function allowedAmounts(toolResults: unknown[]): Set<number> {
  const out = new Set<number>();
  const walk = (v: unknown, key?: string) => {
    if (v === null || v === undefined) return;
    if (typeof v === 'number' && key && /kobo$/i.test(key)) out.add(v);
    else if (typeof v === 'string') extractAmounts(v).forEach((a) => out.add(a));
    else if (Array.isArray(v)) v.forEach((x) => walk(x));
    else if (typeof v === 'object') Object.entries(v as Record<string, unknown>).forEach(([k, x]) => walk(x, k));
  };
  toolResults.forEach((r) => walk(r));
  return out;
}

export function checkPrices(reply: string, toolResults: unknown[]): { ok: boolean; unknown: number[] } {
  const allowed = allowedAmounts(toolResults);
  const unknown = extractAmounts(reply).filter((a) => !allowed.has(a));
  return { ok: unknown.length === 0, unknown };
}

/**
 * Models write Markdown; WhatsApp has its own formatting (*bold*, _italic_, ~strike~), so `**₦8,000**`
 * would show the stars. Convert what models commonly produce; leave everything else as written.
 */
export function toWhatsAppText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '*$1*') // **bold** → *bold*
    .replace(/__(.+?)__/g, '_$1_') // __italic__ → _italic_
    .replace(/~~(.+?)~~/g, '~$1~') // ~~strike~~ → ~strike~
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*') // # Heading → *Heading*
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1: $2') // [text](url) → text: url
    .replace(/^(\s*)[-*]\s+/gm, '$1• ') // - item → • item
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
