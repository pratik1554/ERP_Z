import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { YearEndTab } from '../src/features/periods/YearEndTab';
import type { TenantRole } from '@erp/contracts';

function render(role: TenantRole, closed = false, issues: string[] = []) {
  const client = new QueryClient();
  client.setQueryData(['periods', 't'], [{ fiscalYear: 2025 }]);
  client.setQueryData(['year-end', 't', 2025], {
    year: 2025,
    closeId: closed ? 'c' : null,
    net: '30.000000',
    currency: 'INR',
    start: '2025-01-01',
    end: '2025-12-31',
    next: '2026-01-01',
    lines: [],
    opening: [{ code: '3000', name: 'Retained Earnings', debit: '0', credit: '30.000000' }],
    unmatched: 2,
    history: [],
    issues,
  });
  return renderToStaticMarkup(
    <MantineProvider>
      <QueryClientProvider client={client}>
        <YearEndTab tenantId="t" role={role} />
      </QueryClientProvider>
    </MantineProvider>,
  );
}
describe('Year-end workspace', () => {
  it('shows the opening ledger and restricts actions to administrators', () => {
    for (const role of ['auditor', 'accountant'] as const) {
      const view = render(role);
      expect(view).toContain('Retained Earnings');
      expect(view).toContain('2026-01-01');
      expect(view).not.toContain('Review and close');
      expect(render(role, true)).not.toContain('Reopen year');
    }
    expect(render('tenant_admin')).toContain('Review and close');
    expect(render('tenant_admin', true)).toContain('Reopen year');
  });
  it('shows blocking checks and disables closing', () => {
    const view = render('tenant_admin', false, ['Finalize draft statements']);
    expect(view).toContain('Finalize draft statements');
    expect(view).toMatch(/<button[^>]*disabled[^>]*>[^]*?Review and close/);
  });
});
