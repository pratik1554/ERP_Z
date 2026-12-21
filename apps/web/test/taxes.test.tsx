import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { preview } from '../src/features/taxes/preview';
import { TaxesTab } from '../src/features/taxes/TaxesTab';
import { TaxPicker, useTaxDetail } from '../src/features/taxes/TaxPicker';
import type { ReactNode } from 'react';

function render(node: ReactNode) {
  const client = new QueryClient();
  client.setQueryData(
    ['tax-rates', 'test'],
    [
      {
        taxCodeId: 'a',
        id: 'r1',
        code: 'TX',
        name: 'Example',
        rate: '10.0000',
        effectiveFrom: '2026-12-01',
        effectiveTo: '2026-12-10',
      },
      {
        taxCodeId: 'a',
        id: 'r2',
        code: 'TX',
        name: 'Example',
        rate: '15.0000',
        effectiveFrom: '2026-12-11',
        effectiveTo: null,
      },
    ],
  );
  client.setQueryData(['tax-report', 'test', '2026-12-01', '2026-12-20', 0], {
    currency: 'INR',
    inputTax: '2.000000',
    outputTax: '5.000000',
    netTax: '3.000000',
    inputLedger: '2.000000',
    outputLedger: '5.000000',
    count: 0,
    entries: [],
  });
  try {
    return renderToStaticMarkup(
      <MantineProvider>
        <QueryClientProvider client={client}>{node}</QueryClientProvider>
      </MantineProvider>,
    );
  } finally {
    client.clear();
  }
}

describe('Tax workspace', () => {
  it('rounds line amounts and tax independently without floating point loss', () => {
    const lines = [
      { quantity: '0.5', price: '0.000009' },
      { quantity: '1', price: '0.000005' },
    ];
    expect(preview(lines, '10')).toEqual({ subtotal: '0.000010', tax: '0.000002', total: '0.000012' });
    expect(preview([{ quantity: '1', price: '99999999999999.999999' }], '0').total).toBe(
      '99999999999999.999999',
    );
    expect(preview([{ quantity: '4', price: '25' }], '7.8125').total).toBe('107.812500');
  });
  it('uses inclusive effective dates and warns on an expired selection', () => {
    function Fixture({date}:{date:string}){
      const detail=useTaxDetail();
      return <TaxPicker tenantId="test" date={date} detail={detail} value="a" onChange={()=>{}}
        lines={[{id:'line',description:'Line',quantity:'2',price:'10'}]}/>;
    }
    const picker = (date:string)=>render(<Fixture date={date}/>);
    expect(picker('2026-12-10')).toContain('Total 22');
    expect(picker('2026-12-11')).toContain('Total 23');
    expect(picker('2026-11-30')).toContain('Select a valid rate');
  });
  it('shows register totals and restricts rate setup to administrators', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 20, 12));
      const auditor = render(<TaxesTab tenantId="test" role="auditor" />);
      expect(auditor).toContain('Matches general ledger');
      expect(auditor).toContain('INR 3');
      expect(auditor).not.toContain('Add code or rate');
      expect(render(<TaxesTab tenantId="test" role="tenant_admin" />)).toContain('Add code or rate');
    } finally {
      vi.useRealTimers();
    }
  });
});
