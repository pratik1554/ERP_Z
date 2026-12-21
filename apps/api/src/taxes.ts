import { Body, Controller, Get, Headers, Inject, Injectable, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import { CurrentAuth, Roles } from '@erp/platform';
import { DomainError, mapDatabaseError, newId, requestHash } from '@erp/kernel';
import {
  rateSchema,
  scheduleRateSchema,
  postedRateSchema,
  taxQuerySchema,
  taxReportSchema,
  type AuthContext,
} from '@erp/contracts';
import type { Pool } from 'pg';
import type { FastifyRequest } from 'fastify';

class TaxRateDto extends createZodDto(rateSchema) {}
class ScheduleRateDto extends createZodDto(scheduleRateSchema) {}
class PostedRateDto extends createZodDto(postedRateSchema) {}
class TaxQueryDto extends createZodDto(taxQuerySchema) {}
class TaxReportDto extends createZodDto(taxReportSchema) {}

@Injectable()
export class TaxesService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async list(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(`SELECT r.id,c.id AS "taxCodeId",c.code,c.name,r.rate::text,
        r.effective_from::text AS "effectiveFrom",r.effective_to::text AS "effectiveTo"
        FROM taxes.tax_codes c JOIN taxes.tax_rates r ON r.tenant_id=c.tenant_id AND r.tax_code_id=c.id
        WHERE c.is_active ORDER BY c.code,r.effective_from DESC`);
      return rows.map((row) => rateSchema.parse(row));
    });
  }

  async schedule(auth: AuthContext, body: ScheduleRateDto, key: string | undefined, correlation: string) {
    if (!key?.trim() || key.length > 128)
      throw new DomainError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Supply an Idempotency-Key of up to 128 characters',
      );
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        'SELECT taxes.schedule($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) AS response',
        [
          auth.tenantId,
          auth.userId,
          key,
          requestHash({ method: 'POST', path: '/api/v1/taxes/rates', tenantId: auth.tenantId, body }),
          body.taxCodeId,
          body.code,
          body.name,
          body.rate,
          body.effectiveFrom,
          body.effectiveTo,
          body.supersede,
          correlation,
          newId(),
        ],
      );
      return postedRateSchema.parse(rows[0].response);
    }).catch(mapDatabaseError);
  }

  async report(auth: AuthContext, q: TaxQueryDto) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      // Read detail, totals and GL controls in one statement, even while invoices are posting.
      const { rows } = await client.query(
        `WITH period AS (
        SELECT * FROM taxes.tax_ledger WHERE business_date BETWEEN $1 AND $2
      ), totals AS (
        SELECT count(*)::int AS count,
          coalesce(sum(tax_amount) FILTER (WHERE direction='input'),0) AS input,
          coalesce(sum(tax_amount) FILTER (WHERE direction='output'),0) AS output FROM period
      ), controls AS (
        SELECT coalesce(sum(l.debit-l.credit) FILTER (WHERE a.code='1300'),0) AS input,
               coalesce(sum(l.credit-l.debit) FILTER (WHERE a.code='2300'),0) AS output
        FROM finance.journal_entries e JOIN finance.journal_lines l ON l.tenant_id=e.tenant_id AND l.entry_id=e.id
        JOIN finance.accounts a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
        WHERE e.business_date BETWEEN $1 AND $2 AND a.code IN ('1300','2300')
      ), detail AS (
        SELECT id,direction,source_type AS "sourceType",source_id AS "sourceId",source_label AS "sourceLabel",
          supplier_state AS "supplierState", supply_state AS "placeOfSupply",
          CASE WHEN supply_state IS NOT NULL THEN
            (CASE WHEN supply_state=supplier_state THEN round(tax_amount/2,6) ELSE 0 END)::text END cgst,
          CASE WHEN supply_state IS NOT NULL THEN
            (CASE WHEN supply_state=supplier_state THEN tax_amount-round(tax_amount/2,6) ELSE 0 END)::text END sgst,
          CASE WHEN supply_state IS NOT NULL THEN
            (CASE WHEN supply_state<>supplier_state THEN tax_amount ELSE 0 END)::text END igst,
          party,business_date::text AS "businessDate",tax_code AS "taxCode",tax_rate::text AS "taxRate",
          taxable_amount::text AS "taxableAmount",tax_amount::text AS "taxAmount",
          journal_entry_id AS "journalEntryId",reversal_of AS "reversalOf"
        FROM period ORDER BY business_date DESC,created_at DESC,id DESC LIMIT $3 OFFSET $4
      )
      SELECT $5::text currency,t.count,
        t.input::text AS "inputTax",t.output::text AS "outputTax",(t.output-t.input)::text AS "netTax",
        g.input::text AS "inputLedger",g.output::text AS "outputLedger",
        coalesce((SELECT jsonb_agg(detail) FROM detail),'[]'::jsonb) entries
      FROM totals t CROSS JOIN controls g`,
        [q.from, q.to, q.limit ?? 25, q.offset ?? 0, auth.baseCurrency],
      );
      return taxReportSchema.parse(rows[0]);
    });
  }
}

@ApiTags('taxes')
@ApiBearerAuth()
@Controller('taxes')
export class TaxesController {
  constructor(private readonly taxes: TaxesService) {}

  @Get('rates')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [TaxRateDto] })
  rates(@CurrentAuth() auth: AuthContext) {
    return this.taxes.list(auth);
  }

  @Post('rates')
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ZodResponse({ status: 201, type: PostedRateDto })
  schedule(
    @CurrentAuth() auth: AuthContext,
    @Body() body: ScheduleRateDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: FastifyRequest,
  ) {
    return this.taxes.schedule(auth, body, key, req.correlationId ?? newId());
  }

  @Get('report')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: TaxReportDto })
  report(@CurrentAuth() auth: AuthContext, @Query() query: TaxQueryDto) {
    return this.taxes.report(auth, query);
  }
}
