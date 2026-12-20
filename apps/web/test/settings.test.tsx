import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SettingsTab } from '../src/features/settings/SettingsTab';

function render(node: ReactNode) {
  const client = new QueryClient();
  client.setQueryData(['tenant-profile', 'test'], {
    id: '01900000-0000-7000-8000-000000000001',
    name: 'Acme Distribution',
    baseCurrency: 'INR',
    timezone: 'Asia/Kolkata',
    legalName: 'Acme Distribution Pvt Ltd',
    email: null,
    taxId: '27AAACA1234A1Z0',
    phone: null,
    addressLine1: '12 Market Road',
    addressLine2: null,
    city: 'Pune',
    state: 'Maharashtra',
    postalCode: '411001',
    country: 'IN',
    version: 3,
    updatedAt: '2026-12-20T00:00:00.000Z',
  });
  client.setQueryData(['accounts', 'test'], []);
  client.setQueryData(['master-records', 'test', 'customers'], []);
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

describe('Settings workspace', () => {
  it('shows the company profile and hides writes from auditors', () => {
    const auditor = render(<SettingsTab tenantId="test" role="auditor" />);
    expect(auditor).toContain('Company profile');
    expect(auditor).toContain('Version 3');
    expect(auditor).toContain('Tax ID (GSTIN)');
    expect(auditor).not.toContain('Save profile');
    expect(auditor).not.toContain('Add account');
  });

  it('offers maintenance controls to administrators', () => {
    const admin = render(<SettingsTab tenantId="test" role="tenant_admin" />);
    expect(admin).toContain('Save profile');
    expect(admin).toContain('Add account');
    expect(admin).toContain('Chart of accounts');
    expect(admin).toContain('Master records');
  });
});