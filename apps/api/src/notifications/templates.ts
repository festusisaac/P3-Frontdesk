/**
 * The five UTILITY templates each tenant needs approved by Meta (§6.5), with their body variables
 * in order, and the matching SMS text (< 160 chars) used as fallback. TemplatesService submits
 * TEMPLATE_DEFS to the tenant's WhatsApp Business Account automatically when WhatsApp is connected.
 */
export type TemplateName =
  | 'booking_confirmed'
  | 'booking_reminder'
  | 'booking_cancelled'
  | 'queue_almost_your_turn'
  | 'queue_called';

export interface RenderedMessage {
  /** Free-form WhatsApp text (inside the 24-hour window) */
  text: string;
  template: { name: TemplateName; params: string[] };
  /** SMS fallback, one unit */
  sms: string;
}

const first = (name?: string | null) => (name?.trim().split(/\s+/)[0] || 'there');

export function bookingConfirmed(p: { name?: string | null; business: string; what: string; when: string; ref: string; link?: string }): RenderedMessage {
  return {
    text:
      `✅ Booking confirmed, ${first(p.name)}!\n${p.what}\n${p.when}\nRef: ${p.ref}` +
      (p.link ? `\n\nManage your booking: ${p.link}` : '') +
      `\n\nReply YES to confirm you'll make it.`,
    template: { name: 'booking_confirmed', params: [first(p.name), p.business, p.what, p.when, p.ref] },
    sms: `${p.business}: booking confirmed - ${p.what}, ${p.when}. Ref ${p.ref}`,
  };
}

export function bookingReminder(p: { name?: string | null; business: string; what: string; when: string; ref: string }): RenderedMessage {
  return {
    text: `⏰ Reminder, ${first(p.name)}: ${p.what} at ${p.business}, ${p.when}. Ref ${p.ref}. Reply here if you need to change it.`,
    template: { name: 'booking_reminder', params: [first(p.name), p.business, p.what, p.when, p.ref] },
    sms: `Reminder: ${p.what} at ${p.business}, ${p.when}. Ref ${p.ref}`,
  };
}

export function bookingCancelled(p: { name?: string | null; business: string; ref: string }): RenderedMessage {
  return {
    text: `Your booking ${p.ref} at ${p.business} has been cancelled. Reply here if you'd like to book again.`,
    template: { name: 'booking_cancelled', params: [first(p.name), p.business, p.ref] },
    sms: `${p.business}: booking ${p.ref} has been cancelled.`,
  };
}

export function queueAlmostTurn(p: { business: string; ticketNo: string; link?: string }): RenderedMessage {
  return {
    text: `🔔 Almost your turn at ${p.business}! Ticket ${p.ticketNo}. Please start heading back.` + (p.link ? `\n${p.link}` : ''),
    template: { name: 'queue_almost_your_turn', params: [p.business, p.ticketNo] },
    sms: `Almost your turn at ${p.business}! Ticket ${p.ticketNo}. Please start heading back.`,
  };
}

export function queueCalled(p: { business: string; ticketNo: string }): RenderedMessage {
  return {
    text: `📣 It's your turn! Ticket ${p.ticketNo} — please come to the front desk at ${p.business} now.`,
    template: { name: 'queue_called', params: [p.business, p.ticketNo] },
    sms: `It's your turn at ${p.business}! Ticket ${p.ticketNo}. Please come to the front desk now.`,
  };
}

export interface TemplateDef {
  name: TemplateName;
  category: 'UTILITY';
  /** Body with {{n}} variables, numbered in order of the params the renderers above produce */
  body: string;
  /** Sample values Meta's reviewers see (required when the body has variables) */
  example: string[];
}

/**
 * Meta's rules this wording follows: utility only (no promotion), variables numbered in order and
 * never at the very start or end of the body, and enough fixed words around them.
 * Changing a body here means new submissions use it; already-approved templates keep their text.
 */
export const TEMPLATE_DEFS: TemplateDef[] = [
  {
    name: 'booking_confirmed',
    category: 'UTILITY',
    body: 'Hi {{1}}, your booking at {{2}} is confirmed: {{3}} on {{4}}. Your reference is {{5}}. Reply to this message if you need to make a change.',
    example: ['Ada', 'Glow Salon', 'Haircut', 'Fri 5 Dec, 2:00pm', 'P3-7K2Q'],
  },
  {
    name: 'booking_reminder',
    category: 'UTILITY',
    body: 'Hi {{1}}, this is a reminder of your booking at {{2}}: {{3}} on {{4}}. Your reference is {{5}}. Reply to this message if you need to make a change.',
    example: ['Ada', 'Glow Salon', 'Haircut', 'Fri 5 Dec, 2:00pm', 'P3-7K2Q'],
  },
  {
    name: 'booking_cancelled',
    category: 'UTILITY',
    body: 'Hi {{1}}, your booking at {{2}} with reference {{3}} has been cancelled. Reply to this message if you would like to book again.',
    example: ['Ada', 'Glow Salon', 'P3-7K2Q'],
  },
  {
    name: 'queue_almost_your_turn',
    category: 'UTILITY',
    body: 'It is almost your turn at {{1}}. Your ticket number is {{2}}. Please start making your way back now.',
    example: ['Glow Salon', 'A014'],
  },
  {
    name: 'queue_called',
    category: 'UTILITY',
    body: 'It is your turn at {{1}}. Your ticket number is {{2}}. Please come to the front desk now.',
    example: ['Glow Salon', 'A014'],
  },
];
