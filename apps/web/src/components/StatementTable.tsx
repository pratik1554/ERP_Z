import { Table, Text } from '@mantine/core';
import type { StatementRow } from '@erp/contracts';
import { formatQty } from '../utils/money';

export function StatementTable({ rows, emptyLabel }: { rows: StatementRow[]; emptyLabel: string }) {
  if (rows.length === 0) {
    return (
      <Text c="dimmed" size="sm">
        {emptyLabel}
      </Text>
    );
  }

  return (
    <Table withTableBorder striped>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Code</Table.Th>
          <Table.Th>Account</Table.Th>
          <Table.Th className="numeric-cell">Amount</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((row) => (
          <Table.Tr key={row.accountId}>
            <Table.Td>{row.code}</Table.Td>
            <Table.Td>{row.name}</Table.Td>
            <Table.Td className="numeric-cell">{formatQty(row.amount)}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
