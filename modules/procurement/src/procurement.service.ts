import { Inject, Injectable } from '@nestjs/common';
import { APP_POOL, idempotent, withTenantTransaction } from '@erp/db';
import {
  supplierApAgingSchema,
  supplierPaymentSchema,
  supplierInvoiceSchema,
  postSupplierPaymentResponseSchema,
  postSupplierInvoiceResponseSchema,
  type ApAgingQuery,
  type CancelSupplierInvoiceRequest,
  type CreateSupplierPaymentRequest,
  type CreateSupplierInvoiceRequest,
  type SupplierPaymentListQuery,
  type SupplierInvoiceListQuery,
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
  type UpdateSupplierRequest,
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
        `SELECT id, code, name, email, payment_terms_days, is_active, tax_id, phone,
                address_line1, address_line2, city, state, postal_code, country,
                version, created_at, updated_at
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
        taxId: row.tax_id,
        phone: row.phone,
        addressLine1: row.address_line1,
        addressLine2: row.address_line2,
        city: row.city,
        state: row.state,
        postalCode: row.postal_code,
        country: row.country,
        version: Number(row.version),
        createdAt: toIsoTimestamp(row.created_at),
        updatedAt: toIsoTimestamp(row.updated_at),
      }));
    });
  }

  async createSupplier(
    auth: AuthContext,
    input: CreateSupplierRequest,
    correlationId: string,
    idempotencyKey?: string,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      return idempotent(
        client,
        {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          key: idempotencyKey,
          hash: hashRequest({
            method: 'POST',
            path: '/api/v1/procurement/suppliers',
            tenantId: auth.tenantId,
            body: input,
          }),
        },
        async () => {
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
        },
        (raw) => supplierSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async updateSupplier(
    auth: AuthContext,
    supplierId: string,
    input: UpdateSupplierRequest,
    correlationId: string,
    idempotencyKey?: string,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      return idempotent(
        client,
        {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          key: idempotencyKey,
          hash: hashRequest({ method: 'PATCH', path: `/api/v1/procurement/suppliers/${supplierId}`, tenantId: auth.tenantId, body: input }),
        },
        async () => {
          const result = await client.query(
            'SELECT procurement.update_supplier($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS supplier',
            [auth.tenantId, auth.userId, supplierId, input.expectedVersion, JSON.stringify(input), createId(), correlationId, createId()],
          );
          return supplierSchema.parse(result.rows[0]?.supplier);
        },
        (raw) => supplierSchema.parse(raw),
      );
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

  async approvePurchaseOrder(
    auth: AuthContext,
    orderId: string,
    correlationId: string,
    idempotencyKey?: string,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      return idempotent(
        client,
        {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          key: idempotencyKey,
          hash: hashRequest({
            method: 'POST',
            path: `/api/v1/procurement/purchase-orders/${orderId}/approve`,
            tenantId: auth.tenantId,
            body: { orderId },
          }),
        },
        async () => {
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
        },
        (raw) => purchaseOrderSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async cancelPurchaseOrder(
    auth: AuthContext,
    orderId: string,
    input: CancelPurchaseOrderRequest,
    correlationId: string,
    idempotencyKey?: string,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      return idempotent(
        client,
        {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          key: idempotencyKey,
          hash: hashRequest({
            method: 'POST',
            path: `/api/v1/procurement/purchase-orders/${orderId}/cancel`,
            tenantId: auth.tenantId,
            body: { orderId, ...input },
          }),
        },
        async () => {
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
        },
        (raw) => purchaseOrderSchema.parse(raw),
      );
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
                r.notes, r.created_by, r.created_at, o.supplier_id,
                sum(round(l.quantity * l.unit_cost, 6))::text AS receipt_total,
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
         JOIN (
           SELECT id, tenant_id, receipt_id, line_number, order_line_id, item_id, description, quantity, unit_cost, warehouse_id
           FROM procurement.goods_receipt_lines WHERE NOT $3::boolean
           UNION ALL
           SELECT n.id, n.tenant_id, n.receipt_id, n.line_number, l.order_line_id, n.item_id, n.description, n.quantity, n.unit_cost, n.warehouse_id
           FROM adjustments.net_receipts n JOIN procurement.goods_receipt_lines l ON l.id=n.id
           WHERE $3::boolean AND n.quantity>0
         ) l
           ON l.tenant_id = r.tenant_id AND l.receipt_id = r.id
         JOIN procurement.purchase_orders o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
         WHERE NOT $3::boolean OR NOT EXISTS (
           SELECT 1 FROM procurement.invoices i
           WHERE i.tenant_id = r.tenant_id AND i.receipt_id = r.id AND i.status = 'posted'
         )
         GROUP BY r.id, o.supplier_id
         ORDER BY r.business_date DESC, r.fiscal_year DESC, r.receipt_number DESC
         LIMIT $1 OFFSET $2`,
        [query.limit ?? 50, query.offset ?? 0, query.unbilled === 'yes'],
      );
      return result.rows.map((row) => goodsReceiptSchema.parse({
        id: row.id,
        receiptNumber: Number(row.receipt_number),
        supplierId: row.supplier_id,
        receiptTotal: row.receipt_total,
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

  async listInvoices(auth: AuthContext, query: SupplierInvoiceListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.invoice_json($1, i.id) AS invoice
         FROM procurement.invoices i
         WHERE ($4::text='' OR strpos(lower(i.supplier_reference),lower($4))>0
           OR strpos(i.fiscal_year::text || '-' || i.invoice_number::text,$4)>0
           OR EXISTS (SELECT FROM procurement.suppliers s WHERE s.tenant_id=i.tenant_id AND s.id=i.supplier_id
             AND strpos(lower(s.name || ' ' || s.code),lower($4))>0))
           AND (NOT $5::boolean OR (i.status='posted' AND
             (procurement.invoice_json($1,i.id)->>'amountOutstanding')::numeric>0))
         ORDER BY i.business_date DESC, i.fiscal_year DESC, i.invoice_number DESC
         LIMIT $2 OFFSET $3`,
        [auth.tenantId, query.limit ?? 50, query.offset ?? 0, query.search ?? '', query.outstanding === 'yes'],
      );
      return result.rows.map((row) => supplierInvoiceSchema.parse(row.invoice));
    });
  }

  async getInvoice(auth: AuthContext, invoiceId: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        'SELECT procurement.invoice_json($1, $2) AS invoice',
        [auth.tenantId, invoiceId],
      );
      const invoice = result.rows[0]?.invoice;
      return invoice ? supplierInvoiceSchema.parse(invoice) : null;
    });
  }

  async createInvoice(
    auth: AuthContext,
    input: CreateSupplierInvoiceRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      if (input.gst || input.lineTaxes) {
        if (!input.taxCodeId) throw new DomainError(400, 'INVALID_TAX_CODE', 'Choose a default tax code');
        await client.query(
          "SELECT set_config('erp.line_taxes',$1,true), set_config('erp.gst',$2,true)",
          [JSON.stringify(input.lineTaxes ?? {}), input.gst ? JSON.stringify(input.gst) : ''],
        );
      }
      const result = await client.query(
        `SELECT procurement.post_invoice(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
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
            path: '/api/v1/procurement/invoices',
            tenantId: auth.tenantId,
            body: input,
          }),
          input.receiptId,
          input.businessDate,
          input.dueDate ?? null,
          input.supplierReference,
          correlationId,
          createId(),
          input.taxCodeId ?? null,
        ],
      );
      return postSupplierInvoiceResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async cancelInvoice(
    auth: AuthContext,
    invoiceId: string,
    input: CancelSupplierInvoiceRequest,
    correlationId: string,
    idempotencyKey?: string,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      return idempotent(
        client,
        {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          key: idempotencyKey,
          hash: hashRequest({
            method: 'POST',
            path: `/api/v1/procurement/invoices/${invoiceId}/cancel`,
            tenantId: auth.tenantId,
            body: { invoiceId, ...input },
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT procurement.cancel_supplier_invoice($1, $2, $3, $4, $5, $6, $7, $8, $9) AS invoice`,
            [
              invoiceId,
              auth.tenantId,
              auth.userId,
              input.businessDate,
              input.reason,
              createId(),
              createId(),
              correlationId,
              createId(),
            ],
          );
          return supplierInvoiceSchema.parse(result.rows[0]?.invoice);
        },
        (raw) => supplierInvoiceSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async createSupplierPayment(
    auth: AuthContext,
    input: CreateSupplierPaymentRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.post_supplier_payment(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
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
            path: '/api/v1/procurement/supplier-payments',
            tenantId: auth.tenantId,
            body: input,
          }),
          input.invoiceId,
          input.businessDate,
          input.accountId,
          input.amount,
          input.reference ?? null,
          correlationId,
          createId(),
        ],
      );
      return postSupplierPaymentResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async listSupplierPayments(auth: AuthContext, query: SupplierPaymentListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT procurement.payment_json($1, r.id) AS payment
         FROM procurement.supplier_payments r
         ORDER BY r.business_date DESC, r.fiscal_year DESC, r.payment_number DESC
         LIMIT $2 OFFSET $3`,
        [auth.tenantId, query.limit ?? 50, query.offset ?? 0],
      );
      return result.rows.map((row) => supplierPaymentSchema.parse(row.payment));
    });
  }

  async getApAging(auth: AuthContext, query: ApAgingQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `WITH paid AS (
           SELECT tenant_id, invoice_id, sum(amount) AS amount FROM (
             SELECT tenant_id, invoice_id, amount FROM procurement.supplier_payments WHERE business_date <= $1::date
             UNION ALL
             SELECT tenant_id, invoice_id, applied FROM adjustments.documents
             WHERE kind = 'supplier_debit' AND business_date <= $1::date
           ) settlements GROUP BY tenant_id, invoice_id
         ), outstanding AS (
           SELECT i.supplier_id,
                  i.due_date,
                  i.total_amount - COALESCE(p.amount, 0) AS amount
           FROM procurement.invoices i
           LEFT JOIN paid p
             ON p.tenant_id = i.tenant_id AND p.invoice_id = i.id
           WHERE i.business_date <= $1::date AND (i.cancelled_on IS NULL OR i.cancelled_on > $1::date)
             AND i.total_amount - COALESCE(p.amount, 0) > 0
         )
         SELECT supplier_id,
                COALESCE(sum(amount) FILTER (
                  WHERE due_date >= $1::date), 0)::text AS current_amount,
                COALESCE(sum(amount) FILTER (
                  WHERE due_date < $1::date
                    AND due_date >= $1::date - 30), 0)::text AS days_1_to_30_amount,
                COALESCE(sum(amount) FILTER (
                  WHERE due_date < $1::date - 30
                    AND due_date >= $1::date - 60), 0)::text AS days_31_to_60_amount,
                COALESCE(sum(amount) FILTER (
                  WHERE due_date < $1::date - 60
                    AND due_date >= $1::date - 90), 0)::text AS days_61_to_90_amount,
                COALESCE(sum(amount) FILTER (
                  WHERE due_date < $1::date - 90), 0)::text AS over_90_amount,
                COALESCE(sum(amount), 0)::text AS total_outstanding
         FROM outstanding
         GROUP BY supplier_id`,
        [query.asOf],
      );
      const supplierIds = [...new Set(result.rows.map((row) => String(row.supplier_id)))];
      const byId = new Map(result.rows.map((row) => [String(row.supplier_id), row]));
      const suppliers = supplierIds.length > 0
        ? (await client.query(
            'SELECT id, code, name FROM procurement.suppliers WHERE id = ANY($1::uuid[])',
            [supplierIds],
          )).rows
        : [];
      const supplierById = new Map(
        suppliers.map((row) => [String(row.id), row] as const),
      );
      return supplierIds
        .map((supplierId) => {
          const row = byId.get(supplierId)!;
          const supplier = supplierById.get(supplierId);
          return supplierApAgingSchema.parse({
            supplierId,
            supplierCode: supplier?.code ?? '',
            supplierName: supplier?.name ?? '',
            currentAmount: row.current_amount,
            days1to30Amount: row.days_1_to_30_amount,
            days31to60Amount: row.days_31_to_60_amount,
            days61to90Amount: row.days_61_to_90_amount,
            over90Amount: row.over_90_amount,
            totalOutstanding: row.total_outstanding,
          });
        })
        .sort((left, right) => left.supplierCode.localeCompare(right.supplierCode));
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
