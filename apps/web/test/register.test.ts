import { expect, test } from 'vitest';
import { csv } from '../src/utils/csv';
import { parseCsv } from '../src/features/treasury/statement';
import { preview } from '../src/features/taxes/preview';

test('export preserves negative money, escapes quotes and neutralizes formulas', () => {
  expect(parseCsv(csv([['=2+1', '-17.25', 'John "J", Inc.', ' @SUM(A1)']]))).toEqual([
    ["'=2+1", '-17.25', 'John "J", Inc.', "' @SUM(A1)"],
  ]);
});
test('invoice preview uses overrides and the default rate', () => {
  expect(
    preview(
      [
        { price: '10', quantity: '4' },
        { price: '100', quantity: '1', rate: '5' },
      ],
      '10',
    ),
  ).toEqual({ subtotal: '140.000000', tax: '9.000000', total: '149.000000' });
});

import { orderLines } from '../src/features/sales/orderImport';
import { statementRows } from '../src/features/reports/statementExport';
test('unknown SKUs fail before modifying the draft', () => {
  const header = ['SKU', 'Description', 'Quantity', 'Unit price'];
  expect(() => orderLines([header, ['unknown', 'Stock', '2', '1']], [])).toThrow('row 2');
  expect(orderLines([header, ['', 'Delivery', '1', '0.100001']], [])[0]?.unitPrice).toBe('0.100001');
});
test('statement exports preserve the rate source and full converted precision', () => {
  const rows = statementRows({
    currency: 'USD',
    baseCurrency: 'INR',
    rateMethod: 'closing',
    asOf: '2026-12-31',
    rates: [
      {
        id: 'one',
        currency: 'USD',
        baseCurrency: 'INR',
        effectiveFrom: '2026-01-01',
        rate: '0.01234567',
        source: 'Treasury',
        recordedAt: '2026-01-01T00:00:00Z',
      },
    ],
    assets: [],
    liabilities: [],
    equity: [],
    currentEarnings: '0',
    balanced: true,
    totals: {
      assets: '0.00000001234567',
      equity: '0.00000001234567',
      liabilities: '0',
      liabilitiesAndEquity: '0.00000001234567',
    },
  });
  expect(rows).toContainEqual(['assets', '0.00000001234567']);
  expect(rows.at(-1)).toContain('Treasury');
});
