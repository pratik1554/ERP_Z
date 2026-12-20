import { z } from 'zod';
import { positiveMoneySchema, unsignedMoneySchema } from './money.js';

const kind = z.enum(['purchase_return', 'sales_return', 'supplier_debit', 'customer_credit']);
const side = z.enum(['purchase', 'sales']);
const fields = {
  kind,
  sourceLineId: z.uuid(),
  invoiceId: z.uuid().nullable(),
  businessDate: z.iso.date(),
  reason: z.string().trim().min(3).max(500),
  quantity: positiveMoneySchema.nullable(),
};

export const createAdjustmentSchema = z
  .strictObject({ ...fields, amount: positiveMoneySchema.nullable() })
  .superRefine((input, ctx) => {
    const physical = input.kind.endsWith('_return');
    if (
      physical
        ? !input.quantity || input.amount !== null
        : !input.amount || input.quantity !== null || !input.invoiceId
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Supply a quantity for a return or an invoiced amount for a note',
      });
    }
  });

export const adjustmentSchema = z.object({
  ...fields,
  id: z.uuid(),
  sourceId: z.uuid(),
  number: z.number().int(),
  fiscalYear: z.number().int(),
  sourceLabel: z.string(),
  party: z.string(),
  description: z.string(),
  invoiceLabel: z.string().nullable(),
  returnId: z.uuid().nullable(),
  stockEntryId: z.uuid().nullable(),
  journalEntryId: z.uuid().nullable(),
  amount: unsignedMoneySchema,
  taxAmount: unsignedMoneySchema.default('0.000000'),
  stockValue: unsignedMoneySchema,
  applied: unsignedMoneySchema,
  refundDue: unsignedMoneySchema,
  createdBy: z.uuid(),
});
export const postAdjustmentResponseSchema = z.object({
  document: adjustmentSchema,
  note: adjustmentSchema.nullable(),
  idempotentReplay: z.boolean(),
});
export const adjustmentQuerySchema = z.object({
  side,
  mode: z.enum(['return', 'note']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(2147483647).optional(),
});
export const adjustmentSourceSchema = z.object({
  side,
  sourceId: z.uuid(),
  sourceLineId: z.uuid(),
  party: z.string(),
  description: z.string(),
  sourceNumber: z.number().int(),
  fiscalYear: z.number().int(),
  lineNumber: z.number().int(),
  earliest: z.iso.date(),
  invoiceId: z.uuid().nullable(),
  invoiceLabel: z.string().nullable(),
  remaining: unsignedMoneySchema,
  price: unsignedMoneySchema,
  adjustable: unsignedMoneySchema.nullable(),
  taxRate: unsignedMoneySchema.nullable(),
  taxCode: z.string().nullable(),
  warehouseId: z.uuid().nullable(),
});
export type AdjustmentSource = z.infer<typeof adjustmentSourceSchema>;
export type CreateAdjustment = z.infer<typeof createAdjustmentSchema>;
