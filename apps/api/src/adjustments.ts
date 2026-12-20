import { Body, Controller, Get, Headers, Inject, Injectable, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import { CurrentAuth, Roles } from '@erp/platform';
import { DomainError, mapDatabaseError, newId, requestHash } from '@erp/kernel';
import {
  adjustmentSchema,
  adjustmentQuerySchema,
  adjustmentSourceSchema,
  createAdjustmentSchema,
  postAdjustmentResponseSchema,
  type AuthContext,
} from '@erp/contracts';
import type { Pool } from 'pg';
import type { FastifyRequest } from 'fastify';

class AdjustmentDto extends createZodDto(adjustmentSchema) {}
class AdjustmentSourceDto extends createZodDto(adjustmentSourceSchema) {}
class AdjustmentQueryDto extends createZodDto(adjustmentQuerySchema) {}
class CreateAdjustmentDto extends createZodDto(createAdjustmentSchema) {}
class PostedAdjustmentDto extends createZodDto(postAdjustmentResponseSchema) {}

@Injectable()
export class AdjustmentsService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async sources(auth: AuthContext, query: AdjustmentQueryDto) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT side, source_id AS "sourceId", source_line_id AS "sourceLineId", party,
                fiscal_year AS "fiscalYear", source_number::int AS "sourceNumber", line_number AS "lineNumber",
                description, earliest::text, invoice_id AS "invoiceId", label AS "invoiceLabel",
                remaining::text, price::text, adjustable::text, tax_rate::text AS "taxRate", tax_code AS "taxCode", warehouse_id AS "warehouseId"
           FROM adjustments.available
          WHERE side = $1 AND CASE WHEN $2::boolean THEN adjustable > 0
            ELSE item_id IS NOT NULL AND remaining > 0 END
          ORDER BY business_date DESC, source_number DESC, line_number, source_line_id
          LIMIT $3 OFFSET $4`,
        [query.side, query.mode === 'note', query.limit ?? 25, query.offset ?? 0],
      );
      return result.rows.map((r) => adjustmentSourceSchema.parse(r));
    });
  }

  async history(auth: AuthContext, query: AdjustmentQueryDto) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT adjustments.snapshot(d) AS document FROM adjustments.documents d
         WHERE kind = ANY($1::text[]) ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`,
        [
          query.side === 'sales'
            ? ['sales_return', 'customer_credit']
            : ['purchase_return', 'supplier_debit'],
          query.limit ?? 25,
          query.offset ?? 0,
        ],
      );
      return result.rows.map((r) => adjustmentSchema.parse(r.document));
    });
  }

  async post(auth: AuthContext, body: CreateAdjustmentDto, key: string | undefined, correlation: string) {
    if (!key?.trim() || key.length > 128)
      throw new DomainError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Supply an Idempotency-Key of up to 128 characters',
      );
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        'SELECT adjustments.post($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS response',
        [
          auth.tenantId,
          auth.userId,
          key,
          requestHash({ method: 'POST', path: '/api/v1/adjustments', tenantId: auth.tenantId, body }),
          body.kind,
          body.sourceLineId,
          body.invoiceId,
          body.businessDate,
          body.quantity,
          body.amount,
          body.reason,
          correlation,
          newId(),
        ],
      );
      return postAdjustmentResponseSchema.parse(result.rows[0]?.response);
    }).catch(mapDatabaseError);
  }
}

@ApiTags('returns and notes')
@ApiBearerAuth()
@Controller('adjustments')
export class AdjustmentsController {
  constructor(private readonly service: AdjustmentsService) {}

  @Get('sources')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [AdjustmentSourceDto] })
  sources(@CurrentAuth() auth: AuthContext, @Query() query: AdjustmentQueryDto) {
    return this.service.sources(auth, query);
  }

  @Get()
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [AdjustmentDto] })
  history(@CurrentAuth() auth: AuthContext, @Query() query: AdjustmentQueryDto) {
    return this.service.history(auth, query);
  }

  @Post()
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ZodResponse({ status: 201, type: PostedAdjustmentDto })
  post(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateAdjustmentDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: FastifyRequest,
  ) {
    return this.service.post(auth, body, key, req.correlationId ?? newId());
  }
}
