/**
 * Domain enums shared by API and web. Values mirror the Prisma enums in
 * apps/api/prisma/schema.prisma — keep them in sync.
 */
export const Vertical = { hotel: 'hotel', salon: 'salon', clinic: 'clinic', general_sme: 'general_sme' } as const;
export type Vertical = (typeof Vertical)[keyof typeof Vertical];

export const Role = { owner: 'owner', manager: 'manager', staff: 'staff' } as const;
export type Role = (typeof Role)[keyof typeof Role];

export const ResourceType = {
  room_category: 'room_category',
  staff: 'staff',
  chair: 'chair',
  consult_slot: 'consult_slot',
} as const;
export type ResourceType = (typeof ResourceType)[keyof typeof ResourceType];

export const Channel = { whatsapp: 'whatsapp', web: 'web' } as const;
export type Channel = (typeof Channel)[keyof typeof Channel];

export const ConversationMode = { AI: 'AI', HUMAN: 'HUMAN' } as const;
export type ConversationMode = (typeof ConversationMode)[keyof typeof ConversationMode];

export const BookingStatus = {
  CONFIRMED: 'CONFIRMED',
  CHECKED_IN: 'CHECKED_IN',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  NO_SHOW: 'NO_SHOW',
} as const;
export type BookingStatus = (typeof BookingStatus)[keyof typeof BookingStatus];

export const BookingSource = { whatsapp: 'whatsapp', web: 'web', staff: 'staff' } as const;
export type BookingSource = (typeof BookingSource)[keyof typeof BookingSource];

export const TicketStatus = {
  WAITING: 'WAITING',
  CALLED: 'CALLED',
  SERVING: 'SERVING',
  DONE: 'DONE',
  NO_SHOW: 'NO_SHOW',
  CANCELLED: 'CANCELLED',
} as const;
export type TicketStatus = (typeof TicketStatus)[keyof typeof TicketStatus];

/** Role → permission matrix from §5 of the technical documentation. */
export const Permission = {
  manageIntegrations: 'manageIntegrations',
  deleteTenant: 'deleteTenant',
  manageCatalog: 'manageCatalog',
  inviteUsers: 'inviteUsers',
  manageBookings: 'manageBookings',
  useInbox: 'useInbox',
  useQueueBoard: 'useQueueBoard',
  viewReports: 'viewReports',
} as const;
export type Permission = (typeof Permission)[keyof typeof Permission];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: Object.values(Permission),
  manager: ['manageCatalog', 'inviteUsers', 'manageBookings', 'useInbox', 'useQueueBoard', 'viewReports'],
  staff: ['manageBookings', 'useInbox', 'useQueueBoard'],
};
