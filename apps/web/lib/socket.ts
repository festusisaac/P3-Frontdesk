'use client';
import { io, type Socket } from 'socket.io-client';
import { RT_NAMESPACE } from '@p3/shared';
import { API_URL } from './api';

/** Staff socket: joins the tenant's inbox / queue / bookings rooms (§12 Realtime). */
export function connectStaffSocket(accessToken: string): Socket {
  return io(`${API_URL}${RT_NAMESPACE}`, { auth: { token: accessToken }, transports: ['websocket'] });
}

/** Customer socket for the live queue status page. */
export function connectTicketSocket(ticketId: string, ticketToken: string): Socket {
  return io(`${API_URL}${RT_NAMESPACE}`, { auth: { ticketId, ticketToken }, transports: ['websocket'] });
}
