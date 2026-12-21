import { z } from 'zod';
import { accountTypeSchema } from './journal.js';

// A six-place ledger amount times an eight-place rate can have 14 decimals.
const reportAmount = z.string().regex(/^-?\d+(?:\.\d{1,14})?$/);
const currencyCode = z.string().regex(/^[A-Z]{3}$/);
export const rateInputSchema = z.strictObject({
  currency: currencyCode,
  effectiveFrom: z.iso.date(),
  rate: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,8})?$/)
    .refine((v) => /[1-9]/.test(v), 'Enter a positive rate'),
  source: z.string().trim().min(1).max(160),
});
export const reportingRateSchema = rateInputSchema.extend({
  id: z.uuid(),
  baseCurrency: currencyCode,
  recordedAt: z.iso.datetime(),
  idempotentReplay: z.boolean().optional(),
});
export const rateBookSchema = z.object({ baseCurrency: currencyCode, rates: z.array(reportingRateSchema) });
const translationFields = {
  baseCurrency: currencyCode,
  rateMethod: z.enum(['base', 'posting-date', 'closing']),
  rates: z.array(reportingRateSchema),
};
export type RateInput = z.infer<typeof rateInputSchema>;
export type ReportingRate = z.infer<typeof reportingRateSchema>;

export const statementRowSchema = z.object({
  accountId: z.uuid(),
  code: z.string(),
  name: z.string(),
  type: accountTypeSchema,
  amount: reportAmount,
});

export const profitAndLossQuerySchema = z
  .object({
    currency: currencyCode.optional(),
    from: z.iso.date(),
    to: z.iso.date(),
  })
  .superRefine((range, context) => {
    if (range.to < range.from) {
      context.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'Report end date must not be before the start date',
      });
    }
  });

export const profitAndLossSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  ...translationFields,
  currency: currencyCode,
  revenue: z.array(statementRowSchema),
  expenses: z.array(statementRowSchema),
  totals: z.object({
    revenue: reportAmount,
    expenses: reportAmount,
    netIncome: reportAmount,
  }),
});

export const balanceSheetQuerySchema = z.object({
  currency: currencyCode.optional(),
  asOf: z.iso.date(),
});

export const balanceSheetSchema = z.object({
  asOf: z.iso.date(),
  ...translationFields,
  currency: currencyCode,
  assets: z.array(statementRowSchema),
  liabilities: z.array(statementRowSchema),
  equity: z.array(statementRowSchema),
  currentEarnings: reportAmount,
  totals: z.object({
    assets: reportAmount,
    liabilities: reportAmount,
    equity: reportAmount,
    liabilitiesAndEquity: reportAmount,
  }),
  balanced: z.boolean(),
});

export type StatementRow = z.infer<typeof statementRowSchema>;
export type ProfitAndLoss = z.infer<typeof profitAndLossSchema>;
export type BalanceSheet = z.infer<typeof balanceSheetSchema>;
export type ProfitAndLossQuery = z.infer<typeof profitAndLossQuerySchema>;
export type BalanceSheetQuery = z.infer<typeof balanceSheetQuerySchema>;
