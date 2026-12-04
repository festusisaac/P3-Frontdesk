/** BullMQ queue names (§10.3). */
export const QueueName = {
  whatsappInbound: 'whatsapp-inbound',
  whatsappOutbound: 'whatsapp-outbound',
  stt: 'stt',
  reminders: 'reminders',
  queueAlerts: 'queue-alerts',
  maintenance: 'maintenance',
} as const;
export type QueueName = (typeof QueueName)[keyof typeof QueueName];

export const ALL_QUEUES: QueueName[] = Object.values(QueueName);
