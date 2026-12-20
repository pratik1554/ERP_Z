import { Inject, Injectable } from '@nestjs/common';
import { APP_POOL, idempotent, withTenantTransaction } from '@erp/db';
import {
  accountSchema,
  balanceSheetSchema,
  fiscalPeriodSchema,
  journalEntrySchema,
  postJournalResponseSchema,
  profitAndLossSchema,
  trialBalanceSchema,
  type AuthContext,
  type BalanceSheetQuery,
  type CreateAccountRequest,
  type CreateFiscalPeriodRequest,
  type JournalListQuery,
  type PostJournalRequest,
  type ProfitAndLossQuery,
  type ReverseJournalRequest,
  type UpdateAccountRequest,
} from '@erp/contracts';
import {
  compareMoney,
  DomainError,
  mapDatabaseError,
  newId as createId,
  requestHash as hashRequest,
} from '@erp/kernel';
import type { Pool, PoolClient } from 'pg';

@Injectable()
export class FinanceService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async postJournal(
    auth: AuthContext,
    input: PostJournalRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      return this.executePost(client, auth, {
        entryId: createId(),
        auditEventId: createId(),
        outboxEventId: createId(),
        businessDate: input.businessDate,
        description: input.description,
        currency: input.currency,
        lines: input.lines,
        reversesEntryId: null,
        reason: input.description,
        idempotencyKey,
        requestHash: hashRequest({
          method: 'POST',
          path: '/api/v1/journals',
          tenantId: auth.tenantId,
          body: input,
        }),
        correlationId,
      });
    }).catch(mapDatabaseError);
  }

  async reverseJournal(
    auth: AuthContext,
    journalId: string,
    input: ReverseJournalRequest,
    idempotencyKey: string | undefined,
    correlationId: string,
  ) {
    this.requireIdempotencyKey(idempotencyKey);
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const original = await client.query(
        'SELECT id, currency FROM finance.journal_entries WHERE id = $1',
        [journalId],
      );
      const originalEntry = original.rows[0];
      if (!originalEntry) {
        throw new DomainError(404, 'JOURNAL_NOT_FOUND', 'Journal entry not found');
      }
      const lines = await client.query(
        `SELECT account_id, debit, credit, description
         FROM finance.journal_lines WHERE entry_id = $1 ORDER BY line_number`,
        [journalId],
      );

      return this.executePost(client, auth, {
        entryId: createId(),
        auditEventId: createId(),
        outboxEventId: createId(),
        businessDate: input.businessDate,
        description: `Reversal: ${input.reason}`,
        currency: originalEntry.currency,
        lines: lines.rows.map((line) => ({
          accountId: line.account_id,
          debit: line.credit,
          credit: line.debit,
          description: `Reversal of ${line.description ?? originalEntry.id}`,
        })),
        reversesEntryId: journalId,
        reason: input.reason,
        idempotencyKey,
        requestHash: hashRequest({
          method: 'POST',
          path: `/api/v1/journals/${journalId}/reverse`,
          tenantId: auth.tenantId,
          body: input,
        }),
        correlationId,
      });
    }).catch(mapDatabaseError);
  }

  async getJournal(auth: AuthContext, journalId: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query('SELECT finance.journal_json($1) AS journal', [journalId]);
      const journal = result.rows[0]?.journal;
      return journal ? journalEntrySchema.parse(journal) : null;
    });
  }

  async listJournals(auth: AuthContext, query: JournalListQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT e.id, e.tenant_id, e.entry_number, e.fiscal_year, e.business_date,
                e.description, e.currency, e.reverses_entry_id, e.created_by, e.created_at,
                jsonb_agg(jsonb_build_object(
                  'id', l.id,
                  'lineNumber', l.line_number,
                  'accountId', l.account_id,
                  'debit', l.debit::text,
                  'credit', l.credit::text,
                  'description', l.description
                ) ORDER BY l.line_number) AS lines
         FROM finance.journal_entries e
         JOIN finance.journal_lines l
           ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
         WHERE ($1::date IS NULL OR e.business_date >= $1)
           AND ($2::date IS NULL OR e.business_date <= $2)
         GROUP BY e.id
         ORDER BY e.business_date DESC, e.fiscal_year DESC, e.entry_number DESC
         LIMIT $3`,
        [query.from ?? null, query.to ?? null, query.limit ?? 50],
      );
      return result.rows.map((row) => journalEntrySchema.parse({
        id: row.id,
        tenantId: row.tenant_id,
        entryNumber: Number(row.entry_number),
        fiscalYear: Number(row.fiscal_year),
        businessDate: toIsoDate(row.business_date),
        description: row.description,
        currency: row.currency,
        reversesEntryId: row.reverses_entry_id,
        createdBy: row.created_by,
        createdAt: toIsoTimestamp(row.created_at),
        lines: row.lines,
      }));
    });
  }

  async listAccounts(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, code, name, type, is_active, description, version
         FROM finance.accounts ORDER BY code`,
      );
      return result.rows.map((row) => accountSchema.parse({
        id: row.id,
        code: row.code,
        name: row.name,
        type: row.type,
        isActive: row.is_active,
        description: row.description,
        version: Number(row.version),
      }));
    });
  }

  async getTrialBalance(auth: AuthContext, asOf: string) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `WITH movements AS (
           SELECT l.account_id, l.debit, l.credit
           FROM finance.journal_lines l
           JOIN finance.journal_entries e
             ON e.tenant_id = l.tenant_id
            AND e.id = l.entry_id
            AND e.business_date <= $1
         )
         SELECT a.id, a.code, a.name, a.type,
                COALESCE(sum(m.debit), 0)::text AS debit,
                COALESCE(sum(m.credit), 0)::text AS credit,
                (COALESCE(sum(m.debit), 0) - COALESCE(sum(m.credit), 0))::text AS balance
         FROM finance.accounts a
         LEFT JOIN movements m ON m.account_id = a.id
         WHERE a.is_active = true
         GROUP BY a.id, a.code, a.name, a.type
         ORDER BY a.code`,
        [asOf],
      );
      const totals = await client.query(
        `SELECT COALESCE(sum(l.debit), 0)::text AS debit,
                COALESCE(sum(l.credit), 0)::text AS credit
         FROM finance.journal_lines l
         JOIN finance.journal_entries e
           ON e.tenant_id = l.tenant_id
          AND e.id = l.entry_id
          AND e.business_date <= $1`,
        [asOf],
      );
      const totalDebit = totals.rows[0]?.debit ?? '0';
      const totalCredit = totals.rows[0]?.credit ?? '0';
      return trialBalanceSchema.parse({
        asOf,
        currency: auth.baseCurrency,
        rows: result.rows.map((row) => ({
          accountId: row.id,
          code: row.code,
          name: row.name,
          type: row.type,
          debit: row.debit,
          credit: row.credit,
          balance: row.balance,
        })),
        totals: { debit: totalDebit, credit: totalCredit },
        balanced: compareMoney(totalDebit, totalCredit) === 0,
      });
    });
  }

  async listPeriods(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, fiscal_year, start_date, end_date, status, created_at
         FROM finance.fiscal_periods
         ORDER BY start_date DESC, id`,
      );
      return result.rows.map(mapPeriod);
    });
  }

  async createPeriod(
    auth: AuthContext,
    input: CreateFiscalPeriodRequest,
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
            path: '/api/v1/periods',
            tenantId: auth.tenantId,
            body: input,
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT finance.create_period($1, $2, $3, $4, $5, $6, $7, $8, $9) AS period`,
            [
              createId(),
              auth.tenantId,
              auth.userId,
              input.fiscalYear,
              input.startDate,
              input.endDate,
              correlationId,
              createId(),
              createId(),
            ],
          );
          return fiscalPeriodSchema.parse(result.rows[0]?.period);
        },
        (raw) => fiscalPeriodSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async setPeriodStatus(
    auth: AuthContext,
    periodId: string,
    targetStatus: 'open' | 'hard_closed',
    reason: string,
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
            path: `/api/v1/periods/${periodId}/${targetStatus === 'open' ? 'reopen' : 'close'}`,
            tenantId: auth.tenantId,
            body: { periodId, targetStatus, reason },
          }),
        },
        async () => {
          const result = await client.query(
            `SELECT finance.set_period_status($1, $2, $3, $4, $5, $6, $7, $8) AS period`,
            [
              periodId,
              auth.tenantId,
              auth.userId,
              targetStatus,
              reason,
              correlationId,
              createId(),
              createId(),
            ],
          );
          return fiscalPeriodSchema.parse(result.rows[0]?.period);
        },
        (raw) => fiscalPeriodSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async createAccount(
    auth: AuthContext,
    input: CreateAccountRequest,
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
          hash: hashRequest({ method: 'POST', path: '/api/v1/accounts', tenantId: auth.tenantId, body: input }),
        },
        async () => {
          const result = await client.query(
            'SELECT finance.create_account($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS account',
            [createId(), auth.tenantId, auth.userId, input.code, input.name, input.type, input.description, createId(), correlationId, createId()],
          );
          return accountSchema.parse(result.rows[0]?.account);
        },
        (raw) => accountSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async updateAccount(
    auth: AuthContext,
    accountId: string,
    input: UpdateAccountRequest,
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
          hash: hashRequest({ method: 'PATCH', path: `/api/v1/accounts/${accountId}`, tenantId: auth.tenantId, body: input }),
        },
        async () => {
          const result = await client.query(
            'SELECT finance.update_account($1,$2,$3,$4,$5::jsonb,$6,$7,$8) AS account',
            [auth.tenantId, auth.userId, accountId, input.expectedVersion, JSON.stringify(input), createId(), correlationId, createId()],
          );
          return accountSchema.parse(result.rows[0]?.account);
        },
        (raw) => accountSchema.parse(raw),
      );
    }).catch(mapDatabaseError);
  }

  async getProfitAndLoss(auth: AuthContext, query: ProfitAndLossQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const rows = await client.query(
        `WITH movements AS (
           SELECT l.account_id, sum(l.debit) AS debit, sum(l.credit) AS credit
           FROM finance.journal_lines l
           JOIN finance.journal_entries e
             ON e.tenant_id = l.tenant_id
            AND e.id = l.entry_id
            AND e.business_date BETWEEN $1 AND $2
            AND NOT EXISTS (SELECT 1 FROM finance.year_closings c WHERE c.tenant_id=e.tenant_id
              AND (c.journal_id=e.id OR c.reversal_id=e.id))
           GROUP BY l.account_id
         )
         SELECT a.id, a.code, a.name, a.type,
                (CASE WHEN a.type = 'revenue'
                      THEN COALESCE(m.credit, 0) - COALESCE(m.debit, 0)
                      ELSE COALESCE(m.debit, 0) - COALESCE(m.credit, 0)
                 END)::text AS amount
         FROM finance.accounts a
         LEFT JOIN movements m ON m.account_id = a.id
         WHERE a.is_active = true AND a.type IN ('revenue', 'expense')
         ORDER BY a.code`,
        [query.from, query.to],
      );
      const totals = await client.query(
        `WITH movements AS (
           SELECT l.account_id, sum(l.debit) AS debit, sum(l.credit) AS credit
           FROM finance.journal_lines l
           JOIN finance.journal_entries e
             ON e.tenant_id = l.tenant_id
            AND e.id = l.entry_id
            AND e.business_date BETWEEN $1 AND $2
            AND NOT EXISTS (SELECT 1 FROM finance.year_closings c WHERE c.tenant_id=e.tenant_id
              AND (c.journal_id=e.id OR c.reversal_id=e.id))
           GROUP BY l.account_id
         ), amounts AS (
           SELECT a.type,
                  CASE WHEN a.type = 'revenue'
                        THEN COALESCE(m.credit, 0) - COALESCE(m.debit, 0)
                        ELSE COALESCE(m.debit, 0) - COALESCE(m.credit, 0)
                   END AS amount
           FROM finance.accounts a
           LEFT JOIN movements m ON m.account_id = a.id
           WHERE a.is_active = true AND a.type IN ('revenue', 'expense')
         )
         SELECT COALESCE(sum(CASE WHEN type = 'revenue' THEN amount END), 0)::text AS revenue,
                COALESCE(sum(CASE WHEN type = 'expense' THEN amount END), 0)::text AS expenses,
                (COALESCE(sum(CASE WHEN type = 'revenue' THEN amount END), 0)
                 - COALESCE(sum(CASE WHEN type = 'expense' THEN amount END), 0))::text AS net_income
         FROM amounts`,
        [query.from, query.to],
      );
      const revenue = rows.rows
        .filter((row) => row.type === 'revenue')
        .map(mapStatementRow);
      const expenses = rows.rows
        .filter((row) => row.type === 'expense')
        .map(mapStatementRow);
      return profitAndLossSchema.parse({
        from: query.from,
        to: query.to,
        currency: auth.baseCurrency,
        revenue,
        expenses,
        totals: {
          revenue: totals.rows[0]?.revenue ?? '0',
          expenses: totals.rows[0]?.expenses ?? '0',
          netIncome: totals.rows[0]?.net_income ?? '0',
        },
      });
    });
  }

  async getBalanceSheet(auth: AuthContext, query: BalanceSheetQuery) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const rows = await client.query(
        `WITH movements AS (
           SELECT l.account_id, sum(l.debit) AS debit, sum(l.credit) AS credit
           FROM finance.journal_lines l
           JOIN finance.journal_entries e
             ON e.tenant_id = l.tenant_id
            AND e.id = l.entry_id
            AND e.business_date <= $1
           GROUP BY l.account_id
         )
         SELECT a.id, a.code, a.name, a.type,
                (CASE WHEN a.type IN ('asset', 'expense')
                      THEN COALESCE(m.debit, 0) - COALESCE(m.credit, 0)
                      ELSE COALESCE(m.credit, 0) - COALESCE(m.debit, 0)
                 END)::text AS amount
         FROM finance.accounts a
         LEFT JOIN movements m ON m.account_id = a.id
         WHERE a.is_active = true
         ORDER BY a.code`,
        [query.asOf],
      );
      const totals = await client.query(
        `WITH movements AS (
           SELECT l.account_id, sum(l.debit) AS debit, sum(l.credit) AS credit
           FROM finance.journal_lines l
           JOIN finance.journal_entries e
             ON e.tenant_id = l.tenant_id
            AND e.id = l.entry_id
            AND e.business_date <= $1
           GROUP BY l.account_id
         ), amounts AS (
           SELECT a.type,
                  CASE WHEN a.type IN ('asset', 'expense')
                        THEN COALESCE(m.debit, 0) - COALESCE(m.credit, 0)
                        ELSE COALESCE(m.credit, 0) - COALESCE(m.debit, 0)
                   END AS amount
           FROM finance.accounts a
           LEFT JOIN movements m ON m.account_id = a.id
           WHERE a.is_active = true
         )
         SELECT COALESCE(sum(CASE WHEN type = 'asset' THEN amount END), 0)::text AS assets,
                COALESCE(sum(CASE WHEN type = 'liability' THEN amount END), 0)::text AS liabilities,
                COALESCE(sum(CASE WHEN type = 'equity' THEN amount END), 0)::text AS equity,
                (COALESCE(sum(CASE WHEN type = 'revenue' THEN amount END), 0)
                 - COALESCE(sum(CASE WHEN type = 'expense' THEN amount END), 0))::text AS current_earnings,
                (COALESCE(sum(CASE WHEN type = 'liability' THEN amount END), 0)
                 + COALESCE(sum(CASE WHEN type = 'equity' THEN amount END), 0)
                 + COALESCE(sum(CASE WHEN type = 'revenue' THEN amount END), 0)
                 - COALESCE(sum(CASE WHEN type = 'expense' THEN amount END), 0))::text AS liabilities_and_equity
         FROM amounts`,
        [query.asOf],
      );
      const total = totals.rows[0] ?? {};
      const assets = total.assets ?? '0';
      const liabilitiesAndEquity = total.liabilities_and_equity ?? '0';
      return balanceSheetSchema.parse({
        asOf: query.asOf,
        currency: auth.baseCurrency,
        assets: rows.rows.filter((row) => row.type === 'asset').map(mapStatementRow),
        liabilities: rows.rows.filter((row) => row.type === 'liability').map(mapStatementRow),
        equity: rows.rows.filter((row) => row.type === 'equity').map(mapStatementRow),
        currentEarnings: total.current_earnings ?? '0',
        totals: {
          assets,
          liabilities: total.liabilities ?? '0',
          equity: total.equity ?? '0',
          liabilitiesAndEquity,
        },
        balanced: compareMoney(assets, liabilitiesAndEquity) === 0,
      });
    });
  }

  private async executePost(
    client: PoolClient,
    auth: AuthContext,
    input: {
      entryId: string;
      auditEventId: string;
      outboxEventId: string;
      businessDate: string;
      description: string;
      currency: string;
      lines: PostJournalRequest['lines'];
      reversesEntryId: string | null;
      reason: string;
      idempotencyKey: string;
      requestHash: string;
      correlationId: string;
    },
  ) {
    const result = await client.query(
      `SELECT finance.post_journal(
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15
      ) AS response`,
      [
        input.entryId,
        input.auditEventId,
        input.outboxEventId,
        auth.tenantId,
        auth.userId,
        input.idempotencyKey,
        input.requestHash,
        input.businessDate,
        input.description,
        input.currency,
        JSON.stringify(input.lines.map((line) => ({
          account_id: line.accountId,
          debit: line.debit,
          credit: line.credit,
          description: line.description ?? null,
        }))),
        input.reversesEntryId,
        input.reason,
        input.correlationId,
        createId(),
      ],
    );
    return postJournalResponseSchema.parse(result.rows[0]?.response);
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

function mapPeriod(row: Record<string, unknown>) {
  return fiscalPeriodSchema.parse({
    id: row.id,
    fiscalYear: Number(row.fiscal_year),
    startDate: toIsoDate(row.start_date),
    endDate: toIsoDate(row.end_date),
    status: row.status,
    createdAt: toIsoTimestamp(row.created_at),
  });
}

function mapStatementRow(row: Record<string, unknown>) {
  return {
    accountId: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    amount: row.amount,
  };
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
