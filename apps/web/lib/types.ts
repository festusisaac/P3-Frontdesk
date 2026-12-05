/** Response shapes from the API, as the web app uses them. */
import type { WeeklyHours } from '@p3/shared';

export type Vertical = 'hotel' | 'salon' | 'clinic' | 'general_sme';

export interface TenantSettings {
  businessHours: WeeklyHours;
  address: string | null;
  city: string | null;
  logoUrl: string | null;
  brandColor: string | null;
  ownerAlertPhone: string | null;
  handoffKeywords: string[];
  handoffAutoReleaseHours: number;
  aiTone: string;
  bookingLeadTimeMin: number;
  noShowAfterMin: number;
  cancellationPolicyText: string | null;
  checkInTime: string;
  checkOutTime: string;
  queueEnabled: boolean;
  queuePaused: boolean;
  queueHours: WeeklyHours;
  queueDailyCap: number;
  queueAlmostTurnAhead: number;
  queueNoShowGraceMin: number;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  vertical: Vertical;
  timezone: string;
  status: 'onboarding' | 'active' | 'suspended';
  plan: string;
  settings: TenantSettings | null;
  integrations: {
    whatsappConnected: boolean;
    waPhoneNumberId: string | null;
    waWabaId: string | null;
    waDisplayPhone: string | null;
    waTemplatesEnabled: boolean;
    waTemplateLang: string;
    termiiSenderId: string | null;
    onboardingMode: string | null;
    connectedAt: string | null;
    billing: { status: string; error: string | null; checkedAt: string | null };
  };
  publicUrl: string;
}

export interface Service {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  priceKobo: number;
  durationMinutes: number;
  bufferMinutes: number;
  isActive: boolean;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_LABEL: Record<Weekday, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

export type BookingStatus = 'CONFIRMED' | 'CHECKED_IN' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
export interface Customer {
  id: string;
  name: string | null;
  phoneE164: string;
  email?: string | null;
  notes?: string | null;
  optInSms?: boolean;
  optInMarketing?: boolean;
  createdAt?: string;
}
export interface Booking {
  id: string;
  refCode: string;
  customerId: string;
  resourceId: string;
  serviceId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  checkInDate: string | null;
  checkOutDate: string | null;
  units: number;
  guests: number | null;
  status: BookingStatus;
  totalKobo: number;
  source: 'whatsapp' | 'web' | 'staff';
  notes: string | null;
  cancelReason: string | null;
  createdAt: string;
  service: Service | null;
  resource: { id: string; name: string; type: string };
  customer: Customer;
}

export interface MessagePreview {
  body: string | null;
  transcript: string | null;
  direction: 'in' | 'out';
  sender: string;
  createdAt: string;
  type: string;
}
export interface Conversation {
  id: string;
  customerId: string;
  channel: 'whatsapp' | 'web';
  mode: 'AI' | 'HUMAN';
  status: 'open' | 'closed';
  assignedUserId: string | null;
  handoffReason: string | null;
  handoffAt: string | null;
  lastStaffReplyAt: string | null;
  lastCustomerMessageAt: string | null;
  lastMessageAt: string | null;
  summary: string | null;
  customer: Customer;
  messages?: MessagePreview[];
}

export interface TemplateStatus {
  language: string;
  required: number;
  approved: number;
  ready: boolean;
  manual: boolean;
  templatesEnabled: boolean;
  templates: {
    name: string;
    language: string;
    category: string;
    status: string;
    usable: boolean;
    rejectedReason: string | null;
    submittedAt: string | null;
    lastSyncedAt: string | null;
  }[];
}

export interface ReportSummary {
  from: string;
  to: string;
  bookings: { total: number; byStatus: Record<string, number>; bySource: Record<string, number>; quotedRevenueKobo: number };
  conversations: { total: number; handledByAiOnly: number; handedToHuman: number };
  messagesOut: Record<string, number>;
  ai: { tokensIn: number; tokensOut: number };
  queue: { tickets: number; served: number; noShows: number; avgWaitMinutes: number | null; avgServiceMinutes: number | null };
}
