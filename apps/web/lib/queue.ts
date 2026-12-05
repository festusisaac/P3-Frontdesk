'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { Booking, Customer } from './types';

export interface Ticket {
  id: string;
  ticketNo: string;
  status: 'WAITING' | 'CALLED' | 'SERVING' | 'DONE' | 'NO_SHOW' | 'CANCELLED';
  channel: string;
  requeued: boolean;
  joinedAt: string;
  calledAt: string | null;
  servedAt: string | null;
  doneAt: string | null;
  customer: Pick<Customer, 'id' | 'name' | 'phoneE164'>;
  service: { id: string; name: string } | null;
  position?: number;
  wait?: { minutes: number; low: number; high: number; text: string };
}
export interface QueueBoard {
  date: string;
  timezone: string;
  settings: { queueEnabled: boolean; queuePaused: boolean; queueDailyCap: number; queueAlmostTurnAhead: number; queueNoShowGraceMin: number };
  open: { open: boolean; reason: string | null; ticketsToday: number; cap: number };
  columns: { waiting: Ticket[]; called: Ticket[]; serving: Ticket[] };
  finished: Ticket[];
  upcomingBookings: Booking[];
  activeServers: number;
}

/** Shared by the board and the TV display; the realtime socket refreshes it on every queue change. */
export const useQueueBoard = (refetchInterval = 30_000) =>
  useQuery({ queryKey: ['queue', 'board'], queryFn: () => api<QueueBoard>('/admin/queue'), refetchInterval });

/** Minutes between two times, rounded. */
export const minutesBetween = (a: string, b: string | Date = new Date()) => Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000));
