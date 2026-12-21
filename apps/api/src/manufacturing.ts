import { Body, Controller, Get, Headers, Inject, Injectable, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { APP_POOL, idempotent, withTenantTransaction } from '@erp/db';
import { CurrentAuth, Roles } from '@erp/platform';
import { mapDatabaseError, newId, requestHash } from '@erp/kernel';
import { entityParamsSchema } from '@erp/contracts';
import {
  bomSchema,
  cancelProductionRequestSchema,
  completeProductionRequestSchema,
  createBomRequestSchema,
  createProductionOrderRequestSchema,
  productionListQuerySchema,
  productionOrderSchema,
  startProductionRequestSchema,
  type AuthContext,
  type CancelProductionRequest,
  type CompleteProductionRequest,
  type CreateBomRequest,
  type CreateProductionOrderRequest,
  type ProductionListQuery,
  type StartProductionRequest,
} from '@erp/contracts';
import type { Pool } from 'pg';
import type { FastifyRequest } from 'fastify';

class BomDto extends createZodDto(bomSchema) {}
class CreateBomDto extends createZodDto(createBomRequestSchema) {}
class OrderDto extends createZodDto(productionOrderSchema) {}
class CreateOrderDto extends createZodDto(createProductionOrderRequestSchema) {}
class StartDto extends createZodDto(startProductionRequestSchema) {}
class CompleteDto extends createZodDto(completeProductionRequestSchema) {}
class CancelDto extends createZodDto(cancelProductionRequestSchema) {}
class ProductionQueryDto extends createZodDto(productionListQuerySchema) {}
class EntityParamsDto extends createZodDto(entityParamsSchema) {}

@Injectable()
export class ManufacturingService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async listBoms(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT manufacturing.bom_json($1, b.id) AS bom FROM manufacturing.bom_headers b
         ORDER BY b.created_at DESC LIMIT 100`,
        [auth.tenantId],
      );
      return rows.map((r) => bomSchema.parse(r.bom));
    }).catch(mapDatabaseError);
  }

  async createBom(auth: AuthContext, input: CreateBomRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path: '/api/v1/manufacturing/boms', tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT manufacturing.create_bom($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) AS bom',
            [newId(), auth.tenantId, auth.userId, input.finishedItemId, input.outputQuantity, JSON.stringify(input.lines), newId(), correlation, newId()],
          );
          return bomSchema.parse(rows[0].bom);
        },
        (raw) => bomSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  async listOrders(auth: AuthContext, query: ProductionListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        `SELECT manufacturing.order_json($1, o.id) AS order_doc FROM manufacturing.production_orders o
         ORDER BY o.planned_date DESC, o.order_number DESC LIMIT $2 OFFSET $3`,
        [auth.tenantId, query.limit ?? 50, query.offset ?? 0],
      );
      return rows.map((r) => productionOrderSchema.parse(r.order_doc));
    }).catch(mapDatabaseError);
  }

  async createOrder(auth: AuthContext, input: CreateProductionOrderRequest, key: string | undefined, correlation: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path: '/api/v1/manufacturing/production-orders', tenantId: auth.tenantId, body: input }) },
        async () => {
          const { rows } = await client.query(
            'SELECT manufacturing.create_production_order($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS order_doc',
            [newId(), auth.tenantId, auth.userId, input.bomId, input.quantity, input.warehouseId, input.plannedDate, newId(), correlation, newId()],
          );
          return productionOrderSchema.parse(rows[0].order_doc);
        },
        (raw) => productionOrderSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  private orderAction(
    auth: AuthContext,
    id: string,
    path: string,
    body: unknown,
    key: string | undefined,
    correlation: string,
    run: (client: import('pg').PoolClient) => Promise<unknown>,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) =>
      idempotent(client,
        { tenantId: auth.tenantId, actorId: auth.userId, key, hash: requestHash({ method: 'POST', path, tenantId: auth.tenantId, body }) },
        async () => productionOrderSchema.parse(await run(client)),
        (raw) => productionOrderSchema.parse(raw),
      ),
    ).catch(mapDatabaseError);
  }

  async startOrder(auth: AuthContext, id: string, input: StartProductionRequest, key: string | undefined, correlation: string) {
    return this.orderAction(auth, id, `/api/v1/manufacturing/production-orders/${id}/start`, input, key, correlation, async (client) => {
      const { rows } = await client.query(
        'SELECT manufacturing.start_production($1,$2,$3,$4,$5,$6) AS order_doc',
        [auth.tenantId, auth.userId, id, input.businessDate, correlation, newId()],
      );
      return rows[0].order_doc;
    });
  }

  async completeOrder(auth: AuthContext, id: string, input: CompleteProductionRequest, key: string | undefined, correlation: string) {
    return this.orderAction(auth, id, `/api/v1/manufacturing/production-orders/${id}/complete`, input, key, correlation, async (client) => {
      const { rows } = await client.query(
        'SELECT manufacturing.complete_production($1,$2,$3,$4,$5,$6,$7,$8) AS order_doc',
        [auth.tenantId, auth.userId, id, input.businessDate, input.goodQuantity, input.scrapQuantity, correlation, newId()],
      );
      return rows[0].order_doc;
    });
  }

  async cancelOrder(auth: AuthContext, id: string, input: CancelProductionRequest, key: string | undefined, correlation: string) {
    return this.orderAction(auth, id, `/api/v1/manufacturing/production-orders/${id}/cancel`, input, key, correlation, async (client) => {
      const { rows } = await client.query(
        'SELECT manufacturing.cancel_production($1,$2,$3,$4,$5,$6) AS order_doc',
        [auth.tenantId, auth.userId, id, input.reason, correlation, newId()],
      );
      return rows[0].order_doc;
    });
  }
}

@ApiTags('manufacturing')
@ApiBearerAuth()
@Controller('manufacturing')
export class ManufacturingController {
  constructor(private readonly manufacturing: ManufacturingService) {}

  @Get('boms')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [BomDto] })
  boms(@CurrentAuth() auth: AuthContext) { return this.manufacturing.listBoms(auth); }

  @Post('boms')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: BomDto })
  createBom(
    @CurrentAuth() auth: AuthContext, @Body() body: CreateBomDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.manufacturing.createBom(auth, body as CreateBomRequest, key, req.correlationId ?? newId()); }

  @Get('production-orders')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [OrderDto] })
  orders(@CurrentAuth() auth: AuthContext, @Query() query: ProductionQueryDto) {
    return this.manufacturing.listOrders(auth, query as ProductionListQuery);
  }

  @Post('production-orders')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: OrderDto })
  createOrder(
    @CurrentAuth() auth: AuthContext, @Body() body: CreateOrderDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.manufacturing.createOrder(auth, body as CreateProductionOrderRequest, key, req.correlationId ?? newId()); }

  @Post('production-orders/:id/start')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: OrderDto })
  startOrder(
    @CurrentAuth() auth: AuthContext, @Param() params: EntityParamsDto, @Body() body: StartDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.manufacturing.startOrder(auth, params.id, body as StartProductionRequest, key, req.correlationId ?? newId()); }

  @Post('production-orders/:id/complete')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: OrderDto })
  completeOrder(
    @CurrentAuth() auth: AuthContext, @Param() params: EntityParamsDto, @Body() body: CompleteDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.manufacturing.completeOrder(auth, params.id, body as CompleteProductionRequest, key, req.correlationId ?? newId()); }

  @Post('production-orders/:id/cancel')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: OrderDto })
  cancelOrder(
    @CurrentAuth() auth: AuthContext, @Param() params: EntityParamsDto, @Body() body: CancelDto,
    @Headers('idempotency-key') key: string | undefined, @Req() req: FastifyRequest,
  ) { return this.manufacturing.cancelOrder(auth, params.id, body as CancelProductionRequest, key, req.correlationId ?? newId()); }
}
