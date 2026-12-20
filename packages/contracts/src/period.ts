import { z } from 'zod';

export const periodStatusSchema = z.enum(['open', 'hard_closed']);

export const fiscalPeriodSchema = z.object({
  id: z.uuid(),
  fiscalYear: z.number().int().min(1900).max(9999),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  status: periodStatusSchema,
  createdAt: z.iso.datetime(),
  idempotentReplay: z.boolean().optional(),
});

export const createFiscalPeriodRequestSchema = z
  .object({
    fiscalYear: z.number().int().min(2000).max(2200),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
  })
  .superRefine((period, context) => {
    if (period.endDate < period.startDate) {
      context.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'Period end date must not be before the start date',
      });
    }
  });

export const periodActionRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const fiscalPeriodParamsSchema = z.object({
  id: z.uuid(),
});

export type FiscalPeriod = z.infer<typeof fiscalPeriodSchema>;
export type CreateFiscalPeriodRequest = z.infer<typeof createFiscalPeriodRequestSchema>;
export type PeriodActionRequest = z.infer<typeof periodActionRequestSchema>;
