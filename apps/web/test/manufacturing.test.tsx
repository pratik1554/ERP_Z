import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ManufacturingTab } from '../src/features/manufacturing/ManufacturingTab';

const finishedId = '01900000-0000-7000-8000-000000000101';
const componentId = '01900000-0000-7000-8000-000000000102';
const warehouseId = '01900000-0000-7000-8000-000000000103';
const bomV1 = '01900000-0000-7000-8000-000000000104';
const bomV2 = '01900000-0000-7000-8000-000000000105';

const boms = [
  {
    id: bomV1, finishedItemId: finishedId, finishedSku: 'FG-1', finishedName: 'Finished good',
    outputQuantity: '1.000000', versionNo: 1, isActive: false, version: 2, createdAt: '2026-12-01T00:00:00.000Z',
    lines: [{ id: '01900000-0000-7000-8000-000000000106', lineNumber: 1, componentItemId: componentId, componentSku: 'RM-1', componentName: 'Raw material', quantity: '2.000000', warehouseId }],
  },
  {
    id: bomV2, finishedItemId: finishedId, finishedSku: 'FG-1', finishedName: 'Finished good',
    outputQuantity: '1.000000', versionNo: 2, isActive: true, version: 1, createdAt: '2026-12-10T00:00:00.000Z',
    lines: [{ id: '01900000-0000-7000-8000-000000000107', lineNumber: 1, componentItemId: componentId, componentSku: 'RM-1', componentName: 'Raw material', quantity: '3.000000', warehouseId: null }],
  },
];

const orders = [
  {
    id: '01900000-0000-7000-8000-000000000108', orderNumber: 1, fiscalYear: 2026, bomId: bomV2,
    finishedItemId: finishedId, finishedSku: 'FG-1', finishedName: 'Finished good', quantity: '2.000000',
    warehouseId, plannedDate: '2026-12-18', startedOn: '2026-12-18', completedOn: null,
    goodQuantity: null, scrapQuantity: null, status: 'in_progress', wipValue: '20.000000',
    issueEntryId: null, completeEntryId: null, journalIssueId: null, journalCompleteId: null,
    cancelReason: null, createdBy: '01900000-0000-7000-8000-000000000001', version: 2,
    createdAt: '2026-12-18T00:00:00.000Z',
  },
  {
    id: '01900000-0000-7000-8000-000000000109', orderNumber: 2, fiscalYear: 2026, bomId: bomV1,
    finishedItemId: finishedId, finishedSku: 'FG-1', finishedName: 'Finished good', quantity: '1.000000',
    warehouseId, plannedDate: '2026-12-19', startedOn: null, completedOn: null,
    goodQuantity: null, scrapQuantity: null, status: 'cancelled', wipValue: '0.000000',
    issueEntryId: null, completeEntryId: null, journalIssueId: null, journalCompleteId: null,
    cancelReason: 'Material shortage', createdBy: '01900000-0000-7000-8000-000000000001', version: 2,
    createdAt: '2026-12-19T00:00:00.000Z',
  },
  {
    id: '01900000-0000-7000-8000-000000000110', orderNumber: 3, fiscalYear: 2026, bomId: bomV2,
    finishedItemId: finishedId, finishedSku: 'FG-1', finishedName: 'Finished good', quantity: '5.000000',
    warehouseId, plannedDate: '2026-12-20', startedOn: null, completedOn: null,
    goodQuantity: null, scrapQuantity: null, status: 'planned', wipValue: '0.000000',
    issueEntryId: null, completeEntryId: null, journalIssueId: null, journalCompleteId: null,
    cancelReason: null, createdBy: '01900000-0000-7000-8000-000000000001', version: 1,
    createdAt: '2026-12-20T00:00:00.000Z',
  },
];

function render(node: ReactNode) {
  const client = new QueryClient();
  client.setQueryData(['inventory-items', 'test'], [
    { id: finishedId, sku: 'FG-1', name: 'Finished good', isActive: true },
    { id: componentId, sku: 'RM-1', name: 'Raw material', isActive: true },
  ]);
  client.setQueryData(['inventory-warehouses', 'test'], [
    { id: warehouseId, code: 'MAIN', name: 'Main warehouse', isActive: true },
  ]);
  client.setQueryData(['manufacturing-boms', 'test'], boms);
  client.setQueryData(['manufacturing-orders', 'test'], orders);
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

describe('Manufacturing workspace', () => {
  it('shows versioned BOMs and order traceability to auditors without write controls', () => {
    const auditor = render(<ManufacturingTab tenantId="test" role="auditor" />);
    expect(auditor).toContain('Bills of materials');
    expect(auditor).toContain('Production orders');
    expect(auditor).toContain('v1');
    expect(auditor).toContain('v2');
    expect(auditor).toContain('Inactive');
    expect(auditor).toContain('Active');
    expect(auditor).toContain('RM-1 ×2.000000 @ MAIN');
    expect(auditor).toContain('BOM v2');
    expect(auditor).toContain('Material shortage');
    expect(auditor).toContain('in progress');
    expect(auditor).not.toContain('Create BOM');
    expect(auditor).not.toContain('Create order');
    expect(auditor).not.toContain('mantine-Button-label">Start<');
    expect(auditor).not.toContain('mantine-Button-label">Complete<');
    expect(auditor).not.toContain('mantine-Button-label">Cancel<');
  });

  it('offers planning and lifecycle actions to accountants', () => {
    const accountant = render(<ManufacturingTab tenantId="test" role="accountant" />);
    expect(accountant).toContain('Create BOM');
    expect(accountant).toContain('Create order');
    expect(accountant).toContain('mantine-Button-label">Start<');
    expect(accountant).toContain('mantine-Button-label">Complete<');
    expect(accountant).toContain('mantine-Button-label">Cancel<');
    expect(accountant).toContain('BOM v1');
  });
});
