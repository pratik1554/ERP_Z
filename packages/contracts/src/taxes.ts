import { z } from 'zod';
import { signedMoneySchema, unsignedMoneySchema } from './money.js';

const percentage = z
  .string()
  .regex(
    /^(?:(?:0|[1-9]\d?)(?:\.\d{1,4})?|100(?:\.0{1,4})?)$/,
    'Enter a percentage from 0 to 100 with up to four decimals',
  );
// Domestic, ordinary goods only. Excludes UTGST jurisdictions and special supplies.
const state = z.enum(['01','02','03','05','06','07','08','09','10','11','12','13','14','15','16','17','18','19','20','21','22','23','24','27','29','30','32','33','34','36','37']);
export const invoiceTaxOptions = {
  gst: z.strictObject({supplier:state, place:state}).optional(),
  lineTaxes: z.record(z.uuid(),z.uuid()).optional(),
};

export const taxFields = {
  taxCodeId: z.uuid().nullable().default(null),
  taxCode: z.string().nullable().default(null),
  taxRate: percentage.nullable().default(null),
  taxAmount: unsignedMoneySchema.default('0.000000'),
};
export const rateSchema = z.object({
  id: z.uuid(),
  taxCodeId: z.uuid(),
  code: z.string(),
  name: z.string(),
  rate: percentage,
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date().nullable(),
});
export const scheduleRateSchema = z
  .strictObject({
    taxCodeId: z.uuid().nullable(),
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{1,20}$/)
      .nullable(),
    name: z.string().trim().min(1).max(160).nullable(),
    rate: percentage,
    effectiveFrom: z.iso.date(),
    effectiveTo: z.iso.date().nullable(),
    supersede: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.effectiveTo && v.effectiveTo < v.effectiveFrom)
      ctx.addIssue({ code: 'custom', message: 'End date precedes start date' });
    if (v.taxCodeId ? v.code !== null || v.name !== null : !v.code || !v.name || v.supersede)
      ctx.addIssue({ code: 'custom', message: 'Choose a code or supply a new code and name' });
  });
export const postedRateSchema = rateSchema.extend({
  replacedRateId: z.uuid().nullable(),
  idempotentReplay: z.boolean(),
});
export const taxQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    offset: z.coerce.number().int().min(0).max(2147483647).optional(),
  })
  .refine((q) => q.from <= q.to, 'End date precedes start date');
const entry = z.object({
  id: z.uuid(),
  direction: z.enum(['input', 'output']),
  sourceType: z.enum(['purchase_invoice', 'sales_invoice', 'customer_credit', 'supplier_debit']),
  sourceId: z.uuid(),
  sourceLabel: z.string(),
  party: z.string(),
  supplierState: z.string().nullable(),
  placeOfSupply: z.string().nullable(),
  cgst: signedMoneySchema.nullable(),
  sgst: signedMoneySchema.nullable(),
  igst: signedMoneySchema.nullable(),
  businessDate: z.iso.date(),
  taxCode: z.string(),
  taxRate: percentage,
  taxableAmount: signedMoneySchema,
  taxAmount: signedMoneySchema,
  journalEntryId: z.uuid(),
  reversalOf: z.uuid().nullable(),
});
const total = z.string().regex(/^-?\d+(?:\.\d{1,6})?$/);
export const taxReportSchema = z.object({
  currency: z.string(),
  inputTax: total,
  outputTax: total,
  netTax: total,
  inputLedger: total,
  outputLedger: total,
  count: z.number().int(),
  entries: z.array(entry),
});
export type TaxRate = z.infer<typeof rateSchema>;
