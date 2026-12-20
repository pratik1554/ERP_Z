import { z } from 'zod';
import { isZeroMoney, positiveMoneySchema, signedMoneySchema, unsignedMoneySchema } from './money.js';

export const accountTypeSchema = z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']);

export const journalLineInputSchema = z
  .object({
    accountId: z.uuid(),
    debit: unsignedMoneySchema,
    credit: unsignedMoneySchema,
    description: z.string().max(500).nullable(),
  })
  .superRefine((line, context) => {
    const debitZero = isZeroMoney(line.debit);
    const creditZero = isZeroMoney(line.credit);

    if (debitZero === creditZero) {
      context.addIssue({
        code: 'custom',
        message: 'Exactly one of debit or credit must be greater than zero',
      });
    }
  });

export const postJournalRequestSchema = z.object({
  businessDate: z.iso.date(),
  description: z.string().trim().min(1).max(500),
  currency: z.string().regex(/^[A-Z]{3}$/),
  lines: z.array(journalLineInputSchema).min(2).max(100),
});

export const reverseJournalRequestSchema = z.object({
  businessDate: z.iso.date(),
  reason: z.string().trim().min(3).max(500),
});

export const journalIdParamsSchema = z.object({
  id: z.uuid(),
});

export const journalListQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const trialBalanceQuerySchema = z.object({
  asOf: z.iso.date(),
});

export const journalLineSchema = z.object({
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  accountId: z.uuid(),
  debit: unsignedMoneySchema,
  credit: unsignedMoneySchema,
  description: z.string().nullable(),
});

export const journalEntrySchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  entryNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  businessDate: z.iso.date(),
  description: z.string(),
  currency: z.string().length(3),
  reversesEntryId: z.uuid().nullable(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
  lines: z.array(journalLineSchema).min(2),
});

export const postJournalResponseSchema = z.object({
  journal: journalEntrySchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const accountSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  type: accountTypeSchema,
  isActive: z.boolean(),
  description: z.string().nullable().optional(),
  version: z.number().int().optional(),
});

export const createAccountRequestSchema = z.object({
  code: z.string().trim().regex(/^[0-9A-Za-z][0-9A-Za-z_-]{0,19}$/, 'Use 1-20 letters, digits, hyphens or underscores'),
  name: z.string().trim().min(1).max(160),
  type: accountTypeSchema,
  description: z.string().trim().max(500).nullable(),
});

export const updateAccountRequestSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const trialBalanceRowSchema = z.object({
  accountId: z.uuid(),
  code: z.string(),
  name: z.string(),
  type: accountTypeSchema,
  debit: unsignedMoneySchema,
  credit: unsignedMoneySchema,
  balance: signedMoneySchema,
});

export const trialBalanceSchema = z.object({
  asOf: z.iso.date(),
  currency: z.string().length(3),
  rows: z.array(trialBalanceRowSchema),
  totals: z.object({
    debit: unsignedMoneySchema,
    credit: unsignedMoneySchema,
  }),
  balanced: z.boolean(),
});

export type PostJournalRequest = z.infer<typeof postJournalRequestSchema>;
export type ReverseJournalRequest = z.infer<typeof reverseJournalRequestSchema>;
export type JournalEntry = z.infer<typeof journalEntrySchema>;
export type JournalListQuery = z.infer<typeof journalListQuerySchema>;
export type PostJournalResponse = z.infer<typeof postJournalResponseSchema>;
export type Account = z.infer<typeof accountSchema>;
export type CreateAccountRequest = z.infer<typeof createAccountRequestSchema>;
export type UpdateAccountRequest = z.infer<typeof updateAccountRequestSchema>;
export type TrialBalance = z.infer<typeof trialBalanceSchema>;
export type TrialBalanceQuery = z.infer<typeof trialBalanceQuerySchema>;
