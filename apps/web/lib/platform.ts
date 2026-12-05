'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface Plan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  priceKobo: number;
  waMessageCap: number | null;
  aiReplyCap: number | null;
  staffSeatCap: number | null;
  isActive: boolean;
  tenantCount: number;
}
export interface UsageRow {
  tenant: { id: string; name: string; slug: string; vertical: string; status: string };
  plan: { code: string; name: string; waMessageCap: number | null; aiReplyCap: number | null };
  whatsapp: { total: number; templates: number; service: number };
  sms: number;
  aiReplies: number;
  tokens: { in: number; out: number };
  bookings: number;
  percent: { whatsapp: number | null; ai: number | null };
}
export interface Usage {
  month: string;
  totals: { whatsapp: number; templates: number; sms: number; aiReplies: number; tokensIn: number; tokensOut: number; bookings: number };
  tenants: UsageRow[];
}
export interface TenantListItem {
  id: string;
  name: string;
  slug: string;
  vertical: string;
  status: 'onboarding' | 'active' | 'suspended';
  plan: { code: string; name: string };
  createdAt: string;
  suspendedAt: string | null;
  whatsapp: { connected: boolean; displayPhone: string | null; templatesEnabled: boolean };
  counts: { memberships: number; bookings: number; customers: number };
}
export interface TenantDetail {
  id: string;
  name: string;
  slug: string;
  vertical: string;
  timezone: string;
  status: 'onboarding' | 'active' | 'suspended';
  suspendedAt: string | null;
  suspendedReason: string | null;
  internalNotes: string | null;
  createdAt: string;
  publicUrl: string;
  plan: { code: string; name: string; priceKobo: number; waMessageCap: number | null; aiReplyCap: number | null; staffSeatCap: number | null };
  usage: { month: string; whatsapp: { total: number }; sms: number; aiReplies: number; bookings: number; conversations: number; queueTickets: number };
  percent: { whatsapp: number | null; ai: number | null };
  seats: { used: number; pendingInvites: number; cap: number | null };
  settings: { city: string | null; address: string | null } | null;
  whatsapp: { connected: boolean; displayPhone: string | null; templatesEnabled: boolean; billing: { status: string; error: string | null } };
  members: { id: string; role: string; user: { id: string; name: string | null; email: string; lastLoginAt: string | null; disabledAt: string | null } }[];
  invites: { id: string; email: string; role: string; expiresAt: string }[];
  counts: { bookings: number; customers: number; conversations: number; services: number; resources: number; kbArticles: number };
  lastActivityAt: string | null;
  checklist: Record<string, boolean>;
}
export interface AuditLog {
  id: string;
  action: string;
  entity: string;
  diff: unknown;
  createdAt: string;
  actorUser: { id: string; name: string | null; email: string } | null;
}

export const usePlans = () => useQuery({ queryKey: ['platform', 'plans'], queryFn: () => api<Plan[]>('/platform/plans') });
/** This month's usage for every business. (No month is sent: the shared month check is broken, see the hand-over notes.) */
export const useUsage = () => useQuery({ queryKey: ['platform', 'usage'], queryFn: () => api<Usage>('/platform/usage') });

/** ₦465k, ₦1.2m */
export function nairaShort(kobo: number) {
  const n = kobo / 100;
  if (n >= 1_000_000) return `₦${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}m`;
  if (n >= 10_000) return `₦${Math.round(n / 1_000)}k`;
  return `₦${n.toLocaleString('en-GB')}`;
}
export const count = (n: number) => n.toLocaleString('en-GB');
export const capText = (cap: number | null) => (cap == null ? 'Unlimited' : count(cap));

/** Plain words for audit actions, e.g. "platform.tenant.suspend" → "Suspended". */
const ACTION: Record<string, string> = {
  'platform.tenant.create': 'Business created',
  'platform.tenant.update': 'Business details changed',
  'platform.tenant.suspend': 'Suspended',
  'platform.tenant.reactivate': 'Reactivated',
  'platform.support_session': 'Support session opened',
  'platform.team.invite': 'Invite sent by P3 Hub',
  'platform.tenant.enter': 'P3 Hub opened the business',
  'platform.usage_alert': 'Usage alert',
  'platform.whatsapp.connect': 'WhatsApp connected by P3 Hub',
  'integration.whatsapp.save': 'WhatsApp details saved',
  'integration.whatsapp.embedded_signup': 'WhatsApp connected',
  'whatsapp.templates.submit': 'Templates sent to Meta',
  'whatsapp.template.status': 'Template status changed',
  'team.invite': 'Team member invited',
  'team.invite_accepted': 'Team member joined',
  'team.remove': 'Team member removed',
  'kb.create': 'Answer added',
  'kb.update': 'Answer changed',
  'conversation.handoff': 'Chat handed to staff',
  'conversation.release': 'Chat given back to AI',
  'catalog.service.create': 'Service added',
  'catalog.service.update': 'Service changed',
  'catalog.service.delete': 'Service removed',
  'catalog.resource.create': 'Staff or room added',
  'catalog.resource.update': 'Staff or room changed',
  'catalog.blackout.create': 'Time off added',
  'tenant.update': 'Settings changed',
  'queue.settings': 'Queue settings changed',
  'customer.erase': 'Customer erased (NDPA)',
  'whatsapp.connect': 'WhatsApp connected',
};
export function actionLabel(a: string) {
  if (ACTION[a]) return ACTION[a];
  const words = a.replace(/^platform\./, '').replace(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
