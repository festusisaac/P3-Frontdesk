import { z } from 'zod';
import { email, phoneE164, slug } from './schemas';

/**
 * Request bodies and queries for every API route (§12). The API validates with these and the
 * web app uses the same schemas in react-hook-form, so both sides agree.
 */

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm');
const isoDateTime = z.string().datetime({ offset: true });
const kobo = z.number().int().min(0).max(1_000_000_000_00);

const dayWindows = z.array(z.object({ open: hhmm, close: hhmm })).max(4);
export const weeklyHours = z
  .object({
    mon: dayWindows,
    tue: dayWindows,
    wed: dayWindows,
    thu: dayWindows,
    fri: dayWindows,
    sat: dayWindows,
    sun: dayWindows,
  })
  .partial();
export type WeeklyHours = z.infer<typeof weeklyHours>;

// ── Auth ──
export const switchTenantSchema = z.object({ tenantId: uuid });
export const acceptInviteSchema = z.object({
  token: z.string().min(10),
  name: z.string().trim().min(2).max(80).optional(),
  password: z.string().min(10).max(200),
});

// ── Tenant + settings ──
export const updateTenantSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  timezone: z.string().min(3).max(64).optional(),
  settings: z
    .object({
      businessHours: weeklyHours,
      address: z.string().max(300).nullable(),
      city: z.string().max(80).nullable(),
      logoUrl: z.string().url().nullable(),
      brandColor: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .nullable(),
      ownerAlertPhone: phoneE164.nullable(),
      handoffKeywords: z.array(z.string().trim().min(2).max(40)).max(30),
      handoffAutoReleaseHours: z.number().int().min(1).max(168),
      aiTone: z.string().max(60),
      bookingLeadTimeMin: z.number().int().min(0).max(10_080),
      noShowAfterMin: z.number().int().min(0).max(1_440),
      cancellationPolicyText: z.string().max(1000).nullable(),
      checkInTime: hhmm,
      checkOutTime: hhmm,
    })
    .partial()
    .optional(),
});

export const deleteTenantSchema = z.object({ confirmSlug: slug });

/** Sent by the web app after the Embedded Signup popup (WA_EMBEDDED_SIGNUP FINISH / FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING) */
export const embeddedSignupSchema = z.object({
  code: z.string().min(10).max(2000),
  wabaId: z.string().regex(/^\d{5,30}$/),
  /** Not sent for coexistence: we look it up */
  phoneNumberId: z.string().regex(/^\d{5,30}$/).optional(),
  businessId: z.string().regex(/^\d{5,30}$/).optional(),
  mode: z.enum(['cloud', 'coexistence']).default('cloud'),
});
export const templateSubmitSchema = z.object({ resubmit: z.boolean().default(false) });
export const whatsappIntegrationSchema = z.object({
  phoneNumberId: z.string().trim().min(5).max(40),
  wabaId: z.string().trim().min(5).max(40),
  accessToken: z.string().trim().min(20).optional(),
  templatesEnabled: z.boolean().optional(),
  templateLang: z.string().min(2).max(10).optional(),
  termiiSenderId: z.string().max(11).nullable().optional(),
  testTo: phoneE164.optional(),
});

// ── Team ──
export const inviteSchema = z.object({ email, role: z.enum(['owner', 'manager', 'staff']) });
export const updateMemberSchema = z.object({
  role: z.enum(['owner', 'manager', 'staff']).optional(),
  onDuty: z.boolean().optional(),
});

// ── Catalog ──
export const serviceSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().max(1000).nullable().optional(),
  category: z.string().max(60).nullable().optional(),
  priceKobo: kobo,
  durationMinutes: z.number().int().min(5).max(24 * 60),
  bufferMinutes: z.number().int().min(0).max(240).default(0),
  isActive: z.boolean().default(true),
});
export const updateServiceSchema = serviceSchema.partial();

