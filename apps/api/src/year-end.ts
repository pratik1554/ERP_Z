import { Body, Controller, Get, Headers, Inject, Injectable, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import { CurrentAuth, Roles } from '@erp/platform';
import { DomainError, mapDatabaseError, newId, requestHash } from '@erp/kernel';
import { yearCommand, yearQuery, yearResult, yearReport, type AuthContext } from '@erp/contracts';
import type { Pool } from 'pg';
import type { FastifyRequest } from 'fastify';

class YearEndRequest extends createZodDto(yearCommand) {}
class YearEndResult extends createZodDto(yearResult) {}
class YearEndQuery extends createZodDto(yearQuery) {}
class YearEndWorkspace extends createZodDto(yearReport) {}

@Injectable()
export class YearEndService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  read(auth: AuthContext, query: YearEndQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        `
        WITH preview AS MATERIALIZED (SELECT finance.year_preview($1,$2) doc)
        SELECT doc, encode(public.digest(doc::text,'sha256'),'hex') version,
          coalesce((SELECT jsonb_agg(jsonb_build_object(
            'closedAt',closed_at,'reason',reason,'journalId',journal_id,'net',report->>'net',
            'reopenedAt',reopened_at,'reopenReason',reopen_reason,'reversalId',reversal_id
          ) ORDER BY closed_at DESC) FROM finance.year_closings WHERE tenant_id=$1 AND fiscal_year=$2),'[]') history
        FROM preview`,
        [auth.tenantId, query.year],
      );
      const { doc, version, history } = rows[0];
      return yearReport.parse({ ...doc, version, history, currency: auth.baseCurrency });
    }).catch(mapDatabaseError);
  }

  execute(auth: AuthContext, body: YearEndRequest, key: string | undefined, correlation: string) {
    if (!key?.trim() || key.length > 128)
      throw new DomainError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Supply an Idempotency-Key of up to 128 characters',
      );
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query('SELECT finance.change_year($1,$2,$3,$4,$5,$6,$7) AS result', [
        auth.tenantId,
        auth.userId,
        key,
        requestHash({ method: 'POST', path: '/api/v1/year-end', tenantId: auth.tenantId, body }),
        body,
        correlation,
        newId(),
      ]);
      return yearResult.parse(rows[0].result);
    }).catch(mapDatabaseError);
  }
}

@ApiTags('year-end')
@ApiBearerAuth()
@Controller('year-end')
export class YearEndController {
  constructor(private readonly service: YearEndService) {}

  @Get()
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: YearEndWorkspace })
  read(@CurrentAuth() auth: AuthContext, @Query() query: YearEndQuery) {
    return this.service.read(auth, query);
  }

  @Post()
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ZodResponse({ status: 201, type: YearEndResult })
  execute(
    @CurrentAuth() auth: AuthContext,
    @Body() body: YearEndRequest,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: FastifyRequest,
  ) {
    return this.service.execute(auth, body, key, req.correlationId ?? newId());
  }
}
