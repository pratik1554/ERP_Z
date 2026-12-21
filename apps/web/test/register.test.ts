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
import { translate } from '../src/features/reports/translation';
test('unknown SKUs fail before modifying the draft', () => {
  const header = ['SKU', 'Description', 'Quantity', 'Unit price'];
  expect(() => orderLines([header, ['unknown', 'Stock', '2', '1']], [])).toThrow('row 2');
  expect(orderLines([header, ['', 'Delivery', '1', '0.100001']], [])[0]?.unitPrice).toBe('0.100001');
});
test('rate comparison rounds without binary floating point', () => {
  expect(translate('-0.000001', '0.5')).toBe('-0.000001');
  expect(translate('10000000000000.000001', '1')).toBe('10000000000000.000001');
  expect(translate('10', '0')).toBeNull();
});