export const resourceSchema = z.object({
  type: z.enum(['room_category', 'staff', 'chair', 'consult_slot']),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).nullable().optional(),
  totalUnits: z.number().int().min(0).max(10_000).nullable().optional(),
  capacity: z.number().int().min(1).max(100).nullable().optional(),
  isActive: z.boolean().default(true),
  photos: z.array(z.string().url()).max(12).default([]),
  userId: uuid.nullable().optional(),
  /** Services this staff member / chair can do */
  serviceIds: z.array(uuid).optional(),
});
export const updateResourceSchema = resourceSchema.partial().omit({ type: true });

export const hoursSchema = z.object({
  rules: z
    .array(z.object({ weekday: z.number().int().min(1).max(7), startTime: hhmm, endTime: hhmm }))
    .max(28),
});

export const blackoutSchema = z.object({
  resourceId: uuid.nullable().optional(),
  startsAt: isoDateTime,
  endsAt: isoDateTime,
  reason: z.string().max(200).nullable().optional(),
});

export const ratePlanSchema = z.object({
  resourceId: uuid,
  name: z.string().trim().min(1).max(80),
  nightlyPriceKobo: kobo,
  validFrom: isoDate.nullable().optional(),
  validTo: isoDate.nullable().optional(),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).default([]),
  priority: z.number().int().min(0).max(100).default(0),
});
export const updateRatePlanSchema = ratePlanSchema.partial();

