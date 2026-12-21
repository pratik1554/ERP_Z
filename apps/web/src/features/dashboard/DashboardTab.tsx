import {
  Button,
  Card,
  Group,
  Skeleton,
  Table,
  Text,
  Title,
} from '@mantine/core';
import {
  IconBook2,
  IconBuildingBank,
  IconCalendarCheck,
  IconChartHistogram,
  IconPackages,
  IconReceipt2,
  IconReceiptTax,
  IconScale,
  IconShoppingCart,
  IconWallet,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import type { TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { formatMoney } from '../../utils/money';
import { monthStart, today } from '../../utils/dates';

const SCALE = 1_000_000n;
function sumMoney(values: string[]): string {
  let total = 0n;
  for (const value of values) {
    const negative = value.startsWith('-');
    const [whole = '0', fraction = ''] = value.replace(/^-/, '').split('.');
    const amount = BigInt(whole + fraction.padEnd(6, '0'));
    total += negative ? -amount : amount;
  }
  const sign = total < 0n ? '-' : '';
  const absolute = total < 0n ? -total : total;
  return `${sign}${absolute / SCALE}.${(absolute % SCALE).toString().padStart(6, '0')}`;
}

interface Kpi {
  icon: React.ReactNode;
  label: string;
  sub: string;
  value: string | undefined;
  currency?: string | undefined;
  error?: unknown;
  target: string;
}

export function DashboardTab({
  tenantId,
  onSelect,
}: {
  tenantId: string;
  role: TenantRole;
  onSelect: (id: string) => void;
}) {
  const asOf = today();
  const trial = useQuery({
    queryKey: ['trial-balance', tenantId, asOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/trial-balance', { params: { query: { asOf } } });
      if (error) throw error;
      return data;
    },
  });
  const ar = useQuery({
    queryKey: ['sales-ar-aging', tenantId, asOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/ar-aging', { params: { query: { asOf } } });
      if (error) throw error;
      return data;
    },
  });
  const ap = useQuery({
    queryKey: ['procurement-ap-aging', tenantId, asOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/ap-aging', { params: { query: { asOf } } });
      if (error) throw error;
      return data;
    },
  });
  const tax = useQuery({
    queryKey: ['tax-report', tenantId, monthStart(), asOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/taxes/report', {
        params: { query: { from: monthStart(), to: asOf, limit: 1, offset: 0 } },
      });
      if (error) throw error;
      return data;
    },
  });
  const stock = useQuery({
    queryKey: ['inventory-balances', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/balances');
      if (error) throw error;
      return data;
    },
  });

  const currency = trial.data?.currency ?? tax.data?.currency ?? 'INR';
  const arRows = ar.data ?? [];
  const apRows = ap.data ?? [];
  const cash = sumMoney(
    (trial.data?.rows ?? []).filter((r) => r.code === '1000' || r.code === '1010').map((r) => r.balance),
  );

  const kpis: Kpi[] = [
    {
      icon: <IconScale size={20} />,
      label: 'Trial balance',
      sub: `As of ${asOf}`,
      value: trial.data ? (trial.data.balanced ? 'Balanced' : 'Out of balance') : undefined,
      error: trial.error,
      target: 'ledger',
    },
    {
      icon: <IconWallet size={20} />,
      label: 'Cash & bank',
      sub: 'Accounts 1000 · 1010',
      value: trial.data ? formatMoney(cash) : undefined,
      currency,
      error: trial.error,
      target: 'treasury',
    },
    {
      icon: <IconReceipt2 size={20} />,
      label: 'Receivables',
      sub: ar.data ? `Over 90 days ${formatMoney(sumMoney(arRows.map((r) => r.over90Amount)))}` : 'Outstanding from customers',
      value: ar.data ? formatMoney(sumMoney(arRows.map((r) => r.totalOutstanding))) : undefined,
      currency,
      error: ar.error,
      target: 'sales',
    },
    {
      icon: <IconShoppingCart size={20} />,
      label: 'Payables',
      sub: ap.data ? `Over 90 days ${formatMoney(sumMoney(apRows.map((r) => r.over90Amount)))}` : 'Outstanding to suppliers',
      value: ap.data ? formatMoney(sumMoney(apRows.map((r) => r.totalOutstanding))) : undefined,
      currency,
      error: ap.error,
      target: 'procurement',
    },
    {
      icon: <IconReceiptTax size={20} />,
      label: 'Net tax · this month',
      sub: tax.data ? `Input ${formatMoney(tax.data.inputTax)} · Output ${formatMoney(tax.data.outputTax)}` : 'Output less input',
      value: tax.data ? formatMoney(tax.data.netTax) : undefined,
      currency,
      error: tax.error,
      target: 'taxes',
    },
    {
      icon: <IconPackages size={20} />,
      label: 'Stock value',
      sub: stock.data ? `${stock.data.length} item balances` : 'Inventory at weighted average',
      value: stock.data ? formatMoney(sumMoney(stock.data.map((b) => b.stockValue ?? '0'))) : undefined,
      currency,
      error: stock.error,
      target: 'inventory',
    },
  ];

  const topBalances = [...(trial.data?.rows ?? [])]
    .filter((row) => row.balance !== '0.000000')
    .sort((a, b) => Math.abs(Number(b.balance)) - Math.abs(Number(a.balance)))
    .slice(0, 10);

  const shortcuts: { id: string; label: string; icon: React.ReactNode }[] = [
    { id: 'ledger', label: 'Ledger', icon: <IconBook2 size={16} /> },
    { id: 'treasury', label: 'Banking & Treasury', icon: <IconBuildingBank size={16} /> },
    { id: 'sales', label: 'Sales', icon: <IconReceipt2 size={16} /> },
    { id: 'procurement', label: 'Procurement', icon: <IconShoppingCart size={16} /> },
    { id: 'inventory', label: 'Inventory', icon: <IconPackages size={16} /> },
    { id: 'taxes', label: 'Taxes', icon: <IconReceiptTax size={16} /> },
    { id: 'reports', label: 'Reports', icon: <IconChartHistogram size={16} /> },
    { id: 'year-end', label: 'Year-end closing', icon: <IconCalendarCheck size={16} /> },
  ];

  return (
    <div>
      <div className="ledger-summary dash-kpis">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            role="button"
            tabIndex={0}
            title={`Open ${kpi.label}`}
            style={{ cursor: 'pointer' }}
            onClick={() => onSelect(kpi.target)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(kpi.target);
              }
            }}
          >
            {kpi.icon}
            <span>
              {kpi.label}
              <small>{kpi.sub}</small>
            </span>
            {kpi.error ? (
              <strong style={{ color: '#b42318', fontSize: 14 }}>{errorMessage(kpi.error)}</strong>
            ) : kpi.value === undefined ? (
              <Skeleton height={30} width={110} mt={10} radius="sm" />
            ) : (
              <strong>{kpi.value}{kpi.currency && <small>{kpi.currency}</small>}</strong>
            )}
          </div>
        ))}
      </div>

      <Card withBorder shadow="xs" mb="md">
        <Title order={3} mb="sm">Quick actions</Title>
        <Group gap="sm">
          {shortcuts.map((s) => (
            <Button key={s.id} variant="light" leftSection={s.icon} onClick={() => onSelect(s.id)}>
              {s.label}
            </Button>
          ))}
        </Group>
      </Card>

      <Card withBorder shadow="xs">
        <Group justify="space-between" mb="sm">
          <Title order={3}>Largest account balances</Title>
          <Text size="sm" c="dimmed">As of {asOf} · {currency}</Text>
        </Group>
        {trial.error ? (
          <Text c="red" size="sm">{errorMessage(trial.error)}</Text>
        ) : trial.isLoading ? (
          <Skeleton height={180} radius="md" />
        ) : topBalances.length === 0 ? (
          <Text c="dimmed" size="sm">No account balances yet. Post a journal in the Ledger to see balances here.</Text>
        ) : (
          <Table.ScrollContainer minWidth={620}>
            <Table striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Code</Table.Th>
                  <Table.Th>Account</Table.Th>
                  <Table.Th className="numeric-cell">Debit</Table.Th>
                  <Table.Th className="numeric-cell">Credit</Table.Th>
                  <Table.Th className="numeric-cell">Balance</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {topBalances.map((row) => (
                  <Table.Tr key={row.accountId}>
                    <Table.Td>{row.code}</Table.Td>
                    <Table.Td>{row.name}</Table.Td>
                    <Table.Td className="numeric-cell">{formatMoney(row.debit)}</Table.Td>
                    <Table.Td className="numeric-cell">{formatMoney(row.credit)}</Table.Td>
                    <Table.Td className="numeric-cell">{formatMoney(row.balance)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Card>
    </div>
  );
}