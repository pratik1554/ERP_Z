import { Inject, Injectable } from '@nestjs/common';
import { APP_POOL, idempotent, withTenantTransaction } from '@erp/db';
import {
  customerArAgingSchema,
  customerReceiptSchema,
  customerSchema,
  invoiceSchema,
  postCustomerReceiptResponseSchema,
  postInvoiceResponseSchema,
  postSalesOrderResponseSchema,
  postShipmentResponseSchema,
  salesOrderSchema,
  shipmentSchema,
  type ArAgingQuery,
  type AuthContext,
  type CancelInvoiceRequest,
  type CancelSalesOrderRequest,
  type CreateCustomerReceiptRequest,
  type CreateCustomerRequest,
  type CreateInvoiceRequest,
  type CreateSalesOrderRequest,
  type CreateShipmentRequest,
  type CustomerReceiptListQuery,
  type InvoiceListQuery,
  type SalesOrderListQuery,
  type ShipmentListQuery,
  type UpdateCustomerRequest,
} from '@erp/contracts';
import {
  DomainError,
  mapDatabaseError,
  newId as createId,
  requestHash as hashRequest,
} from '@erp/kernel';
import type { Pool } from 'pg';

@Injectable()
export class SalesService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async listCustomers(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, code, name, email, payment_terms_days, is_active, tax_id, phone,
                address_line1, address_line2, city, state, postal_code, country,
                credit_limit, version, created_at, updated_at
         FROM sales.customers
         ORDER BY code`,
      );
      return result.rows.map((row) => customerSchema.parse({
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
        creditLimit: row.credit_limit,
        version: Number(row.version),
        createdAt: toIsoTimestamp(row.created_at),
        updatedAt: toIsoTimestamp(row.updated_at),
      }));
    });
  }

  async createCustomer(
    auth: AuthContext,
    input: CreateCustomerRequest,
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
            path: '/api/v1/sales/customers',
            tenantId: auth.tenantId,
            body: input,
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT sales.create_customer($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS customer`,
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
          return customerSchema.parse(result.rows[0]?.customer);
        },
        (raw) => customerSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async updateCustomer(
    auth: AuthContext,
    customerId: string,
    input: UpdateCustomerRequest,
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
          hash: hashRequest({ method: 'PATCH', path: `/api/v1/sales/customers/${customerId}`, tenantId: auth.tenantId, body: input }),
        },
        async () => {
          const result = await client.query(
            'SELECT sales.update_customer($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS customer',
            [auth.tenantId, auth.userId, customerId, input.expectedVersion, JSON.stringify(input), createId(), correlationId, createId()],
          );
          return customerSchema.parse(result.rows[0]?.customer);
        },
        (raw) => customerSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async listSalesOrders(auth: AuthContext, query: SalesOrderListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `${SALES_ORDER_SELECT}
         WHERE ($3::text = '' OR strpos(o.fiscal_year::text || '-' || o.order_number::text, $3) > 0)
         GROUP BY o.id
         ORDER BY o.business_date DESC, o.fiscal_year DESC, o.order_number DESC
         LIMIT $1 OFFSET $2`,
        [query.limit ?? 50, query.offset ?? 0, query.search ?? ''],
      );
      return result.rows.map(mapSalesOrder);
    });
  }

  async getSalesOrder(auth: AuthContext, orderId: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `${SALES_ORDER_SELECT}
         WHERE o.id = $1
         GROUP BY o.id`,
        [orderId],
      );
      const row = result.rows[0];
      return row ? mapSalesOrder(row) : null;
    });
  }

  async createSalesOrder(
    auth: AuthContext,
    input: CreateSalesOrderRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT sales.create_sales_order(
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
            path: '/api/v1/sales/sales-orders',
            tenantId: auth.tenantId,
            body: input,
          }),
          input.businessDate,
          input.expectedDate ?? null,
          input.customerId,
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
      return postSalesOrderResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async approveSalesOrder(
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
            path: `/api/v1/sales/sales-orders/${orderId}/approve`,
            tenantId: auth.tenantId,
            body: { orderId },
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT sales.approve_sales_order($1, $2, $3, $4, $5, $6, $7) AS sales_order`,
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
          return salesOrderSchema.parse(result.rows[0]?.sales_order);
        },
        (raw) => salesOrderSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async cancelSalesOrder(
    auth: AuthContext,
    orderId: string,
    input: CancelSalesOrderRequest,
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
            path: `/api/v1/sales/sales-orders/${orderId}/cancel`,
            tenantId: auth.tenantId,
            body: { orderId, ...input },
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT sales.cancel_sales_order($1, $2, $3, $4, $5, $6, $7, $8) AS sales_order`,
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
          return salesOrderSchema.parse(result.rows[0]?.sales_order);
        },
        (raw) => salesOrderSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async shipSalesOrder(
    auth: AuthContext,
    orderId: string,
    input: CreateShipmentRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT sales.ship_sales_order(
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
            path: `/api/v1/sales/sales-orders/${orderId}/shipments`,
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
      return postShipmentResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async listShipments(auth: AuthContext, query: ShipmentListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT s.id, s.shipment_number, s.fiscal_year, s.order_id, s.business_date,
                s.notes, s.created_by, s.created_at,
                EXISTS (SELECT FROM sales.invoices inv WHERE inv.tenant_id=s.tenant_id
                  AND inv.shipment_id=s.id AND inv.status='posted') AS billed,
                sum(round(net.quantity*net.unit_price,6))::text AS billable_total,
                jsonb_agg(jsonb_build_object(
                  'id', l.id,
                  'lineNumber', l.line_number,
                  'orderLineId', l.order_line_id,
                  'itemId', l.item_id,
                  'description', l.description,
                  'quantity', l.quantity::text,
                  'unitPrice', l.unit_price::text,
                  'billableQuantity', net.quantity::text,
                  'warehouseId', l.warehouse_id
                ) ORDER BY l.line_number) AS lines
         FROM sales.shipments s
         JOIN sales.shipment_lines l
           ON l.tenant_id = s.tenant_id AND l.shipment_id = s.id
         JOIN adjustments.net_shipments net ON net.tenant_id=l.tenant_id AND net.id=l.id
         WHERE ($3::text = '' OR strpos(s.fiscal_year::text || '-' || s.shipment_number::text, $3) > 0) AND (NOT $4::boolean OR NOT EXISTS (
           SELECT FROM sales.invoices inv WHERE inv.tenant_id=s.tenant_id
             AND inv.shipment_id=s.id AND inv.status='posted'))
         GROUP BY s.id
         ORDER BY s.business_date DESC, s.fiscal_year DESC, s.shipment_number DESC
         LIMIT $1 OFFSET $2`,
        [query.limit ?? 50, query.offset ?? 0, query.search ?? '', query.unbilled === 'yes'],
      );
      return result.rows.map((row) => shipmentSchema.parse({
        id: row.id,
        shipmentNumber: Number(row.shipment_number),
        billed:row.billed,
        billableTotal: row.billable_total,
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

  async listInvoices(auth: AuthContext, query: InvoiceListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT sales.invoice_json($1, i.id) AS invoice
         FROM sales.invoices i
         WHERE ($4::text = '' OR strpos(i.fiscal_year::text || '-' || i.invoice_number::text, $4) > 0 OR EXISTS (
           SELECT FROM sales.customers c WHERE c.tenant_id=i.tenant_id AND c.id=i.customer_id
           AND strpos(lower(c.name || ' ' || c.code),lower($4)) > 0))
         AND (NOT $5::boolean OR (i.status='posted' AND
           (sales.invoice_json($1,i.id)->>'amountOutstanding')::numeric > 0))
         ORDER BY i.business_date DESC, i.fiscal_year DESC, i.invoice_number DESC
         LIMIT $2 OFFSET $3`,
        [auth.tenantId, query.limit ?? 50, query.offset ?? 0, query.search ?? '', query.outstanding === 'yes'],
      );
      return result.rows.map((row) => invoiceSchema.parse(row.invoice));
    });
  }

  async getInvoice(auth: AuthContext, invoiceId: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        'SELECT sales.invoice_json($1, $2) AS invoice',
        [auth.tenantId, invoiceId],
      );
      const invoice = result.rows[0]?.invoice;
      return invoice ? invoiceSchema.parse(invoice) : null;
    });
  }

  async createInvoice(
    auth: AuthContext,
    input: CreateInvoiceRequest,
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
        `SELECT sales.post_invoice(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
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
            path: '/api/v1/sales/invoices',
            tenantId: auth.tenantId,
            body: input,
          }),
          input.shipmentId,
          input.businessDate,
          input.dueDate ?? null,
          correlationId,
          createId(),
          input.taxCodeId ?? null,
        ],
      );
      return postInvoiceResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async cancelInvoice(
    auth: AuthContext,
    invoiceId: string,
    input: CancelInvoiceRequest,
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
            path: `/api/v1/sales/invoices/${invoiceId}/cancel`,
            tenantId: auth.tenantId,
            body: { invoiceId, ...input },
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT sales.cancel_sales_invoice($1, $2, $3, $4, $5, $6, $7, $8, $9) AS invoice`,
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
          return invoiceSchema.parse(result.rows[0]?.invoice);
        },
        (raw) => invoiceSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async createCustomerReceipt(
    auth: AuthContext,
    input: CreateCustomerReceiptRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT sales.post_customer_receipt(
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
            path: '/api/v1/sales/customer-receipts',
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
      return postCustomerReceiptResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }

  async listCustomerReceipts(auth: AuthContext, query: CustomerReceiptListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT sales.receipt_json($1, r.id) AS receipt
         FROM sales.customer_receipts r
         WHERE ($4::text = '' OR strpos(r.fiscal_year::text || '-' || r.receipt_number::text, $4) > 0)
         ORDER BY r.business_date DESC, r.fiscal_year DESC, r.receipt_number DESC
         LIMIT $2 OFFSET $3`,
        [auth.tenantId, query.limit ?? 50, query.offset ?? 0, query.search ?? ''],
      );
      return result.rows.map((row) => customerReceiptSchema.parse(row.receipt));
    });
  }

  async getArAging(auth: AuthContext, query: ArAgingQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `WITH paid AS (
           SELECT tenant_id, invoice_id, sum(amount) AS amount FROM (
             SELECT tenant_id, invoice_id, amount FROM sales.customer_receipts WHERE business_date <= $1::date
             UNION ALL
             SELECT tenant_id, invoice_id, applied FROM adjustments.documents
             WHERE kind = 'customer_credit' AND business_date <= $1::date
           ) settlements GROUP BY tenant_id, invoice_id
         ), outstanding AS (
           SELECT i.customer_id,
                  i.due_date,
                  i.total_amount - COALESCE(p.amount, 0) AS amount
           FROM sales.invoices i
           LEFT JOIN paid p
             ON p.tenant_id = i.tenant_id AND p.invoice_id = i.id
           LEFT JOIN finance.journal_entries rev ON rev.tenant_id=i.tenant_id AND rev.id=i.reversal_journal_entry_id
           WHERE i.business_date <= $1::date AND (i.status = 'posted' OR rev.business_date > $1::date)
             AND i.total_amount - COALESCE(p.amount, 0) > 0
         )
         SELECT customer_id,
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
         GROUP BY customer_id`,
        [query.asOf],
      );
      const customerIds = [...new Set(result.rows.map((row) => String(row.customer_id)))];
      const byId = new Map(result.rows.map((row) => [String(row.customer_id), row]));
      const customers = customerIds.length > 0
        ? (await client.query(
            'SELECT id, code, name FROM sales.customers WHERE id = ANY($1::uuid[])',
            [customerIds],
          )).rows
        : [];
      const customerById = new Map(
        customers.map((row) => [String(row.id), row] as const),
      );
      return customerIds
        .map((customerId) => {
          const row = byId.get(customerId)!;
          const customer = customerById.get(customerId);
          return customerArAgingSchema.parse({
            customerId,
            customerCode: customer?.code ?? '',
            customerName: customer?.name ?? '',
            currentAmount: row.current_amount,
            days1to30Amount: row.days_1_to_30_amount,
            days31to60Amount: row.days_31_to_60_amount,
            days61to90Amount: row.days_61_to_90_amount,
            over90Amount: row.over_90_amount,
            totalOutstanding: row.total_outstanding,
          });
        })
        .sort((left, right) => left.customerCode.localeCompare(right.customerCode));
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

const SALES_ORDER_SELECT = `
  SELECT o.id, o.order_number, o.fiscal_year, o.business_date, o.expected_date,
         o.customer_id, o.currency, o.status, o.description, o.total_amount::text AS total_amount,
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
           'shippedQuantity', l.shipped_quantity::text,
           'remainingQuantity', (l.quantity - l.shipped_quantity)::text
         ) ORDER BY l.line_number) AS lines
  FROM sales.sales_orders o
  JOIN sales.sales_order_lines l
    ON l.tenant_id = o.tenant_id AND l.order_id = o.id`;

function mapSalesOrder(row: Record<string, unknown>) {
  return salesOrderSchema.parse({
    id: row.id,
    orderNumber: Number(row.order_number),
    fiscalYear: Number(row.fiscal_year),
    businessDate: toIsoDate(row.business_date),
    expectedDate: row.expected_date === null || row.expected_date === undefined
      ? null
      : toIsoDate(row.expected_date),
    customerId: row.customer_id,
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
