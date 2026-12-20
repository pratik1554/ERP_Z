import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import {
  parseCsv,
  normalizeRows,
  readStatement,
  firstStatementDate,
} from '../src/features/treasury/statement';
import { TreasuryTab } from '../src/features/treasury/TreasuryTab';

describe('Statement preview', () => {
  it('defaults to the first of this month and continues from the previous cutoff', () => {
    expect(firstStatementDate('2026-12-20')).toBe('2026-12-01');
    expect(firstStatementDate('2027-01-12', '2026-12-31')).toBe('2027-01-01');
  });
  it('keeps signed decimals and handles quoted references, BOM and CRLF', () => {
    const rows = normalizeRows(
      parseCsv('\uFEFFDate,Reference,Amount\r\n2026-12-11,"Cheque, ""X"" payment",-1200.010001\r\n'),
    );
    expect(rows).toEqual([{ date: '2026-12-11', reference: 'Cheque, "X" payment', amount: '-1200.010001' }]);
  });
  it('rejects invalid dates, reordered headers, zero, excess precision and broken quotes', () => {
    for (const row of ['2026-02-30,X,1', '2026-01-01,X,0', '2026-01-01,X,1.0000001', '2026-01-01,"X,1'])
      expect(() => normalizeRows(parseCsv('Date,Reference,Amount\n' + row))).toThrow();
    expect(() => normalizeRows([['reference', 'date', 'amount']])).toThrow();
  });
  it('imports an Excel sheet with a numeric amount and a text reference', async () => {
    const file = new File([readFileSync(new URL('./statement.xlsx', import.meta.url))], 'statement.xlsx');
    expect(await readStatement(file)).toEqual([
      { date: '2026-12-10', reference: '00017', amount: '-12.123456' },
    ]);
  });
  it('keeps posting actions out of the auditor view', () => {
    const client = new QueryClient();
    client.setQueryData(['treasury', 't', '', '', 0], {
      accounts: [{ id: 'a', code: '1010', name: 'Operating bank', balance: '0' }],
      currency: 'INR',
      count: 0,
      statements: [],
      ledger: [],
      report: null,
    });
    function render(role: 'tenant_admin' | 'auditor') {
      return renderToStaticMarkup(
        <MantineProvider>
          <QueryClientProvider client={client}>
            <TreasuryTab active tenantId="t" role={role} />
          </QueryClientProvider>
        </MantineProvider>,
      );
    }
    expect(render('auditor')).toContain('Operating bank');
    for (const text of ['Add account', 'Record transfer', 'Import statement']) {
      expect(render('tenant_admin')).toContain(text);
      expect(render('auditor')).not.toContain(text);
    }
  });
});
