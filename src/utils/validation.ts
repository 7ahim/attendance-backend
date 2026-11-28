import { z } from 'zod';
import { isRealDate } from './time';

// Routes that take no body reject any extra fields.
export const emptyBody = z.object({}).strict();

// /something/:id where id must be a UUID.
export const idParams = z.object({ id: z.string().uuid() }).strict();

export const dateString = z.string().refine(isRealDate, 'must be a valid date in YYYY-MM-DD format');

export const pagination = {
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
};

export const fromBeforeTo = (value: { from?: string; to?: string }): boolean =>
  !value.from || !value.to || value.from <= value.to;
