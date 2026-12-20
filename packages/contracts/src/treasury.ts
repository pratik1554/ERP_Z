import { z } from 'zod';
import { positiveMoneySchema, signedMoneySchema } from './money.js';

export const statementRow = z.strictObject({
  date: z.iso.date(),
  reference: z.string().trim().min(1).max(100),
  amount: signedMoneySchema.refine((v) => /[1-9]/.test(v), 'Amount must be nonzero'),
});
const account = { accountId: z.uuid() };
const statement = { ...account, statementId: z.uuid() };
const item = { ...statement, itemId: z.uuid() };
export const bankRequest = z.strictObject({
  command: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('account'),
      code: z.string().regex(/^10[0-9]{2}$/),
      name: z.string().trim().min(1).max(100),
    }),
    z.strictObject({
      kind: z.literal('transfer'),
      ...account,
      toAccountId: z.uuid(),
      amount: positiveMoneySchema,
      date: z.iso.date(),
      reference: z.string().trim().min(1).max(100),
    }),
    z.strictObject({
      kind: z.literal('import'),
      ...account,
      from: z.iso.date(),
      to: z.iso.date(),
      opening: signedMoneySchema,
      closing: signedMoneySchema,
      rows: z.array(statementRow).max(1000),
    }),
    z.strictObject({ kind: z.enum(['auto', 'finalize', 'discard']), ...statement }),
    z.strictObject({ kind: z.literal('match'), ...item, lineId: z.uuid() }),
    z.strictObject({ kind: z.enum(['fee', 'interest', 'unmatch']), ...item }),
  ]),
});
export const bankResult = z.object({
  ...account,
  statementId: z.uuid().nullable(),
  itemId: z.uuid().nullable(),
  journalId: z.uuid().nullable(),
  lineId: z.uuid().nullable(),
  autoMatched: z.number().int(),
  idempotentReplay: z.boolean(),
});
export const bankQuery = z.object({
  accountId: z.uuid().optional(),
  statementId: z.uuid().optional(),
  offset: z.coerce.number().int().min(0).max(10000000).optional(),
});
const bookLine = z.object({
  id: z.uuid(),
  date: z.iso.date(),
  description: z.string(),
  reference: z.string().nullable(),
  journal: z.string(),
  amount: signedMoneySchema,
});
export const bankReport = z.object({
  bookBalance: z.string(),
  outstanding: z.string(),
  adjustedBalance: z.string(),
  difference: z.string(),
  rows: z.array(
    statementRow.extend({
      id: z.uuid(),
      lineId: z.uuid().nullable(),
      method: z.string().nullable(),
      journal: z.string().nullable(),
    }),
  ),
  openLines: z.array(bookLine),
});
export const bankWorkspace = z.object({
  currency: z.string(),
  accounts: z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), balance: z.string() })),
  statements: z.array(
    z.object({
      id: z.uuid(),
      from: z.iso.date(),
      to: z.iso.date(),
      opening: z.string(),
      closing: z.string(),
      finalizedAt: z.string().nullable(),
    }),
  ),
  report: bankReport.nullable(),
  ledger: z.array(bookLine.extend({ matched: z.boolean() })),
  count: z.number().int(),
});
export type BankCommand = z.infer<typeof bankRequest>['command'];
export type BankWorkspace = z.infer<typeof bankWorkspace>;
