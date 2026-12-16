import { z } from 'zod';
import { accountTypeSchema } from './journal.js';
import { signedMoneySchema } from './money.js';

export const statementRowSchema = z.object({
  accountId: z.uuid(),
  code: z.string(),
  name: z.string(),
  type: accountTypeSchema,
  amount: signedMoneySchema,
});

export const profitAndLossQuerySchema = z
  .object({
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
  currency: z.string().length(3),
  revenue: z.array(statementRowSchema),
  expenses: z.array(statementRowSchema),
  totals: z.object({
    revenue: signedMoneySchema,
    expenses: signedMoneySchema,
    netIncome: signedMoneySchema,
  }),
});

export const balanceSheetQuerySchema = z.object({
  asOf: z.iso.date(),
});

export const balanceSheetSchema = z.object({
  asOf: z.iso.date(),
  currency: z.string().length(3),
  assets: z.array(statementRowSchema),
  liabilities: z.array(statementRowSchema),
  equity: z.array(statementRowSchema),
  currentEarnings: signedMoneySchema,
  totals: z.object({
    assets: signedMoneySchema,
    liabilities: signedMoneySchema,
    equity: signedMoneySchema,
    liabilitiesAndEquity: signedMoneySchema,
  }),
  balanced: z.boolean(),
});

export type StatementRow = z.infer<typeof statementRowSchema>;
export type ProfitAndLoss = z.infer<typeof profitAndLossSchema>;
export type BalanceSheet = z.infer<typeof balanceSheetSchema>;
export type ProfitAndLossQuery = z.infer<typeof profitAndLossQuerySchema>;
export type BalanceSheetQuery = z.infer<typeof balanceSheetQuerySchema>;
