import { Inject, Injectable } from '@nestjs/common';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import {
  goodsReceiptSchema,
  postGoodsReceiptResponseSchema,
  postPurchaseOrderResponseSchema,
  purchaseOrderSchema,
  supplierSchema,
  type AuthContext,
  type CancelPurchaseOrderRequest,
  type CreateGoodsReceiptRequest,
  type CreatePurchaseOrderRequest,
  type CreateSupplierRequest,
  type GoodsReceiptListQuery,
  type PurchaseOrderListQuery,
} from '@erp/contracts';
import {
  DomainError,
  mapDatabaseError,
  newId as createId,
  requestHash as hashRequest,
} from '@erp/kernel';
import type { Pool } from 'pg';

@Injectable()
export class ProcurementService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async listSuppliers(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, code, name, email, payment_terms_days, is_active, created_at
         FROM procurement.suppliers
         ORDER BY code`,
      );
      return result.rows.map((row) => supplierSchema.parse({
        id: row.id,
        code: row.code,
        name: row.name,
        email: row.email,
        paymentTermsDays: Number(row.payment_terms_days),
        isActive: row.is_active,
        createdAt: toIsoTimestamp(row.created_at),
      }));
    });
  }

  async createSupplier(auth: AuthContext, input: CreateSupplierRequest, correlationId: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.create_supplier($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS supplier`,
        [
          createId(),
          auth.tenantId,
          auth.userId,
          input.code.toUpperCase(),
          input.name,
          input.email ?? null,
          input.paymentTermsDays,
          createId(),
          correlationId,
          createId(),
        ],
      );
      return supplierSchema.parse(result.rows[0]?.supplier);
    }).catch(mapDatabaseError);
  }

  async listPurchaseOrders(auth: AuthContext, query: PurchaseOrderListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `${PURCHASE_ORDER_SELECT}
         GROUP BY o.id
         ORDER BY o.business_date DESC, o.fiscal_year DESC, o.order_number DESC
         LIMIT $1`,
        [query.limit ?? 50],
      );
      return result.rows.map(mapPurchaseOrder);
    });
  }

  async getPurchaseOrder(auth: AuthContext, orderId: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `${PURCHASE_ORDER_SELECT}
         WHERE o.id = $1
         GROUP BY o.id`,
        [orderId],
      );
      const row = result.rows[0];
      return row ? mapPurchaseOrder(row) : null;
    });
  }

  async createPurchaseOrder(
    auth: AuthContext,
    input: CreatePurchaseOrderRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.create_purchase_order(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15
        ) AS response`,
        [
          createId(),
          createId(),
          createId(),
          auth.tenantId,
          auth.userId,
          idempotencyKey,
          hashRequest({
            method: 'POST',
            path: '/api/v1/procurement/purchase-orders',
            tenantId: auth.tenantId,
            body: input,
          }),
          input.businessDate,
          input.expectedDate ?? null,
          input.supplierId,
          input.currency,
          input.description,
          JSON.stringify(input.lines.map((line) => ({
            item_id: line.itemId ?? null,
            description: line.description,
            quantity: line.quantity,
            unit_price: line.unitPrice,
          }))),
          correlationId,
          createId(),
        ],
      );
      return postPurchaseOrderResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async approvePurchaseOrder(auth: AuthContext, orderId: string, correlationId: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.approve_purchase_order($1, $2, $3, $4, $5, $6, $7) AS purchase_order`,
        [
          orderId,
          auth.tenantId,
          auth.userId,
          createId(),
          createId(),
          correlationId,
          createId(),
        ],
      );
      return purchaseOrderSchema.parse(result.rows[0]?.purchase_order);
    }).catch(mapDatabaseError);
  }

  async cancelPurchaseOrder(
    auth: AuthContext,
    orderId: string,
    input: CancelPurchaseOrderRequest,
    correlationId: string,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.cancel_purchase_order($1, $2, $3, $4, $5, $6, $7, $8) AS purchase_order`,
        [
          orderId,
          auth.tenantId,
          auth.userId,
          input.reason,
          createId(),
          createId(),
          correlationId,
          createId(),
        ],
      );
      return purchaseOrderSchema.parse(result.rows[0]?.purchase_order);
    }).catch(mapDatabaseError);
  }

  async receivePurchaseOrder(
    auth: AuthContext,
    orderId: string,
    input: CreateGoodsReceiptRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.receive_purchase_order(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13
        ) AS response`,
        [
          createId(),
          createId(),
          createId(),
          auth.tenantId,
          auth.userId,
          orderId,
          idempotencyKey,
          hashRequest({
            method: 'POST',
            path: `/api/v1/procurement/purchase-orders/${orderId}/receipts`,
            tenantId: auth.tenantId,
            body: input,
          }),
          input.businessDate,
          input.notes ?? null,
          JSON.stringify(input.lines.map((line) => ({
            order_line_id: line.orderLineId,
            quantity: line.quantity,
            warehouse_id: line.warehouseId ?? null,
          }))),
          correlationId,
          createId(),
        ],
      );
      return postGoodsReceiptResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async listGoodsReceipts(auth: AuthContext, query: GoodsReceiptListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT r.id, r.receipt_number, r.fiscal_year, r.order_id, r.business_date,
                r.notes, r.created_by, r.created_at,
                jsonb_agg(jsonb_build_object(
                  'id', l.id,
                  'lineNumber', l.line_number,
                  'orderLineId', l.order_line_id,
                  'itemId', l.item_id,
                  'description', l.description,
                  'quantity', l.quantity::text,
                  'unitCost', l.unit_cost::text,
                  'warehouseId', l.warehouse_id
                ) ORDER BY l.line_number) AS lines
         FROM procurement.goods_receipts r
         JOIN procurement.goods_receipt_lines l
           ON l.tenant_id = r.tenant_id AND l.receipt_id = r.id
         GROUP BY r.id
         ORDER BY r.business_date DESC, r.fiscal_year DESC, r.receipt_number DESC
         LIMIT $1`,
        [query.limit ?? 50],
      );
      return result.rows.map((row) => goodsReceiptSchema.parse({
        id: row.id,
        receiptNumber: Number(row.receipt_number),
        fiscalYear: Number(row.fiscal_year),
        orderId: row.order_id,
        businessDate: toIsoDate(row.business_date),
        notes: row.notes ?? null,
        createdBy: row.created_by,
        createdAt: toIsoTimestamp(row.created_at),
        lines: row.lines,
      }));
    });
  }

  private requireIdempotencyKey(value: string | undefined): asserts value is string {
    if (!value || value.length > 128) {
      throw new DomainError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key is required and must contain at most 128 characters',
      );
    }
  }
}

const PURCHASE_ORDER_SELECT = `
  SELECT o.id, o.order_number, o.fiscal_year, o.business_date, o.expected_date,
         o.supplier_id, o.currency, o.status, o.description, o.total_amount::text AS total_amount,
         o.created_by, o.created_at, o.approved_by, o.approved_at,
         o.cancelled_by, o.cancelled_at, o.cancel_reason,
         jsonb_agg(jsonb_build_object(
           'id', l.id,
           'lineNumber', l.line_number,
           'itemId', l.item_id,
           'description', l.description,
           'quantity', l.quantity::text,
           'unitPrice', l.unit_price::text,
           'lineTotal', round(l.quantity * l.unit_price, 6)::text,
           'receivedQuantity', l.received_quantity::text,
           'remainingQuantity', (l.quantity - l.received_quantity)::text
         ) ORDER BY l.line_number) AS lines
  FROM procurement.purchase_orders o
  JOIN procurement.purchase_order_lines l
    ON l.tenant_id = o.tenant_id AND l.order_id = o.id`;

function mapPurchaseOrder(row: Record<string, unknown>) {
  return purchaseOrderSchema.parse({
    id: row.id,
    orderNumber: Number(row.order_number),
    fiscalYear: Number(row.fiscal_year),
    businessDate: toIsoDate(row.business_date),
    expectedDate: row.expected_date === null || row.expected_date === undefined
      ? null
      : toIsoDate(row.expected_date),
    supplierId: row.supplier_id,
    currency: String(row.currency).trim(),
    status: row.status,
    description: row.description,
    totalAmount: row.total_amount,
    createdBy: row.created_by,
    createdAt: toIsoTimestamp(row.created_at),
    approvedBy: row.approved_by ?? null,
    approvedAt: row.approved_at ? toIsoTimestamp(row.approved_at) : null,
    cancelledBy: row.cancelled_by ?? null,
    cancelledAt: row.cancelled_at ? toIsoTimestamp(row.cancelled_at) : null,
    cancelReason: row.cancel_reason ?? null,
    lines: row.lines,
  });
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value);
}

function toIsoTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return new Date(String(value)).toISOString();
}
