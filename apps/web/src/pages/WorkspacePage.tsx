import { TreasuryTab } from '../features/treasury/TreasuryTab';
import { Brand } from '../components/Brand';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Burger, Button, Drawer, Title } from '@mantine/core';
import {
  IconBriefcase,
  IconCalendarCheck,
  IconTools,
  IconLayoutDashboard,
  IconBuildingBank,
  IconBuilding,
  IconReceiptTax,
  IconReceiptRefund,
  IconBook2,
  IconCalendarStats,
  IconChartHistogram,
  IconLogout,
  IconPackages,
  IconReceipt2,
  IconShieldLock,
  IconShoppingCart,
  IconUsers,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@erp/contracts';
import { api, setAccessToken } from '../api/client';
import { LedgerTab } from '../features/ledger/LedgerTab';
import { ReportsTab } from '../features/reports/ReportsTab';
import { YearEndTab } from '../features/periods/YearEndTab';
import { PeriodsTab } from '../features/periods/PeriodsTab';
import { InventoryTab } from '../features/inventory/InventoryTab';
import { ProcurementTab } from '../features/procurement/ProcurementTab';
import { TaxesTab } from '../features/taxes/TaxesTab';
import { ReturnsTab } from '../features/returns/ReturnsTab';
import { SalesTab } from '../features/sales/SalesTab';
import { AuditTab } from '../features/audit/AuditTab';
import { UsersTab } from '../features/identity/UsersTab';
import { SettingsTab } from '../features/settings/SettingsTab';
import { Login, ChangePassword } from '../features/identity/Login';
import { DashboardTab } from '../features/dashboard/DashboardTab';
import { HrTab } from '../features/hrms/HrTab';
import { ManufacturingTab } from '../features/manufacturing/ManufacturingTab';

const tabFromUrl = () => new URLSearchParams(location.search).get('tab') ?? 'dashboard';

export function WorkspacePage() {
  const [active, setActive] = useState(tabFromUrl);
  // Mount a tab the first time it is opened, then keep it alive so form drafts
  // survive navigation without firing every module's queries at sign-in.
  const [mounted, setMounted] = useState<string[]>(() => [tabFromUrl()]);
  const [expiring, setExpiring] = useState(false);
  const [menu, setMenu] = useState(false);
  const [session, setSession] = useState<Session>();
  const cache = useQueryClient();
  const select = useCallback((id: string) => {
    setActive(id);
    setMenu(false);
    const url = new URL(location.href);
    if (id === 'dashboard') url.searchParams.delete('tab');
    else url.searchParams.set('tab', id);
    history.pushState(null, '', url);
    window.scrollTo(0, 0);
  }, []);
  useEffect(() => {
    const sync = () => setActive(tabFromUrl());
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  useEffect(() => {
    setMounted((current) => (current.includes(active) ? current : [...current, active]));
  }, [active]);
  const enter = useCallback((next: Session) => {
    setAccessToken(next.accessToken);
    setSession(next);
  }, []);
  const clear = useCallback(() => {
    setAccessToken(undefined);
    setActive('dashboard');
    setMenu(false);
    setExpiring(false);
    history.replaceState(null, '', location.pathname);
    setSession(undefined);
    cache.clear();
  }, [cache]);
  useEffect(() => {
    window.addEventListener('erp:session-ended', clear);
    if (!session) return () => window.removeEventListener('erp:session-ended', clear);
    setExpiring(false);
    const warn = setTimeout(() => setExpiring(true), Math.max(0, session.expiresIn * 1000 - 60_000));
    const timeout = setTimeout(clear, session.expiresIn * 1000);
    return () => {
      window.removeEventListener('erp:session-ended', clear);
      clearTimeout(warn);
      clearTimeout(timeout);
    };
  }, [clear, session]);

  if (!session) return <Login onSuccess={enter} />;
  const { tenantId, role } = session;
  const canAudit = role === 'tenant_admin' || role === 'auditor';
  const modules = [
    { id: 'dashboard', name: 'Dashboard', group: 'Finance', icon: IconLayoutDashboard },
    { id: 'ledger', name: 'Ledger', group: 'Finance', icon: IconBook2 },
    { id: 'treasury', name: 'Banking & Treasury', group: 'Finance', icon: IconBuildingBank },
    { id: 'reports', name: 'Reports', group: 'Finance', icon: IconChartHistogram },
    { id: 'periods', name: 'Periods', group: 'Finance', icon: IconCalendarStats },
    { id: 'year-end', name: 'Year-end closing', group: 'Finance', icon: IconCalendarCheck },
    { id: 'taxes', name: 'Taxes', group: 'Finance', icon: IconReceiptTax },
    { id: 'inventory', name: 'Inventory', group: 'Operations', icon: IconPackages },
    { id: 'manufacturing', name: 'Manufacturing', group: 'Operations', icon: IconTools },
    { id: 'procurement', name: 'Procurement', group: 'Operations', icon: IconShoppingCart },
    { id: 'sales', name: 'Sales', group: 'Operations', icon: IconReceipt2 },
    { id: 'returns', name: 'Returns & notes', group: 'Operations', icon: IconReceiptRefund },
    { id: 'hr-payroll', name: 'HR & Payroll', group: 'Operations', icon: IconBriefcase },
    { id: 'audit', name: 'Audit', group: 'Administration', icon: IconShieldLock, hidden: !canAudit },
    { id: 'settings', name: 'Settings & master data', group: 'Administration', icon: IconBuilding },
    {
      id: 'users',
      name: 'Users & permissions',
      group: 'Administration',
      icon: IconUsers,
      hidden: role !== 'tenant_admin',
    },
  ].filter((item) => !item.hidden);
  const current = modules.find((item) => item.id === active) ?? modules[0]!;
  const navigation = (
    <div className="rail">
      <Brand />
      <nav aria-label="Workspace">
        {Array.from(new Set(modules.map((item) => item.group))).map((group) => (
          <div key={group}>
            <div className="group-label">{group}</div>
            {modules
              .filter((item) => item.group === group)
              .map(({ icon: Icon, id, name }) => (
                <button key={id} aria-current={active === id ? 'page' : undefined} onClick={() => select(id)}>
                  <Icon size={19} stroke={1.7} aria-hidden="true" />
                  {name}
                </button>
              ))}
          </div>
        ))}
      </nav>
      <div className="rail-footer">
        <div className="identity">
          <span>{session.displayName.slice(0, 1).toUpperCase()}</span>
          <div>
            {session.displayName}
            <small>{role === 'tenant_admin' ? 'Administrator' : role}</small>
          </div>
        </div>
        {session.canChangePassword && <ChangePassword onSuccess={enter} />}
        <Button
          variant="subtle"
          leftSection={<IconLogout size={16} />}
          onClick={async () => {
            try {
              await api.POST('/auth/logout');
            } finally {
              clear();
            }
          }}
        >
          Sign out
        </Button>
      </div>
    </div>
  );
  return (
    <div className="shell">
      <aside className="sidebar">{navigation}</aside>
      <Drawer
        classNames={{ body: 'nav-body', content: 'nav-drawer' }}
        opened={menu}
        onClose={() => setMenu(false)}
        size={270}
        title="Navigation"
      >
        {navigation}
      </Drawer>
      <main className="workspace">
        <header className="topbar">
          <Burger
            className="menu-toggle"
            opened={menu}
            onClick={() => setMenu(true)}
            size="sm"
            aria-label="Open navigation"
          />
          <span>{current.group}</span>
          <span aria-hidden="true">/</span>
          <strong>{current.name}</strong>
          <div className="tenant">
            <IconBuilding size={17} />
            {session.tenantName}
          </div>
        </header>
        <div className="page-content">
          <Title order={1}>{active === 'ledger' ? 'General ledger' : current.name}</Title>
          {expiring && (
            <Alert color="orange" title="Session expiring" mb="md">
              Your session ends in about a minute. Sign in again to continue; unsaved changes will be lost.
            </Alert>
          )}
          {mounted.includes('dashboard') && (
            <section hidden={active !== 'dashboard'}>
              <DashboardTab key={tenantId} tenantId={tenantId} role={role} onSelect={select} />
            </section>
          )}
          {mounted.includes('treasury') && (
            <section hidden={active !== 'treasury'}>
              <TreasuryTab key={tenantId} tenantId={tenantId} role={role} active={active === 'treasury'} />
            </section>
          )}
          {mounted.includes('ledger') && (
            <section hidden={active !== 'ledger'}>
              <LedgerTab tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('reports') && (
            <section hidden={active !== 'reports'}>
              <ReportsTab key={tenantId} tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('periods') && (
            <section hidden={active !== 'periods'}>
              <PeriodsTab tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('year-end') && (
            <section hidden={active !== 'year-end'}>
              <YearEndTab key={tenantId} tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('inventory') && (
            <section hidden={active !== 'inventory'}>
              <InventoryTab tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('manufacturing') && (
            <section hidden={active !== 'manufacturing'}>
              <ManufacturingTab key={tenantId} tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('procurement') && (
            <section hidden={active !== 'procurement'}>
              <ProcurementTab tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('sales') && (
            <section hidden={active !== 'sales'}>
              <SalesTab tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('taxes') && (
            <section hidden={active !== 'taxes'}>
              <TaxesTab key={tenantId} tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('returns') && (
            <section hidden={active !== 'returns'}>
              <ReturnsTab key={tenantId} tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('hr-payroll') && (
            <section hidden={active !== 'hr-payroll'}>
              <HrTab key={tenantId} tenantId={tenantId} role={role} />
            </section>
          )}
          {mounted.includes('settings') && (
            <section hidden={active !== 'settings'}>
              <SettingsTab key={tenantId} tenantId={tenantId} role={role} />
            </section>
          )}
          {canAudit && mounted.includes('audit') && (
            <section hidden={active !== 'audit'}>
              <AuditTab tenantId={tenantId} role={role} />
            </section>
          )}
          {role === 'tenant_admin' && mounted.includes('users') && (
            <section hidden={active !== 'users'}>
              <UsersTab session={session} />
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
