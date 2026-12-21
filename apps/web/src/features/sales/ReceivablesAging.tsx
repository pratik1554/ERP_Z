import { Alert, Button, Card, Divider, Group, Table, Text, TextInput, Title } from '@mantine/core';

import { errorMessage } from '../../api/client';
import { formatDecimal } from '../../utils/decimal';
import { type useSalesWorkspace } from './useSalesWorkspace';

export function ReceivablesAging({
  agingAsOf,
  setAgingAsOf,
  agingQuery,
  aging,
}: ReturnType<typeof useSalesWorkspace>['receivables']) {
  return (
    <Card withBorder shadow="xs">
      <Group justify="space-between">
        <div>
          <Title order={3}>Accounts receivable aging</Title>
          <Text size="sm" c="dimmed">
            Outstanding posted invoices by days past due as of the selected date.
          </Text>
        </div>
        <Group>
          <TextInput
            aria-label="Aging as of date"
            type="date"
            value={agingAsOf}
            onChange={(event) => setAgingAsOf(event.currentTarget.value)}
          />
          <Button
            variant="light"
            size="xs"
            loading={agingQuery.isFetching}
            onClick={() => void agingQuery.refetch()}
          >
            Refresh
          </Button>
        </Group>
      </Group>
      <Divider my="sm" />
      {agingQuery.error ? <Alert color="red">{errorMessage(agingQuery.error)}</Alert> : null}
      {aging.length > 0 ? (
        <Table withTableBorder striped highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Customer</Table.Th>
              <Table.Th className="numeric-cell">Current</Table.Th>
              <Table.Th className="numeric-cell">1–30</Table.Th>
              <Table.Th className="numeric-cell">31–60</Table.Th>
              <Table.Th className="numeric-cell">61–90</Table.Th>
              <Table.Th className="numeric-cell">Over 90</Table.Th>
              <Table.Th className="numeric-cell">Total</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {aging.map((row) => (
              <Table.Tr key={row.customerId}>
                <Table.Td>
                  {row.customerCode} — {row.customerName}
                </Table.Td>
                <Table.Td className="numeric-cell">{formatDecimal(row.currentAmount)}</Table.Td>
                <Table.Td className="numeric-cell">{formatDecimal(row.days1to30Amount)}</Table.Td>
                <Table.Td className="numeric-cell">{formatDecimal(row.days31to60Amount)}</Table.Td>
                <Table.Td className="numeric-cell">{formatDecimal(row.days61to90Amount)}</Table.Td>
                <Table.Td className="numeric-cell">{formatDecimal(row.over90Amount)}</Table.Td>
                <Table.Td className="numeric-cell">{formatDecimal(row.totalOutstanding)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      ) : agingQuery.isLoading ? (
        <Text>Loading aging…</Text>
      ) : (
        <Text c="dimmed">No outstanding receivables at {agingAsOf}.</Text>
      )}
    </Card>
  );
}
