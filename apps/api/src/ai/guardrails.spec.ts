import { checkPrices, extractAmounts, toWhatsAppText } from './guardrails';

describe('price guardrail (§7.4)', () => {
  it('reads Nigerian price formats as kobo', () => {
    expect(extractAmounts('Braids cost ₦25,000')).toEqual([2_500_000]);
    expect(extractAmounts('That is N25,000 only')).toEqual([2_500_000]);
    expect(extractAmounts('NGN 8000 per session')).toEqual([800_000]);
    expect(extractAmounts('It go cost 25k')).toEqual([2_500_000]);
    expect(extractAmounts('15,500 naira')).toEqual([1_550_000]);
    expect(extractAmounts('₦4.5k')).toEqual([450_000]);
  });

  it('ignores times, refs and counts', () => {
    expect(extractAmounts('See you at 10:00 on 5 Dec, ref P3-7K2Q, 2 rooms left')).toEqual([]);
  });

  it('passes prices that came from tool results', () => {
    const tools = [{ services: [{ name: 'Braids', price_kobo: 2_500_000, price: '₦25,000' }] }];
    expect(checkPrices('Knotless braids are ₦25,000 (about 25k).', tools).ok).toBe(true);
  });

  it('flags a price the tools never returned', () => {
    const tools = [{ services: [{ name: 'Braids', price_kobo: 2_500_000 }] }];
    const r = checkPrices('Braids are ₦20,000 today', tools);
    expect(r.ok).toBe(false);
    expect(r.unknown).toEqual([2_000_000]);
  });

  it('flags any price when no tool was called', () => {
    expect(checkPrices('A room is ₦45,000 a night', []).ok).toBe(false);
  });
});

describe('toWhatsAppText', () => {
  it('turns Markdown into WhatsApp formatting', () => {
    expect(toWhatsAppText('💈 Haircut & styling: **₦8,000**.')).toBe('💈 Haircut & styling: *₦8,000*.');
    expect(toWhatsAppText('## Our services\n- Haircut\n- Braids\n\n\n\nBook [here](https://p3.ng/glow)')).toBe('*Our services*\n• Haircut\n• Braids\n\nBook here: https://p3.ng/glow');
    expect(toWhatsAppText('Already *bold* and _italic_')).toBe('Already *bold* and _italic_');
  });
});
