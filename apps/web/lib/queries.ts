'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { Service, Tenant } from './types';

export interface Resource {
  id: string;
  type: 'room_category' | 'staff' | 'chair' | 'consult_slot';
  name: string;
  description: string | null;
  totalUnits: number | null;
  capacity: number | null;
  isActive: boolean;
  photos: string[];
  userId: string | null;
  resourceServices: { serviceId: string }[];
  ratePlans: RatePlan[];
  availabilityRules: { id: string; weekday: number; startTime: string; endTime: string }[];
}
export interface RatePlan {
  id: string;
  resourceId: string;
  name: string;
  nightlyPriceKobo: number;
  weekdays: number[];
  validFrom: string | null;
  validTo: string | null;
  priority: number;
}
export interface KbArticle {
  id: string;
  title: string;
  body: string;
  tags: string[];
  isActive: boolean;
  updatedAt: string;
}

export const useTenant = () => useQuery({ queryKey: ['tenant'], queryFn: () => api<Tenant>('/admin/tenant') });
export const useServices = () => useQuery({ queryKey: ['services'], queryFn: () => api<Service[]>('/admin/services') });
export const useResources = () => useQuery({ queryKey: ['resources'], queryFn: () => api<Resource[]>('/admin/resources') });
export const useKb = () => useQuery({ queryKey: ['kb'], queryFn: () => api<KbArticle[]>('/admin/kb') });
