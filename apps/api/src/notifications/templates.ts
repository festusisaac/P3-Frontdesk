/**
 * The five UTILITY templates each tenant needs approved in Meta Business Manager (§6.5),
 * with their body variables in order, and the matching SMS text (< 160 chars) used as fallback.
 *
 * Suggested template bodies to submit to Meta:
 *  booking_confirmed:  "Hi {{1}}, your booking at {{2}} is confirmed: {{3}} on {{4}}. Ref {{5}}."
 *  booking_reminder:   "Hi {{1}}, a reminder of your booking at {{2}}: {{3}} on {{4}}. Ref {{5}}."
 *  booking_cancelled:  "Hi {{1}}, your booking {{3}} at {{2}} has been cancelled."
 *  queue_almost_your_turn: "Almost your turn at {{1}}! Ticket {{2}}. Please start heading back."
 *  queue_called:       "It's your turn at {{1}}! Ticket {{2}}. Please come to the front desk now."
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
