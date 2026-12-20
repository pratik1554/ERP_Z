import { Body, Controller, Get, Headers, Inject, Injectable, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import { CurrentAuth, Roles } from '@erp/platform';
import { DomainError, mapDatabaseError, newId, requestHash } from '@erp/kernel';
import { bankRequest, bankQuery, bankResult, bankWorkspace, type AuthContext } from '@erp/contracts';
import type { Pool } from 'pg';
import type { FastifyRequest } from 'fastify';

class TreasuryRequest extends createZodDto(bankRequest) {}
class TreasuryResult extends createZodDto(bankResult) {}
class TreasuryQuery extends createZodDto(bankQuery) {}
class TreasuryWorkspace extends createZodDto(bankWorkspace) {}

@Injectable()
export class TreasuryService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  read(auth: AuthContext, query: TreasuryQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        `
        WITH accounts AS (
          SELECT a.id,a.code,a.name,coalesce(sum(l.debit-l.credit),0)::text balance
          FROM finance.accounts a LEFT JOIN finance.journal_lines l
            ON l.account_id=a.id AND l.tenant_id=a.tenant_id
          WHERE a.is_active AND a.type='asset' AND a.code ~ '^10[0-9]{2}$' GROUP BY a.id
        ), chosen AS (
          SELECT id FROM accounts WHERE $1::uuid IS NULL OR id=$1 ORDER BY code LIMIT 1
        ), history AS (
          SELECT id,starts AS "from",ends AS "to",opening::text,closing::text,finalized_at AS "finalizedAt"
          FROM treasury.statements WHERE account_id=(SELECT id FROM chosen)
        ), book AS (
          SELECT b.id,b.booked AS date,b.description,b.reference,b.number journal,b.amount::text,
            b.item_id IS NOT NULL AS matched FROM treasury.book b WHERE b.account_id=(SELECT id FROM chosen)
        )
        SELECT $4::text currency,
          coalesce((SELECT jsonb_agg(a ORDER BY code) FROM accounts a),'[]') accounts,
          coalesce((SELECT jsonb_agg(h ORDER BY "from" DESC) FROM history h),'[]') statements,
          (SELECT coalesce(s.snapshot,treasury.report(s.id)) FROM treasury.statements s
           WHERE s.account_id=(SELECT id FROM chosen) AND ($2::uuid IS NULL OR s.id=$2)
           ORDER BY starts DESC LIMIT 1) report,
          (SELECT count(*)::int FROM book) count,
          coalesce((SELECT jsonb_agg(b) FROM (SELECT * FROM book ORDER BY date DESC,id DESC LIMIT 50 OFFSET $3) b),'[]') ledger,
          (SELECT id FROM chosen) selected`,
        [query.accountId, query.statementId, query.offset ?? 0, auth.baseCurrency],
      );
      const data = bankWorkspace.parse(rows[0]);
      if ((query.accountId && !rows[0].selected) || (query.statementId && !data.report))
        throw new DomainError(404, 'TREASURY_NOT_FOUND', 'Account or statement not found');
      return data;
    });
  }

  execute(auth: AuthContext, body: TreasuryRequest, key: string | undefined, correlation: string) {
    if (!key?.trim() || key.length > 128)
      throw new DomainError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Supply an Idempotency-Key of up to 128 characters',
      );
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query('SELECT treasury.execute_command($1,$2,$3,$4,$5,$6,$7) AS result', [
        auth.tenantId,
        auth.userId,
        key,
        requestHash({ method: 'POST', path: '/api/v1/treasury', tenantId: auth.tenantId, body }),
        body.command,
        correlation,
        newId(),
      ]);
      return bankResult.parse(rows[0].result);
    }).catch(mapDatabaseError);
  }
}

@ApiTags('treasury')
@ApiBearerAuth()
@Controller('treasury')
export class TreasuryController {
  constructor(private readonly service: TreasuryService) {}

  @Get()
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: TreasuryWorkspace })
  read(@CurrentAuth() auth: AuthContext, @Query() query: TreasuryQuery) {
    return this.service.read(auth, query);
  }

  @Post()
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ZodResponse({ status: 201, type: TreasuryResult })
  execute(
    @CurrentAuth() auth: AuthContext,
    @Body() body: TreasuryRequest,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: FastifyRequest,
  ) {
    return this.service.execute(auth, body, key, req.correlationId ?? newId());
  }
}
