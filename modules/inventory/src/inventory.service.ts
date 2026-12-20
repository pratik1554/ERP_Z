import { Inject, Injectable } from '@nestjs/common';
import { APP_POOL, idempotent, withTenantTransaction } from '@erp/db';
import {
  itemSchema,
  postStockEntryResponseSchema,
  stockBalanceSchema,
  stockEntrySchema,
  warehouseSchema,
  type AuthContext,
  type CreateItemRequest,
  type CreateStockEntryRequest,
  type CreateWarehouseRequest,
  type StockEntryListQuery,
  type UpdateItemRequest,
  type UpdateWarehouseRequest,
} from '@erp/contracts';
import {
  DomainError,
  mapDatabaseError,
  newId as createId,
  requestHash as hashRequest,
} from '@erp/kernel';
import type { Pool } from 'pg';

@Injectable()
export class InventoryService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async listWarehouses(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, code, name, is_active, address_line1, city, state, postal_code, country,
                phone, version, created_at, updated_at
         FROM inventory.warehouses
         ORDER BY code`,
      );
      return result.rows.map((row) => warehouseSchema.parse({
        id: row.id,
        code: row.code,
        name: row.name,
        isActive: row.is_active,
        addressLine1: row.address_line1,
        city: row.city,
        state: row.state,
        postalCode: row.postal_code,
        country: row.country,
        phone: row.phone,
        version: Number(row.version),
        createdAt: toIsoTimestamp(row.created_at),
        updatedAt: toIsoTimestamp(row.updated_at),
      }));
    });
  }

  async createWarehouse(
    auth: AuthContext,
    input: CreateWarehouseRequest,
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
            path: '/api/v1/inventory/warehouses',
            tenantId: auth.tenantId,
            body: input,
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT inventory.create_warehouse($1, $2, $3, $4, $5, $6, $7, $8) AS warehouse`,
            [
              createId(),
              auth.tenantId,
              auth.userId,
              input.code.toUpperCase(),
              input.name,
              createId(),
              correlationId,
              createId(),
            ],
          );
          return warehouseSchema.parse(result.rows[0]?.warehouse);
        },
        (raw) => warehouseSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async listItems(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, sku, name, unit, is_active, description, category, hsn_sac, barcode,
                reorder_level, default_tax_code_id, version, created_at, updated_at
         FROM inventory.items
         ORDER BY sku`,
      );
      return result.rows.map((row) => itemSchema.parse({
        id: row.id,
        sku: row.sku,
        name: row.name,
        unit: row.unit,
        isActive: row.is_active,
        description: row.description,
        category: row.category,
        hsnSac: row.hsn_sac,
        barcode: row.barcode,
        reorderLevel: row.reorder_level,
        defaultTaxCodeId: row.default_tax_code_id,
        version: Number(row.version),
        createdAt: toIsoTimestamp(row.created_at),
        updatedAt: toIsoTimestamp(row.updated_at),
      }));
    });
  }

  async createItem(
    auth: AuthContext,
    input: CreateItemRequest,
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
            path: '/api/v1/inventory/items',
            tenantId: auth.tenantId,
            body: input,
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT inventory.create_item($1, $2, $3, $4, $5, $6, $7, $8, $9) AS item`,
            [
              createId(),
              auth.tenantId,
              auth.userId,
              input.sku.toUpperCase(),
              input.name,
              input.unit,
              createId(),
              correlationId,
              createId(),
            ],
          );
          return itemSchema.parse(result.rows[0]?.item);
        },
        (raw) => itemSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async updateItem(
    auth: AuthContext,
    itemId: string,
    input: UpdateItemRequest,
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
          hash: hashRequest({ method: 'PATCH', path: `/api/v1/inventory/items/${itemId}`, tenantId: auth.tenantId, body: input }),
        },
        async () => {
          const result = await client.query(
            'SELECT inventory.update_item($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS item',
            [auth.tenantId, auth.userId, itemId, input.expectedVersion, JSON.stringify(input), createId(), correlationId, createId()],
          );
          return itemSchema.parse(result.rows[0]?.item);
        },
        (raw) => itemSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async updateWarehouse(
    auth: AuthContext,
    warehouseId: string,
    input: UpdateWarehouseRequest,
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
          hash: hashRequest({ method: 'PATCH', path: `/api/v1/inventory/warehouses/${warehouseId}`, tenantId: auth.tenantId, body: input }),
        },
        async () => {
          const result = await client.query(
            'SELECT inventory.update_warehouse($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS warehouse',
            [auth.tenantId, auth.userId, warehouseId, input.expectedVersion, JSON.stringify(input), createId(), correlationId, createId()],
          );
          return warehouseSchema.parse(result.rows[0]?.warehouse);
        },
        (raw) => warehouseSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async listBalances(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT sb.item_id, i.sku, i.name AS item_name, i.unit,
                sb.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
                sb.quantity::text AS quantity, sb.stock_value::text AS stock_value,
                CASE WHEN sb.quantity = 0 THEN '0.000000'
                     ELSE round(sb.stock_value::numeric(60,36) / sb.quantity, 6)::text END AS average_cost,
                sb.updated_at
         FROM inventory.stock_balances sb
         JOIN inventory.items i
           ON i.tenant_id = sb.tenant_id AND i.id = sb.item_id
         JOIN inventory.warehouses w
           ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id
         ORDER BY w.code, i.sku`,
      );
      return result.rows.map((row) => stockBalanceSchema.parse({
        itemId: row.item_id,
        sku: row.sku,
        itemName: row.item_name,
        unit: row.unit,
        warehouseId: row.warehouse_id,
        warehouseCode: row.warehouse_code,
        warehouseName: row.warehouse_name,
        quantity: row.quantity,
        stockValue: row.stock_value,
        averageCost: row.average_cost,
        updatedAt: toIsoTimestamp(row.updated_at),
      }));
    });
  }

  async listEntries(auth: AuthContext, query: StockEntryListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT e.id, e.journal_entry_id, e.entry_number, e.fiscal_year, e.business_date, e.entry_type,
                e.description, e.reference, e.created_by, e.created_at,
                jsonb_agg(jsonb_build_object(
                  'id', l.id,
                  'lineNumber', l.line_number,
                  'itemId', l.item_id,
                  'warehouseId', l.warehouse_id,
                  'quantity', l.quantity::text,
                  'lineValue', l.line_value::text,
                  'unitCost', l.unit_cost::text,
                  'description', l.description
                ) ORDER BY l.line_number) AS lines
         FROM inventory.stock_entries e
         JOIN inventory.stock_entry_lines l
           ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
         GROUP BY e.id
         ORDER BY e.business_date DESC, e.fiscal_year DESC, e.entry_number DESC
         LIMIT $1`,
        [query.limit ?? 50],
      );
      return result.rows.map((row) => stockEntrySchema.parse({
        id: row.id,
        journalEntryId: row.journal_entry_id,
        entryNumber: Number(row.entry_number),
        fiscalYear: Number(row.fiscal_year),
        businessDate: toIsoDate(row.business_date),
        entryType: row.entry_type,
        description: row.description,
        reference: row.reference,
        createdBy: row.created_by,
        createdAt: toIsoTimestamp(row.created_at),
        lines: row.lines,
      }));
    });
  }

  async postStockEntry(
    auth: AuthContext,
    input: CreateStockEntryRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT inventory.post_stock_entry(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14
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
            path: '/api/v1/inventory/entries',
            tenantId: auth.tenantId,
            body: input,
          }),
          input.businessDate,
          input.entryType,
          input.description,
          input.reference ?? null,
          JSON.stringify(input.lines.map((line) => ({
            item_id: line.itemId,
            warehouse_id: line.warehouseId,
            to_warehouse_id: line.toWarehouseId ?? null,
            quantity: line.quantity,
            unit_cost: line.unitCost ?? '0',
            description: line.description ?? null,
          }))),
          correlationId,
          createId(),
        ],
      );
      return postStockEntryResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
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
