import type { PoolClient } from 'pg';
import { reportingRateSchema, type AuthContext, type ReportingRate, type StatementRow } from '@erp/contracts';
import { DomainError } from '@erp/kernel';

export const rateColumns = `id,base_currency AS "baseCurrency",currency,effective_from::text AS "effectiveFrom",
  rate::text,source,to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt"`;

// Keep every decimal place produced by multiplying numeric(20,6) by numeric(17,8).
function units(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(14, '0'));
}
function decimal(n: bigint) {
  const digits = (n < 0n ? -n : n).toString().padStart(15, '0');
  const tail = digits.slice(-14).replace(/0+$/, '').padEnd(6, '0');
  return (n < 0n ? '-' : '') + digits.slice(0, -14) + '.' + tail;
}

export async function statement(
  client: PoolClient,
  auth: AuthContext,
  to: string,
  currency = auth.baseCurrency,
  from?: string,
) {
  const translated = currency !== auth.baseCurrency;
  // One snapshot for lines, rates and totals. Look up rates once per posting
  // date for income and once per statement for the closing balance sheet.
  const result = await client.query(
    `
    WITH movements AS MATERIALIZED (
      SELECT l.account_id,CASE WHEN $2::date IS NULL THEN $1::date ELSE e.business_date END AS dt,
        sum(l.debit-l.credit) AS net
      FROM finance.journal_entries e JOIN finance.journal_lines l
        ON l.tenant_id=e.tenant_id AND l.entry_id=e.id
      JOIN finance.accounts a ON a.tenant_id=e.tenant_id AND a.id=l.account_id
      WHERE e.business_date<=$1 AND ($2::date IS NULL OR
        (e.business_date>=$2 AND a.type IN ('revenue','expense') AND NOT EXISTS (
          SELECT FROM finance.year_closings c WHERE c.tenant_id=e.tenant_id
            AND (c.journal_id=e.id OR c.reversal_id=e.id))))
      GROUP BY l.account_id,2
    ), dates AS (
      SELECT DISTINCT dt FROM movements UNION SELECT $1::date
    ), quotes AS MATERIALIZED (
      SELECT d.dt,q.id,q.rate FROM dates d LEFT JOIN LATERAL (
        SELECT id,rate FROM finance.reporting_rates
        WHERE tenant_id=$3 AND base_currency=$4 AND currency=$5 AND effective_from<=d.dt
        ORDER BY effective_from DESC,revision DESC LIMIT 1
      ) q ON $4<>$5
    ), converted AS (
      SELECT m.account_id,sum(m.net*coalesce(q.rate,1)) AS net
      FROM movements m JOIN quotes q USING(dt) GROUP BY m.account_id
    )
    SELECT
      (SELECT min(dt)::text FROM quotes WHERE id IS NULL AND $4<>$5) AS missing,
      (SELECT jsonb_agg(r ORDER BY r."effectiveFrom") FROM (
        SELECT ${rateColumns} FROM finance.reporting_rates WHERE id IN
          (SELECT q.id FROM quotes q WHERE $2::date IS NULL OR EXISTS(SELECT FROM movements m WHERE m.dt=q.dt))
      ) r) AS rates,
      (SELECT jsonb_agg(jsonb_build_object('accountId',a.id,'code',a.code,'name',a.name,'type',a.type,
        'amount',(CASE WHEN a.type IN ('asset','expense') THEN coalesce(c.net,0)
                     ELSE -coalesce(c.net,0) END)::text) ORDER BY a.code)
        FROM finance.accounts a LEFT JOIN converted c ON a.id=c.account_id
        WHERE (a.is_active OR c.account_id IS NOT NULL)
          AND ($2::date IS NULL OR a.type IN ('revenue','expense'))) AS accounts
  `,
    [to, from ?? null, auth.tenantId, auth.baseCurrency, currency],
  );
  const row = result.rows[0];
  if (row.missing)
    throw new DomainError(
      422,
      'REPORTING_RATE_MISSING',
      'No ' + auth.baseCurrency + ' to ' + currency + ' rate on or before ' + row.missing + '.',
    );
  const rates: ReportingRate[] = reportingRateSchema.array().parse(row.rates ?? []);
  const accounts: StatementRow[] = (row.accounts ?? []).map((item: StatementRow) => ({
    ...item,
    amount: decimal(units(item.amount)),
  }));
  const lines = (type: StatementRow['type']) => accounts.filter((a) => a.type === type);
  const sum = (type: StatementRow['type']) => lines(type).reduce((n, a) => n + units(a.amount), 0n);
  const earnings = sum('revenue') - sum('expense');
  const metadata = {
    currency,
    baseCurrency: auth.baseCurrency,
    rates,
    rateMethod: translated ? (from ? 'posting-date' : 'closing') : 'base',
  };
  if (from)
    return {
      ...metadata,
      from,
      to,
      revenue: lines('revenue'),
      expenses: lines('expense'),
      totals: {
        revenue: decimal(sum('revenue')),
        expenses: decimal(sum('expense')),
        netIncome: decimal(earnings),
      },
    };
  const right = sum('liability') + sum('equity') + earnings;
  return {
    ...metadata,
    asOf: to,
    assets: lines('asset'),
    liabilities: lines('liability'),
    equity: lines('equity'),
    currentEarnings: decimal(earnings),
    balanced: sum('asset') === right,
    totals: {
      assets: decimal(sum('asset')),
      liabilities: decimal(sum('liability')),
      equity: decimal(sum('equity')),
      liabilitiesAndEquity: decimal(right),
    },
  };
}
