import { z } from 'zod';

const year = z.number().int().min(1900).max(9999);
const balance = z.object({ code: z.string(), name: z.string(), debit: z.string(), credit: z.string() });
const result = z.object({ year, closeId: z.uuid(), journalId: z.uuid().nullable(), net: z.string() });
export const yearQuery = z.object({ year: z.coerce.number().int().min(1900).max(9999) });
export const yearCommand = z.object({
  year,
  action: z.enum(['close', 'reopen']),
  reason: z.string().trim().min(3).max(500),
  version: z.string().regex(/^[a-f0-9]{64}$/),
});
export const yearResult = result.extend({ idempotentReplay: z.boolean() });
export const yearReport = result.extend({
  closeId: z.uuid().nullable(),
  start: z.iso.date(),
  end: z.iso.date(),
  next: z.iso.date(),
  unmatched: z.number().int(),
  lines: z.array(balance),
  opening: z.array(balance),
  issues: z.array(z.string()),
  version: z.string(),
  currency: z.string(),
  history: z.array(
    z.object({
      closedAt: z.string(),
      reason: z.string(),
      journalId: z.uuid().nullable(),
      reopenedAt: z.string().nullable(),
      reopenReason: z.string().nullable(),
      reversalId: z.uuid().nullable(),
      net: z.string(),
    }),
  ),
});
export type YearReport = z.infer<typeof yearReport>;
export type YearCommand = z.infer<typeof yearCommand>;
