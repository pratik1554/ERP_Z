import { Table, Text } from '@mantine/core';
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import { type TrialBalance } from '@erp/contracts';
import { formatMoney } from '../../utils/money';

const features = tableFeatures({});
const columnHelper = createColumnHelper<typeof features, TrialBalance['rows'][number]>();
const columns = columnHelper.columns([
  columnHelper.accessor('code', { header: 'Code' }),
  columnHelper.accessor('name', { header: 'Account' }),
  columnHelper.accessor('debit', {
    header: 'Debit',
    cell: (cell) => <span className="numeric-cell">{formatMoney(cell.getValue())}</span>,
  }),
  columnHelper.accessor('credit', {
    header: 'Credit',
    cell: (cell) => <span className="numeric-cell">{formatMoney(cell.getValue())}</span>,
  }),
  columnHelper.accessor('balance', {
    header: 'Balance',
    cell: (cell) => <span className="numeric-cell">{formatMoney(cell.getValue())}</span>,
  }),
]);

export function TrialBalanceTable({ trialBalance }: { trialBalance: TrialBalance }) {
  const table = useTable({ features, columns, data: trialBalance.rows });

  return (
    <>
      <Table striped highlightOnHover withTableBorder>
        <Table.Thead>
          {table.getHeaderGroups().map((group) => (
            <Table.Tr key={group.id}>
              {group.headers.map((header) => (
                <Table.Th
                  key={header.id}
                  className={
                    ['debit', 'credit', 'balance'].includes(header.column.id) ? 'numeric-cell' : undefined
                  }
                >
                  {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                </Table.Th>
              ))}
            </Table.Tr>
          ))}
        </Table.Thead>
        <Table.Tbody>
          {table.getRowModel().rows.map((row) => (
            <Table.Tr key={row.id}>
              {row.getAllCells().map((cell) => (
                <Table.Td key={cell.id}>
                  <table.FlexRender cell={cell} />
                </Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
        <Table.Tfoot>
          <Table.Tr>
            <Table.Th colSpan={2}>Totals</Table.Th>
            <Table.Th className="numeric-cell">{trialBalance.totals.debit}</Table.Th>
            <Table.Th className="numeric-cell">{trialBalance.totals.credit}</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Tfoot>
      </Table>
      <Text size="xs" c="dimmed" mt="xs">
        Currency {trialBalance.currency} · as of {trialBalance.asOf}
      </Text>
    </>
  );
}
