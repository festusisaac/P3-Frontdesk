'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import { RT_NAMESPACE, RtEvent } from '@p3/shared';
import { API_URL, getAccessToken, refreshSession } from './api';

/**
 * Staff socket: the server puts it in the tenant's inbox, queue and bookings rooms. The token is read
 * on every (re)connect, so a reconnect after the 15-minute access token expires still works.
 */
export function connectStaffSocket(): Socket {
  const socket = io(`${API_URL}${RT_NAMESPACE}`, {
    auth: (cb) => cb({ token: getAccessToken() }),
    transports: ['websocket'],
  });
  // The server drops sockets with a stale token: refresh, then let socket.io reconnect.
  // Give up after a few rejections in a row (e.g. the member was removed).
  let rejections = 0;
  socket.on('connect', () => {
    // A rejected socket connects, then is dropped by the server straight away.
    setTimeout(() => socket.connected && (rejections = 0), 2000);
  });
  socket.on('disconnect', (reason) => {
    if (reason !== 'io server disconnect' || ++rejections > 3) return;
    void refreshSession().then((s) => s && setTimeout(() => socket.connect(), 1000 * rejections));
  });
  return socket;
}

/** Customer socket for the live queue ticket page. */
export function connectTicketSocket(ticketId: string, ticketToken: string): Socket {
  return io(`${API_URL}${RT_NAMESPACE}`, { auth: { ticketId, ticketToken }, transports: ['websocket'] });
}

type Listener = (event: string, payload: unknown) => void;
const listeners = new Set<Listener>();

/** Subscribe to every realtime event while a component is mounted (used by the inbox). */
export function useRealtimeEvents(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l: Listener = (e, p) => ref.current(e, p);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
}

/**
 * Mounted once by the dashboard shell: keeps one socket per business and refreshes the matching
 * TanStack queries when the server says something changed.
 */
export function useStaffRealtime(tenantId: string | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!tenantId) return;
    const socket = connectStaffSocket();
    const on = (event: string, keys: string[][]) =>
      socket.on(event, (payload: unknown) => {
        for (const k of keys) void qc.invalidateQueries({ queryKey: k });
        for (const l of listeners) l(event, payload);
      });
    on(RtEvent.messageCreated, [['conversations'], ['messages']]);
    on(RtEvent.conversationUpdated, [['conversations'], ['messages']]);
    on(RtEvent.bookingUpdated, [['bookings'], ['booking'], ['home']]);
    on(RtEvent.queueUpdated, [['queue']]);
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [tenantId, qc]);
}