// ── Knowledge base ──
export const kbArticleSchema = z.object({
  title: z.string().trim().min(2).max(200),
  body: z.string().trim().min(2).max(5000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  isActive: z.boolean().default(true),
});
export const updateKbArticleSchema = kbArticleSchema.partial();
export const kbTestSchema = z.object({ question: z.string().trim().min(2).max(500) });

// ── Customers ──
export const customerQuery = z.object({
  q: z.string().trim().max(80).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export const updateCustomerSchema = z.object({
  name: z.string().trim().max(120).nullable().optional(),
  email: email.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  optInSms: z.boolean().optional(),
  optInMarketing: z.boolean().optional(),
});

// ── Conversations ──
export const conversationsQuery = z.object({
  mode: z.enum(['AI', 'HUMAN']).optional(),
  status: z.enum(['open', 'closed']).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const staffReplySchema = z.object({ text: z.string().trim().min(1).max(4000) });

// ── Availability + bookings ──
export const slotAvailabilityQuery = z.object({
  serviceId: uuid,
  date: isoDate,
  staffId: uuid.optional(),
});
export const roomAvailabilityQuery = z.object({
  roomTypeId: uuid.optional(),
  checkIn: isoDate,
  checkOut: isoDate,
  guests: z.coerce.number().int().min(1).max(20).default(1),
  units: z.coerce.number().int().min(1).max(20).default(1),
});

export const slotBookingInput = z.object({
  kind: z.literal('slot'),
  serviceId: uuid,
  startsAt: isoDateTime,
  resourceId: uuid.optional(),
});
export const stayBookingInput = z.object({
  kind: z.literal('stay'),
  roomTypeId: uuid,
  checkIn: isoDate,
  checkOut: isoDate,
  guests: z.number().int().min(1).max(20).default(1),
  units: z.number().int().min(1).max(20).default(1),
});
export const bookingTarget = z.discriminatedUnion('kind', [slotBookingInput, stayBookingInput]);
export type BookingTarget = z.infer<typeof bookingTarget>;

export const adminCreateBookingSchema = z.object({
  customer: z.object({ phone: phoneE164, name: z.string().trim().min(1).max(120).optional() }),
  target: bookingTarget,
  notes: z.string().max(1000).optional(),
});
export const adminUpdateBookingSchema = z.object({
  status: z.enum(['CHECKED_IN', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).optional(),
  notes: z.string().max(1000).nullable().optional(),
  reschedule: bookingTarget.optional(),
  reason: z.string().max(300).optional(),
});
export const bookingsQuery = z.object({
  /** Defaults: today → today + 30 days (tenant timezone) */
  from: isoDate.optional(),
  to: isoDate.optional(),
  resourceId: uuid.optional(),
  status: z.enum(['CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).optional(),
});

// ── Queue ──
export const adminJoinQueueSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: phoneE164,
  serviceId: uuid.optional(),
});
export const queueSettingsSchema = z
  .object({
    queueEnabled: z.boolean(),
    queuePaused: z.boolean(),
    queueHours: weeklyHours,
    queueDailyCap: z.number().int().min(1).max(1000),
    queueAlmostTurnAhead: z.number().int().min(1).max(20),
    queueNoShowGraceMin: z.number().int().min(1).max(60),
  })
  .partial();
export const callNextSchema = z.object({ serviceId: uuid.optional() });

// ── Public portal ──
export const otpSendSchema = z.object({ phone: phoneE164 });
export const otpVerifySchema = z.object({ phone: phoneE164, code: z.string().regex(/^\d{6}$/) });
export const publicCreateBookingSchema = z.object({
  otpToken: z.string().min(10),
  name: z.string().trim().min(1).max(120),
  target: bookingTarget,
  notes: z.string().max(1000).optional(),
});
export const publicRescheduleSchema = z.object({ target: bookingTarget });
export const publicJoinQueueSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: phoneE164,
  serviceId: uuid.optional(),
});

// ── Reports / platform ──
export const reportQuery = z.object({ from: isoDate, to: isoDate });

// ── P3 Hub platform admin (§5 super-admin, §16 plans + usage) ──
const month = z.string().regex(/^d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const cap = z.number().int().min(0).max(10_000_000).nullable();
const verticalEnum = z.enum(['hotel', 'salon', 'clinic', 'general_sme']);
const tenantStatusEnum = z.enum(['onboarding', 'active', 'suspended']);
const planCode = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{1,30}$/, 'Use 2–31 lowercase letters, numbers, - or _');

export const platformTenantsQuery = z.object({
  q: z.string().trim().max(120).optional(),
  status: tenantStatusEnum.optional(),
  vertical: verticalEnum.optional(),
  plan: z.string().max(31).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const platformCreateTenantSchema = z.object({
  business: z.object({
    name: z.string().trim().min(2).max(120),
    slug,
    vertical: verticalEnum,
    timezone: z.string().min(3).max(60).optional(),
  }),
  plan: planCode.optional(),
  owner: z.object({ email, name: z.string().trim().min(2).max(80).optional() }),
  internalNotes: z.string().max(5000).optional(),
});
export const platformTenantUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    timezone: z.string().min(3).max(60),
    plan: planCode,
    status: z.enum(['onboarding', 'active']),
    internalNotes: z.string().max(5000).nullable(),
  })
  .partial();
export const platformSuspendSchema = z.object({ reason: z.string().trim().min(3).max(500) });
export const platformDeleteTenantSchema = z.object({ confirmSlug: z.string().min(1) });
export const platformSupportSessionSchema = z.object({ reason: z.string().trim().min(3).max(300) });
export const platformInviteSchema = z.object({ email, role: z.enum(['owner', 'manager', 'staff']).default('owner') });

export const planSchema = z.object({
  code: planCode,
  name: z.string().trim().min(2).max(60),
  description: z.string().max(500).nullable().optional(),
  priceKobo: kobo,
  waMessageCap: cap.optional(),
  aiReplyCap: cap.optional(),
  staffSeatCap: z.number().int().min(1).max(1000).nullable().optional(),
  isActive: z.boolean().default(true),
});
export const updatePlanSchema = planSchema.partial().omit({ code: true });

export const usageQuery = z.object({ month: month.optional() });
export const usageHistoryQuery = z.object({ months: z.coerce.number().int().min(1).max(24).default(6) });

export const platformAdminCreateSchema = z.object({
  email,
  name: z.string().trim().min(2).max(80).optional(),
  /** Needed only when the person has no account yet */
  password: z.string().min(12).max(200).optional(),
});
export const platformUsersQuery = z.object({
  q: z.string().trim().max(120).optional(),
  platformAdmin: z.enum(['true', 'false']).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const platformAuditQuery = z.object({
  tenantId: uuid.optional(),
  actorUserId: uuid.optional(),
  /** Prefix match, e.g. "platform." or "booking." */
  action: z.string().max(80).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const platformFailedNotificationsQuery = z.object({
  tenantId: uuid.optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
