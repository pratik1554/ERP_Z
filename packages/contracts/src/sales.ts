import { z } from 'zod';
import { taxFields, invoiceTaxOptions } from './taxes.js';
import { positiveMoneySchema, unsignedMoneySchema } from './money.js';
import { expectedVersionField, profileEntityFields, profileUpdateFields } from './master-data.js';

const codePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/;

export const customerSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  email: z.email().nullable(),
  paymentTermsDays: z.number().int().min(0).max(365),
  isActive: z.boolean(),
  ...profileEntityFields,
  creditLimit: unsignedMoneySchema.nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  idempotentReplay: z.boolean().optional(),
});

export const updateCustomerRequestSchema = z.object({
  ...expectedVersionField,
  name: z.string().trim().min(1).max(160).optional(),
  email: z.email().max(254).nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  creditLimit: unsignedMoneySchema.nullable().optional(),
  isActive: z.boolean().optional(),
  ...profileUpdateFields,
});

export const createCustomerRequestSchema = z.object({
  code: z.string().trim().regex(codePattern, 'Use 1-20 letters, digits, hyphens or underscores'),
  name: z.string().trim().min(1).max(160),
  email: z.email().max(254).nullable(),
  paymentTermsDays: z.number().int().min(0).max(365),
});

export const salesOrderStatusSchema = z.enum([
  'draft',
  'approved',
  'partially_shipped',
  'shipped',
  'cancelled',
]);

export const salesOrderLineInputSchema = z.object({
  itemId: z.uuid().nullable(),
  description: z.string().trim().min(1).max(500),
  quantity: positiveMoneySchema,
  unitPrice: unsignedMoneySchema,
});

