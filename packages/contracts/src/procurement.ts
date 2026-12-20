import { z } from 'zod';
import { positiveMoneySchema, unsignedMoneySchema } from './money.js';

const codePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/;

export const supplierSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  email: z.email().nullable(),
  paymentTermsDays: z.number().int().min(0).max(365),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
});

export const createSupplierRequestSchema = z.object({
  code: z.string().trim().regex(codePattern, 'Use 1-20 letters, digits, hyphens or underscores'),
  name: z.string().trim().min(1).max(160),
  email: z.email().max(254).nullable(),
  paymentTermsDays: z.number().int().min(0).max(365),
});

export const purchaseOrderStatusSchema = z.enum([
  'draft',
  'approved',
  'partially_received',
  'received',
  'cancelled',
]);

export const purchaseOrderLineInputSchema = z.object({
  itemId: z.uuid().nullable(),
  description: z.string().trim().min(1).max(500),
  quantity: positiveMoneySchema,
  unitPrice: unsignedMoneySchema,
});

export const createPurchaseOrderRequestSchema = z
  .object({
    supplierId: z.uuid(),
    businessDate: z.iso.date(),
    expectedDate: z.iso.date().nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    description: z.string().trim().min(1).max(500),
    lines: z.array(purchaseOrderLineInputSchema).min(1).max(100),
  })
  .superRefine((order, context) => {
    if (order.expectedDate && order.expectedDate < order.businessDate) {
      context.addIssue({
        code: 'custom',
        path: ['expectedDate'],
        message: 'Expected date must not be before the order date',
      });
    }
  });

export const purchaseOrderLineSchema = z.object({
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  itemId: z.uuid().nullable(),
  description: z.string(),
  quantity: unsignedMoneySchema,
  unitPrice: unsignedMoneySchema,
  lineTotal: unsignedMoneySchema,
  receivedQuantity: unsignedMoneySchema,
  remainingQuantity: unsignedMoneySchema,
});

export const purchaseOrderSchema = z.object({
  id: z.uuid(),
  orderNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  businessDate: z.iso.date(),
  expectedDate: z.iso.date().nullable(),
  supplierId: z.uuid(),
  currency: z.string().length(3),
  status: purchaseOrderStatusSchema,
  description: z.string(),
  totalAmount: unsignedMoneySchema,
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
  approvedBy: z.uuid().nullable(),
  approvedAt: z.iso.datetime().nullable(),
  cancelledBy: z.uuid().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  cancelReason: z.string().nullable(),
  lines: z.array(purchaseOrderLineSchema).min(1),
});

export const postPurchaseOrderResponseSchema = z.object({
  order: purchaseOrderSchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const purchaseOrderListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const purchaseOrderParamsSchema = z.object({
  id: z.uuid(),
});

export const cancelPurchaseOrderRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const goodsReceiptLineInputSchema = z.object({
  orderLineId: z.uuid(),
  quantity: positiveMoneySchema,
  warehouseId: z.uuid().nullable(),
});

export const createGoodsReceiptRequestSchema = z
  .object({
    businessDate: z.iso.date(),
    notes: z.string().trim().max(500).nullable(),
    lines: z.array(goodsReceiptLineInputSchema).min(1).max(100),
  })
  .superRefine((receipt, context) => {
    const seen = new Set<string>();
    receipt.lines.forEach((line, index) => {
      if (seen.has(line.orderLineId)) {
        context.addIssue({
          code: 'custom',
          path: ['lines', index, 'orderLineId'],
          message: 'Each purchase-order line may appear only once per receipt',
        });
      }
      seen.add(line.orderLineId);
    });
  });

export const goodsReceiptLineSchema = z.object({
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  orderLineId: z.uuid(),
  itemId: z.uuid().nullable(),
  description: z.string(),
  quantity: unsignedMoneySchema,
  unitCost: unsignedMoneySchema,
  warehouseId: z.uuid().nullable(),
});

export const goodsReceiptSchema = z.object({
  id: z.uuid(),
  receiptNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  orderId: z.uuid(),
  businessDate: z.iso.date(),
  notes: z.string().nullable(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
  lines: z.array(goodsReceiptLineSchema).min(1),
});

export const postGoodsReceiptResponseSchema = z.object({
  receipt: goodsReceiptSchema,
  orderStatus: purchaseOrderStatusSchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const goodsReceiptListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type Supplier = z.infer<typeof supplierSchema>;
export type CreateSupplierRequest = z.infer<typeof createSupplierRequestSchema>;
export type PurchaseOrderStatus = z.infer<typeof purchaseOrderStatusSchema>;
export type CreatePurchaseOrderRequest = z.infer<typeof createPurchaseOrderRequestSchema>;
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;
export type PostPurchaseOrderResponse = z.infer<typeof postPurchaseOrderResponseSchema>;
export type PurchaseOrderListQuery = z.infer<typeof purchaseOrderListQuerySchema>;
export type CancelPurchaseOrderRequest = z.infer<typeof cancelPurchaseOrderRequestSchema>;
export type CreateGoodsReceiptRequest = z.infer<typeof createGoodsReceiptRequestSchema>;
export type GoodsReceipt = z.infer<typeof goodsReceiptSchema>;
export type PostGoodsReceiptResponse = z.infer<typeof postGoodsReceiptResponseSchema>;
export type GoodsReceiptListQuery = z.infer<typeof goodsReceiptListQuerySchema>;
