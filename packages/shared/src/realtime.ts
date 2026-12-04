/** Socket.IO namespace, rooms and events (§12 Realtime). */
export const RT_NAMESPACE = '/rt';

export const rtRoom = {
  inbox: (tenantId: string) => `tenant:${tenantId}:inbox`,
  queue: (tenantId: string) => `tenant:${tenantId}:queue`,
  bookings: (tenantId: string) => `tenant:${tenantId}:bookings`,
  ticket: (ticketId: string) => `ticket:${ticketId}`,
};

export const RtEvent = {
  messageCreated: 'message.created',
  conversationUpdated: 'conversation.updated',
  bookingUpdated: 'booking.updated',
  queueUpdated: 'queue.updated',
} as const;
export type RtEvent = (typeof RtEvent)[keyof typeof RtEvent];