export const createSalesOrderRequestSchema = z
  .object({
    customerId: z.uuid(),
    businessDate: z.iso.date(),
    expectedDate: z.iso.date().nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    description: z.string().trim().min(1).max(500),
    lines: z.array(salesOrderLineInputSchema).min(1).max(100),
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

export const salesOrderLineSchema = z.object({
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  itemId: z.uuid().nullable(),
  description: z.string(),
  quantity: unsignedMoneySchema,
  unitPrice: unsignedMoneySchema,
  lineTotal: unsignedMoneySchema,
  shippedQuantity: unsignedMoneySchema,
  remainingQuantity: unsignedMoneySchema,
});

export const salesOrderSchema = z.object({
  id: z.uuid(),
  orderNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  businessDate: z.iso.date(),
  expectedDate: z.iso.date().nullable(),
  customerId: z.uuid(),
  currency: z.string().length(3),
  status: salesOrderStatusSchema,
  description: z.string(),
  totalAmount: unsignedMoneySchema,
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
  approvedBy: z.uuid().nullable(),
  approvedAt: z.iso.datetime().nullable(),
  cancelledBy: z.uuid().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  cancelReason: z.string().nullable(),
  lines: z.array(salesOrderLineSchema).min(1),
  idempotentReplay: z.boolean().optional(),
});

export const postSalesOrderResponseSchema = z.object({
  order: salesOrderSchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const salesOrderListQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(10000000).optional(),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const salesOrderParamsSchema = z.object({
  id: z.uuid(),
});

export const cancelSalesOrderRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export const shipmentLineInputSchema = z.object({
  orderLineId: z.uuid(),
  quantity: positiveMoneySchema,
  warehouseId: z.uuid().nullable(),
});

export const createShipmentRequestSchema = z
  .object({
    businessDate: z.iso.date(),
    notes: z.string().trim().max(500).nullable(),
    lines: z.array(shipmentLineInputSchema).min(1).max(100),
  })
  .superRefine((shipment, context) => {
    const seen = new Set<string>();
    shipment.lines.forEach((line, index) => {
      if (seen.has(line.orderLineId)) {
        context.addIssue({
          code: 'custom',
          path: ['lines', index, 'orderLineId'],
          message: 'Each sales-order line may appear only once per shipment',
        });
      }
      seen.add(line.orderLineId);
    });
  });

export const shipmentLineSchema = z.object({
  billableQuantity: unsignedMoneySchema.optional(),
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  orderLineId: z.uuid(),
  itemId: z.uuid().nullable(),
  description: z.string(),
  quantity: unsignedMoneySchema,
  unitPrice: unsignedMoneySchema,
  warehouseId: z.uuid().nullable(),
});

export const shipmentSchema = z.object({
  id: z.uuid(),
  shipmentNumber: z.number().int().positive(),
  billed: z.boolean().optional(),
  billableTotal: unsignedMoneySchema.optional(),
  fiscalYear: z.number().int(),
  orderId: z.uuid(),
  businessDate: z.iso.date(),
  notes: z.string().nullable(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
  lines: z.array(shipmentLineSchema).min(1),
});

export const postShipmentResponseSchema = z.object({
  shipment: shipmentSchema,
  orderStatus: salesOrderStatusSchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const shipmentListQuerySchema = z.object({
  unbilled: z.enum(['yes','no']).optional(),
  offset: z.coerce.number().int().min(0).max(10000000).optional(),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const invoiceStatusSchema = z.enum(['posted', 'cancelled']);

export const createInvoiceRequestSchema = z
  .object({
    shipmentId: z.uuid(),
    businessDate: z.iso.date(),
    dueDate: z.iso.date().nullable(),
    ...invoiceTaxOptions,
    taxCodeId: z.uuid().nullable().optional(),
  })
  .superRefine((invoice, context) => {
    if (invoice.dueDate && invoice.dueDate < invoice.businessDate) {
      context.addIssue({
        code: 'custom',
        path: ['dueDate'],
        message: 'Due date must not be before the invoice date',
      });
    }
  });

export const invoiceLineSchema = z.object({
  ...taxFields,
  id: z.uuid(),
  lineNumber: z.number().int().positive(),
  shipmentLineId: z.uuid(),
  itemId: z.uuid().nullable(),
  description: z.string(),
  quantity: unsignedMoneySchema,
  unitPrice: unsignedMoneySchema,
  lineTotal: unsignedMoneySchema,
});

export const invoiceSchema = z.object({
  ...taxFields,
  subtotalAmount: unsignedMoneySchema.optional(),
  id: z.uuid(),
  invoiceNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  shipmentId: z.uuid(),
  salesOrderId: z.uuid(),
  customerId: z.uuid(),
  businessDate: z.iso.date(),
  dueDate: z.iso.date(),
  currency: z.string().length(3),
  status: invoiceStatusSchema,
  totalAmount: unsignedMoneySchema,
  amountPaid: unsignedMoneySchema,
  amountAdjusted: unsignedMoneySchema.default('0.000000'),
  refundDue: unsignedMoneySchema.default('0.000000'),
  amountOutstanding: unsignedMoneySchema,
  journalEntryId: z.uuid(),
  reversalJournalEntryId: z.uuid().nullable(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
  cancelledBy: z.uuid().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  cancelReason: z.string().nullable(),
  lines: z.array(invoiceLineSchema).min(1),
  idempotentReplay: z.boolean().optional(),
});

export const postInvoiceResponseSchema = z.object({
  invoice: invoiceSchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const cancelInvoiceRequestSchema = z.object({
  businessDate: z.iso.date(),
  reason: z.string().trim().min(3).max(500),
});

export const invoiceListQuerySchema = z.object({
  outstanding: z.enum(['yes','no']).optional(),
  offset: z.coerce.number().int().min(0).max(10000000).optional(),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const createCustomerReceiptRequestSchema = z.object({
  invoiceId: z.uuid(),
  businessDate: z.iso.date(),
  accountId: z.uuid(),
  amount: positiveMoneySchema,
  reference: z.string().trim().max(100).nullable(),
});

export const customerReceiptSchema = z.object({
  id: z.uuid(),
  receiptNumber: z.number().int().positive(),
  fiscalYear: z.number().int(),
  invoiceId: z.uuid(),
  customerId: z.uuid(),
  businessDate: z.iso.date(),
  accountId: z.uuid(),
  amount: unsignedMoneySchema,
  reference: z.string().nullable(),
  journalEntryId: z.uuid(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime(),
});

export const postCustomerReceiptResponseSchema = z.object({
  receipt: customerReceiptSchema,
  invoiceOutstandingAmount: unsignedMoneySchema,
  auditEventId: z.uuid(),
  outboxEventId: z.uuid(),
  idempotentReplay: z.boolean(),
});

export const customerReceiptListQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(10000000).optional(),
  search: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const arAgingQuerySchema = z.object({
  asOf: z.iso.date(),
});

export const customerArAgingSchema = z.object({
  customerId: z.uuid(),
  customerCode: z.string(),
  customerName: z.string(),
  currentAmount: unsignedMoneySchema,
  days1to30Amount: unsignedMoneySchema,
  days31to60Amount: unsignedMoneySchema,
  days61to90Amount: unsignedMoneySchema,
  over90Amount: unsignedMoneySchema,
  totalOutstanding: unsignedMoneySchema,
});

export type Customer = z.infer<typeof customerSchema>;
export type UpdateCustomerRequest = z.infer<typeof updateCustomerRequestSchema>;
export type CreateCustomerRequest = z.infer<typeof createCustomerRequestSchema>;
export type SalesOrderStatus = z.infer<typeof salesOrderStatusSchema>;
export type CreateSalesOrderRequest = z.infer<typeof createSalesOrderRequestSchema>;
export type SalesOrder = z.infer<typeof salesOrderSchema>;
export type PostSalesOrderResponse = z.infer<typeof postSalesOrderResponseSchema>;
export type SalesOrderListQuery = z.infer<typeof salesOrderListQuerySchema>;
export type CancelSalesOrderRequest = z.infer<typeof cancelSalesOrderRequestSchema>;
export type CreateShipmentRequest = z.infer<typeof createShipmentRequestSchema>;
export type Shipment = z.infer<typeof shipmentSchema>;
export type PostShipmentResponse = z.infer<typeof postShipmentResponseSchema>;
export type ShipmentListQuery = z.infer<typeof shipmentListQuerySchema>;
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>;
export type CreateInvoiceRequest = z.infer<typeof createInvoiceRequestSchema>;
export type Invoice = z.infer<typeof invoiceSchema>;
export type PostInvoiceResponse = z.infer<typeof postInvoiceResponseSchema>;
export type CancelInvoiceRequest = z.infer<typeof cancelInvoiceRequestSchema>;
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
export type CreateCustomerReceiptRequest = z.infer<typeof createCustomerReceiptRequestSchema>;
export type CustomerReceipt = z.infer<typeof customerReceiptSchema>;
export type PostCustomerReceiptResponse = z.infer<typeof postCustomerReceiptResponseSchema>;
export type CustomerReceiptListQuery = z.infer<typeof customerReceiptListQuerySchema>;
export type ArAgingQuery = z.infer<typeof arAgingQuerySchema>;
export type CustomerArAging = z.infer<typeof customerArAgingSchema>;
