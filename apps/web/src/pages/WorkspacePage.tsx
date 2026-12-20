import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Group, Tabs, Text, Title } from '@mantine/core';
import { IconBook2, IconCalendarStats, IconChartHistogram, IconLogout, IconPackages, IconReceipt2, IconShieldLock, IconShoppingCart, IconUsers } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@erp/contracts';
import { api, setAccessToken } from '../api/client';
import { LedgerTab } from '../features/ledger/LedgerTab';
import { ReportsTab } from '../features/reports/ReportsTab';
import { PeriodsTab } from '../features/periods/PeriodsTab';
import { InventoryTab } from '../features/inventory/InventoryTab';
import { ProcurementTab } from '../features/procurement/ProcurementTab';
import { TaxesTab } from '../features/taxes/TaxesTab';
import { ReturnsTab } from '../features/returns/ReturnsTab';
import { SalesTab } from '../features/sales/SalesTab';
import { AuditTab } from '../features/audit/AuditTab';
import { UsersTab } from '../features/identity/UsersTab';
import { Login, ChangePassword } from '../features/identity/Login';

export function WorkspacePage() {
  const [session, setSession] = useState<Session>();
  const cache = useQueryClient();
  const enter = useCallback((next: Session) => {
    setAccessToken(next.accessToken);
    setSession(next);
  }, []);
  const clear = useCallback(() => {
    setAccessToken(undefined);
    setSession(undefined);
    cache.clear();
  }, [cache]);
  useEffect(() => {
    window.addEventListener('erp:session-ended', clear);
    if (!session) return () => window.removeEventListener('erp:session-ended', clear);
    const timeout = setTimeout(clear, session.expiresIn * 1000);
    return () => {
      window.removeEventListener('erp:session-ended', clear);
      clearTimeout(timeout);
    };
  }, [clear, session]);

  if (!session) return <Login onSuccess={enter} />;
  const { tenantId, role } = session;
  const canAudit = role === 'tenant_admin' || role === 'auditor';
  return (
    <main className="workspace">
      <header className="workspace-header">
        <div>
          <Title order={1}>Financial control plane</Title>
          <Text c="dimmed">{session.tenantName} · {session.displayName}</Text>
        </div>
        <Group gap="xs">
          <Badge variant="light">{role.replace('_', ' ')}</Badge>
          {session.canChangePassword && <ChangePassword onSuccess={enter} />}
          <Button variant="subtle" leftSection={<IconLogout size={16} />}
            onClick={async () => { try { await api.POST('/auth/logout'); } finally { clear(); } }}>Sign out</Button>
        </Group>
      </header>
      <Tabs defaultValue="ledger" variant="outline">
        <Tabs.List>
          <Tabs.Tab value="ledger" leftSection={<IconBook2 size={16} />}>Ledger</Tabs.Tab>
          <Tabs.Tab value="reports" leftSection={<IconChartHistogram size={16} />}>Reports</Tabs.Tab>
          <Tabs.Tab value="periods" leftSection={<IconCalendarStats size={16} />}>Periods</Tabs.Tab>
          <Tabs.Tab value="inventory" leftSection={<IconPackages size={16} />}>Inventory</Tabs.Tab>
          <Tabs.Tab value="procurement" leftSection={<IconShoppingCart size={16} />}>Procurement</Tabs.Tab>
          <Tabs.Tab value="sales" leftSection={<IconReceipt2 size={16} />}>Sales</Tabs.Tab>
          <Tabs.Tab value="taxes">Taxes</Tabs.Tab>
          <Tabs.Tab value="returns">Returns &amp; notes</Tabs.Tab>
          {canAudit && <Tabs.Tab value="audit" leftSection={<IconShieldLock size={16} />}>Audit</Tabs.Tab>}
          {role === 'tenant_admin' && <Tabs.Tab value="users" leftSection={<IconUsers size={16} />}>Users & permissions</Tabs.Tab>}
        </Tabs.List>
        <Tabs.Panel value="ledger" pt="md"><LedgerTab tenantId={tenantId} role={role} /></Tabs.Panel>
        <Tabs.Panel value="reports" pt="md"><ReportsTab tenantId={tenantId} role={role} /></Tabs.Panel>
        <Tabs.Panel value="periods" pt="md"><PeriodsTab tenantId={tenantId} role={role} /></Tabs.Panel>
        <Tabs.Panel value="inventory" pt="md"><InventoryTab tenantId={tenantId} role={role} /></Tabs.Panel>
        <Tabs.Panel value="procurement" pt="md"><ProcurementTab tenantId={tenantId} role={role} /></Tabs.Panel>
        <Tabs.Panel value="sales" pt="md"><SalesTab tenantId={tenantId} role={role} /></Tabs.Panel>
        <Tabs.Panel value="taxes" pt="md"><TaxesTab key={tenantId} tenantId={tenantId} role={role} /></Tabs.Panel>
        <Tabs.Panel value="returns" pt="md"><ReturnsTab key={tenantId} tenantId={tenantId} role={role} /></Tabs.Panel>
        {canAudit && <Tabs.Panel value="audit" pt="md"><AuditTab tenantId={tenantId} role={role} /></Tabs.Panel>}
        {role === 'tenant_admin' && <Tabs.Panel value="users" pt="md"><UsersTab session={session} /></Tabs.Panel>}
      </Tabs>
    </main>
  );
}
