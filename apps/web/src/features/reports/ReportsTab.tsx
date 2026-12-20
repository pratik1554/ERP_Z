import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type { TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { yearEnd, yearStart } from '../../utils/dates';
import { StatementTable } from '../../components/StatementTable';

export function ReportsTab({ tenantId }: { tenantId: string; role: TenantRole }) {
  const [fromDraft, setFromDraft] = useState(yearStart);
  const [toDraft, setToDraft] = useState(yearEnd);
  const [range, setRange] = useState({ from: yearStart(), to: yearEnd() });
  const [asOfDraft, setAsOfDraft] = useState(yearEnd);
  const [asOf, setAsOf] = useState(yearEnd);

  const profitAndLossQuery = useQuery({
    queryKey: ['profit-and-loss', tenantId, range.from, range.to],
    queryFn: async () => {
      const { data, error } = await api.GET('/reports/profit-and-loss', {
        params: { query: { from: range.from, to: range.to } },
      });
      if (error) throw error;
      return data;
    },
  });

  const balanceSheetQuery = useQuery({
    queryKey: ['balance-sheet', tenantId, asOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/reports/balance-sheet', {
        params: { query: { asOf } },
      });
      if (error) throw error;
      return data;
    },
  });

  const profitAndLoss = profitAndLossQuery.data;
  const balanceSheet = balanceSheetQuery.data;

  return (
    <Stack>
      <Card withBorder shadow="xs">
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={3}>Profit and loss</Title>
            <Text size="sm" c="dimmed">Revenue and expense movements for the selected range.</Text>
          </div>
          <Group gap="xs" align="flex-end">
            <TextInput label="From" type="date" value={fromDraft} onChange={(event) => setFromDraft(event.currentTarget.value)} w={150} />
            <TextInput label="To" type="date" value={toDraft} onChange={(event) => setToDraft(event.currentTarget.value)} w={150} />
            <Button variant="light" onClick={() => setRange({ from: fromDraft, to: toDraft })}>Run</Button>
            {profitAndLoss ? (
              <Badge color={profitAndLoss.totals.netIncome.startsWith('-') ? 'red' : 'green'}>
                Net {profitAndLoss.totals.netIncome}
              </Badge>
            ) : null}
          </Group>
        </Group>
        <Divider my="sm" />
        {profitAndLossQuery.error ? <Alert color="red">{errorMessage(profitAndLossQuery.error)}</Alert> : null}
        {profitAndLoss ? (
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
            <Stack gap="xs">
              <Title order={5}>Revenue</Title>
              <StatementTable rows={profitAndLoss.revenue} emptyLabel="No revenue movements in range." />
              <Group justify="space-between"><Text fw={600}>Total revenue</Text><Text className="numeric-cell" fw={600}>{profitAndLoss.totals.revenue}</Text></Group>
            </Stack>
            <Stack gap="xs">
              <Title order={5}>Expenses</Title>
              <StatementTable rows={profitAndLoss.expenses} emptyLabel="No expense movements in range." />
              <Group justify="space-between"><Text fw={600}>Total expenses</Text><Text className="numeric-cell" fw={600}>{profitAndLoss.totals.expenses}</Text></Group>
            </Stack>
          </SimpleGrid>
        ) : (
          <Text>Loading profit and loss…</Text>
        )}
        {profitAndLoss ? (
          <Table withTableBorder mt="md">
            <Table.Tbody>
              <Table.Tr>
                <Table.Td fw={600}>Net income</Table.Td>
                <Table.Td className="numeric-cell" fw={600}>{profitAndLoss.totals.netIncome}</Table.Td>
              </Table.Tr>
            </Table.Tbody>
          </Table>
        ) : null}
      </Card>

      <Card withBorder shadow="xs">
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={3}>Balance sheet</Title>
            <Text size="sm" c="dimmed">Cumulative position including current-period earnings.</Text>
          </div>
          <Group gap="xs" align="flex-end">
            <TextInput label="As of" type="date" value={asOfDraft} onChange={(event) => setAsOfDraft(event.currentTarget.value)} w={160} />
            <Button variant="light" onClick={() => setAsOf(asOfDraft)}>Run</Button>
            {balanceSheet ? (
              <Badge color={balanceSheet.balanced ? 'green' : 'red'}>
                {balanceSheet.balanced ? 'Assets = Liabilities + Equity' : 'Out of balance'}
              </Badge>
            ) : null}
          </Group>
        </Group>
        <Divider my="sm" />
        {balanceSheetQuery.error ? <Alert color="red">{errorMessage(balanceSheetQuery.error)}</Alert> : null}
        {balanceSheet ? (
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
            <Stack gap="xs">
              <Title order={5}>Assets</Title>
              <StatementTable rows={balanceSheet.assets} emptyLabel="No asset balances." />
              <Group justify="space-between"><Text fw={600}>Total assets</Text><Text className="numeric-cell" fw={600}>{balanceSheet.totals.assets}</Text></Group>
            </Stack>
            <Stack gap="xs">
              <Title order={5}>Liabilities</Title>
              <StatementTable rows={balanceSheet.liabilities} emptyLabel="No liability balances." />
              <Group justify="space-between"><Text fw={600}>Total liabilities</Text><Text className="numeric-cell" fw={600}>{balanceSheet.totals.liabilities}</Text></Group>
              <Title order={5} mt="sm">Equity</Title>
              <StatementTable rows={balanceSheet.equity} emptyLabel="No equity balances." />
              <StatementRowTotal label="Current earnings" amount={balanceSheet.currentEarnings} />
              <Group justify="space-between" mt="xs">
                <Text fw={600}>Total liabilities and equity</Text>
                <Text className="numeric-cell" fw={600}>{balanceSheet.totals.liabilitiesAndEquity}</Text>
              </Group>
            </Stack>
          </SimpleGrid>
        ) : (
          <Text>Loading balance sheet…</Text>
        )}
        {balanceSheet ? (
          <Text size="xs" c="dimmed" mt="xs">
            Currency {balanceSheet.currency} · as of {balanceSheet.asOf} · retained earnings are reported separately from current earnings.
          </Text>
        ) : null}
      </Card>
    </Stack>
  );
}

function StatementRowTotal({ label, amount }: { label: string; amount: string }) {
  return (
    <Group justify="space-between">
      <Text>{label}</Text>
      <Text className="numeric-cell">{amount}</Text>
    </Group>
  );
}
