import { z } from 'zod';
import { Vertical } from './enums';

/** Shared zod schemas — the browser and the API validate with the same rules (§11.3). */

export const phoneE164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, 'Phone must be in international format, e.g. +2348012345678');

export const email = z.string().trim().toLowerCase().email();

export const slug = z
  .string()
  .trim()
  .min(3)
  .max(48)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Use lowercase letters, numbers and dashes');

export const paginationQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaginationQuery = z.infer<typeof paginationQuery>;

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email,
  password: z.string().min(10).max(200),
  phone: phoneE164.optional(),
  business: z.object({
    name: z.string().trim().min(2).max(120),
    slug,
    vertical: z.nativeEnum(Vertical),
  }),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({ email, password: z.string().min(1) });
export type LoginInput = z.infer<typeof loginSchema>;
