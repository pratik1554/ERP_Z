import { z } from 'zod';
import { positiveMoneySchema, signedMoneySchema, unsignedMoneySchema } from './money.js';

const codePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/;
const skuPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export const warehouseSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
});

export const createWarehouseRequestSchema = z.object({
  code: z.string().trim().regex(codePattern, 'Use 1-20 letters, digits, hyphens or underscores'),
  name: z.string().trim().min(1).max(120),
});

export const itemSchema = z.object({
  id: z.uuid(),
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
});

export const createItemRequestSchema = z.object({
  sku: z.string().trim().regex(skuPattern, 'Use 1-32 letters, digits, dots, hyphens or underscores'),
  name: z.string().trim().min(1).max(200),
  unit: z.string().trim().min(1).max(20),
});

export const stockEntryTypeSchema = z.enum(['receipt', 'issue', 'transfer']);

export const stockEntryLineInputSchema = z.object({
  itemId: z.uuid(),
  warehouseId: z.uuid(),
  toWarehouseId: z.uuid().nullable(),
  quantity: positiveMoneySchema,
  unitCost: unsignedMoneySchema.optional(),
  description: z.string().trim().max(500).nullable(),
});

export const createStockEntryRequestSchema = z
  .object({
    businessDate: z.iso.date(),
    entryType: stockEntryTypeSchema,
    description: z.string().trim().min(1).max(500),
    reference: z.string().trim().max(100).nullable(),
    lines: z.array(stockEntryLineInputSchema).min(1).max(100),
  })
  .superRefine((entry, context) => {
    entry.lines.forEach((line, index) => {
      if (entry.entryType === 'receipt' && line.unitCost === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['lines', index, 'unitCost'],
          message: 'A receipt requires a unit cost',
        });
      }
      if (entry.entryType === 'transfer') {
        if (!line.toWarehouseId) {
          context.addIssue({
            code: 'custom',
            path: ['lines', index, 'toWarehouseId'],
            message: 'A destination warehouse is required for a transfer',
          });
        } else if (line.toWarehouseId === line.warehouseId) {
          context.addIssue({
            code: 'custom',
            path: ['lines', index, 'toWarehouseId'],
            message: 'Source and destination warehouses must differ',
          });
        }
      } else if (line.toWarehouseId) {
        context.addIssue({
          code: 'custom',
          path: ['lines', index, 'toWarehouseId'],
          message: 'Only transfers may specify a destination warehouse',
        });
      }
    });
  });

export const stockEntryLineSchema = z.object({
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  itemId: z.uuid(),
  warehouseId: z.uuid(),
  quantity: signedMoneySchema,
  lineValue: signedMoneySchema.nullable().default(null),
  unitCost: unsignedMoneySchema,
  description: z.string().nullable(),
});

export const stockEntrySchema = z.object({
  id: z.uuid(),
  journalEntryId: z.uuid().nullable().default(null),
  entryNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  businessDate: z.iso.date(),
  entryType: stockEntryTypeSchema,
  description: z.string(),
  reference: z.string().nullable(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
  lines: z.array(stockEntryLineSchema).min(1),
});

export const postStockEntryResponseSchema = z.object({
  entry: stockEntrySchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const stockEntryListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const stockBalanceSchema = z.object({
  itemId: z.uuid(),
  sku: z.string(),
  itemName: z.string(),
  unit: z.string(),
  warehouseId: z.uuid(),
  warehouseCode: z.string(),
  warehouseName: z.string(),
  quantity: unsignedMoneySchema,
  stockValue: unsignedMoneySchema.nullable(),
  averageCost: unsignedMoneySchema.nullable(),
  updatedAt: z.iso.datetime(),
});

export type Warehouse = z.infer<typeof warehouseSchema>;
export type CreateWarehouseRequest = z.infer<typeof createWarehouseRequestSchema>;
export type Item = z.infer<typeof itemSchema>;
export type CreateItemRequest = z.infer<typeof createItemRequestSchema>;
export type StockEntryType = z.infer<typeof stockEntryTypeSchema>;
export type CreateStockEntryRequest = z.infer<typeof createStockEntryRequestSchema>;
export type StockEntry = z.infer<typeof stockEntrySchema>;
export type PostStockEntryResponse = z.infer<typeof postStockEntryResponseSchema>;
export type StockEntryListQuery = z.infer<typeof stockEntryListQuerySchema>;
export type StockBalance = z.infer<typeof stockBalanceSchema>;
