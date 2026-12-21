import { z } from 'zod';
import { positiveMoneySchema, unsignedMoneySchema } from './money.js';

export const bomLineInputSchema = z.object({
  componentItemId: z.uuid(),
  quantity: positiveMoneySchema,
  warehouseId: z.uuid().nullable(),
});

export const createBomRequestSchema = z.object({
  finishedItemId: z.uuid(),
  outputQuantity: positiveMoneySchema,
  lines: z.array(bomLineInputSchema).min(1).max(100),
});

export const bomLineSchema = z.object({
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  componentItemId: z.uuid(),
  componentSku: z.string(),
  componentName: z.string(),
  quantity: unsignedMoneySchema,
  warehouseId: z.uuid().nullable(),
});

export const bomSchema = z.object({
  id: z.uuid(),
  finishedItemId: z.uuid(),
  finishedSku: z.string(),
  finishedName: z.string(),
  outputQuantity: unsignedMoneySchema,
  versionNo: z.number().int().positive(),
  isActive: z.boolean(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  lines: z.array(bomLineSchema).min(1),
  idempotentReplay: z.boolean().optional(),
});

export const productionStatusSchema = z.enum(['planned', 'in_progress', 'completed', 'cancelled']);

export const productionOrderSchema = z.object({
  id: z.uuid(),
  orderNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  bomId: z.uuid(),
  finishedItemId: z.uuid(),
  finishedSku: z.string(),
  finishedName: z.string(),
  quantity: unsignedMoneySchema,
  warehouseId: z.uuid(),
  plannedDate: z.iso.date(),
  startedOn: z.iso.date().nullable(),
  completedOn: z.iso.date().nullable(),
  goodQuantity: unsignedMoneySchema.nullable(),
  scrapQuantity: unsignedMoneySchema.nullable(),
  status: productionStatusSchema,
  wipValue: unsignedMoneySchema,
  issueEntryId: z.uuid().nullable(),
  completeEntryId: z.uuid().nullable(),
  journalIssueId: z.uuid().nullable(),
  journalCompleteId: z.uuid().nullable(),
  cancelReason: z.string().nullable(),
  createdBy: z.uuid(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  idempotentReplay: z.boolean().optional(),
});

export const createProductionOrderRequestSchema = z.object({
  bomId: z.uuid(),
  quantity: positiveMoneySchema,
  warehouseId: z.uuid(),
  plannedDate: z.iso.date(),
});

export const startProductionRequestSchema = z.object({
  businessDate: z.iso.date(),
});

export const completeProductionRequestSchema = z.object({
  businessDate: z.iso.date(),
  goodQuantity: positiveMoneySchema,
  scrapQuantity: unsignedMoneySchema,
});

export const cancelProductionRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const productionListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(2147483647).optional(),
});

export type Bom = z.infer<typeof bomSchema>;
export type CreateBomRequest = z.infer<typeof createBomRequestSchema>;
export type ProductionOrder = z.infer<typeof productionOrderSchema>;
export type CreateProductionOrderRequest = z.infer<typeof createProductionOrderRequestSchema>;
export type StartProductionRequest = z.infer<typeof startProductionRequestSchema>;
export type CompleteProductionRequest = z.infer<typeof completeProductionRequestSchema>;
export type CancelProductionRequest = z.infer<typeof cancelProductionRequestSchema>;
export type ProductionListQuery = z.infer<typeof productionListQuerySchema>;
