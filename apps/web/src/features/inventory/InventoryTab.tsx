import { Alert, Badge, Button, Card, Divider, Group, Stack, Table, Text, Title } from '@mantine/core';
import { type StockEntryType, type TenantRole } from '@erp/contracts';
import { errorMessage } from '../../api/client';
import { formatDecimal } from '../../utils/decimal';
import { StockEntryForm } from './StockEntryForm';
import { CreateWarehouseForm, CreateItemForm } from './CatalogForms';
import { useInventoryWorkspace } from './useInventoryWorkspace';

export function InventoryTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const {
    canWrite,
    warehousesQuery,
    itemsQuery,
    balancesQuery,
    entriesQuery,
    createWarehouseMutation,
    createItemMutation,
    postEntryMutation,
    warehouses,
    items,
    balances,
    entries,
    itemById,
    warehouseById,
  } = useInventoryWorkspace(tenantId, role);

  return (
    <Stack>
      {canWrite ? (
        <Card withBorder shadow="xs">
          <Title order={3}>Post stock entry</Title>
          <Text size="sm" c="dimmed">
            Receipts add stock, issues remove stock, and transfers move stock between warehouses. Posted
            entries are immutable.
          </Text>
          <Divider my="sm" />
          <StockEntryForm
            items={items}
            warehouses={warehouses}
            pending={postEntryMutation.isPending}
            onSubmit={async (input) => {
              await postEntryMutation.mutateAsync(input);
            }}
          />
        </Card>
      ) : (
        <Alert color="blue">
          Auditor access is read-only. Inventory masters and stock postings are denied by the server.
        </Alert>
      )}

      <div className="workspace-grid">
        <Card withBorder shadow="xs">
          <Group justify="space-between">
            <div>
              <Title order={3}>Stock balances</Title>
              <Text size="sm" c="dimmed">
                Moving weighted average by item and warehouse, in base currency.
              </Text>
            </div>
            <Button
              variant="light"
              size="xs"
              loading={balancesQuery.isFetching}
              onClick={() => void balancesQuery.refetch()}
            >
              Refresh
            </Button>
          </Group>
          <Divider my="sm" />
          {balancesQuery.error ? <Alert color="red">{errorMessage(balancesQuery.error)}</Alert> : null}
          {balances.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Item</Table.Th>
                  <Table.Th>Warehouse</Table.Th>
                  <Table.Th>Unit</Table.Th>
                  <Table.Th className="numeric-cell">Quantity</Table.Th>
                  <Table.Th className="numeric-cell">Average cost</Table.Th>
                  <Table.Th className="numeric-cell">Stock value</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {balances.map((balance) => (
                  <Table.Tr key={`${balance.itemId}-${balance.warehouseId}`}>
                    <Table.Td>
                      <Text size="sm" fw={500}>
                        {balance.sku}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {balance.itemName}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" fw={500}>
                        {balance.warehouseCode}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {balance.warehouseName}
                      </Text>
                    </Table.Td>
                    <Table.Td>{balance.unit}</Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(balance.quantity)}</Table.Td>
                    <Table.Td className="numeric-cell">
                      {balance.averageCost === null ? 'Pending' : formatDecimal(balance.averageCost)}
                    </Table.Td>
                    <Table.Td className="numeric-cell">
                      {balance.stockValue === null ? 'Opening required' : formatDecimal(balance.stockValue)}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : balancesQuery.isLoading ? (
            <Text>Loading balances…</Text>
          ) : (
            <Text c="dimmed">No stock on hand yet. Post a receipt to get started.</Text>
          )}
        </Card>

        <Card withBorder shadow="xs">
          <Group justify="space-between">
            <div>
              <Title order={3}>Stock ledger</Title>
              <Text size="sm" c="dimmed">
                Most recent 25 entries. Corrections are new entries, never edits.
              </Text>
            </div>
            <Button
              variant="light"
              size="xs"
              loading={entriesQuery.isFetching}
              onClick={() => void entriesQuery.refetch()}
            >
              Refresh
            </Button>
          </Group>
          <Divider my="sm" />
          {entriesQuery.error ? <Alert color="red">{errorMessage(entriesQuery.error)}</Alert> : null}
          {entries.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Entry</Table.Th>
                  <Table.Th>Date</Table.Th>
                  <Table.Th>Type</Table.Th>
                  <Table.Th>Description</Table.Th>
                  <Table.Th>Lines</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {entries.map((entry) => (
                  <Table.Tr key={entry.id}>
                    <Table.Td>#{entry.entryNumber}</Table.Td>
                    <Table.Td>{entry.businessDate}</Table.Td>
                    <Table.Td>
                      <EntryTypeBadge type={entry.entryType} />
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{entry.description}</Text>
                      {entry.journalEntryId ? (
                        <Text size="xs" c="dimmed" title={entry.journalEntryId}>
                          Journal …{entry.journalEntryId.slice(-12)}
                        </Text>
                      ) : null}
                      {entry.reference ? (
                        <Text size="xs" c="dimmed">
                          Ref: {entry.reference}
                        </Text>
                      ) : null}
                    </Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {entry.lines.map((line) => {
                          const item = itemById.get(line.itemId);
                          const warehouse = warehouseById.get(line.warehouseId);
                          return (
                            <Text size="xs" key={line.id}>
                              {item ? item.sku : line.itemId.slice(0, 8)} @{' '}
                              {warehouse ? warehouse.code : line.warehouseId.slice(0, 8)}:{' '}
                              {formatDecimal(line.quantity)} (unit cost {formatDecimal(line.unitCost)}
                              {line.lineValue != null ? ', value ' + formatDecimal(line.lineValue) : ''})
                            </Text>
                          );
                        })}
                      </Stack>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : entriesQuery.isLoading ? (
            <Text>Loading stock ledger…</Text>
          ) : (
            <Text c="dimmed">No stock entries posted yet.</Text>
          )}
        </Card>
      </div>

      <div className="workspace-grid">
        <Card withBorder shadow="xs">
          <Title order={3}>Warehouses</Title>
          <Divider my="sm" />
          {warehousesQuery.error ? <Alert color="red">{errorMessage(warehousesQuery.error)}</Alert> : null}
          {warehouses.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Code</Table.Th>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>Status</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {warehouses.map((warehouse) => (
                  <Table.Tr key={warehouse.id}>
                    <Table.Td>{warehouse.code}</Table.Td>
                    <Table.Td>{warehouse.name}</Table.Td>
                    <Table.Td>
                      <Badge color={warehouse.isActive ? 'green' : 'gray'} variant="light">
                        {warehouse.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : (
            <Text c="dimmed">
              {warehousesQuery.isLoading ? 'Loading warehouses…' : 'No warehouses defined.'}
            </Text>
          )}
          {canWrite ? (
            <>
              <Divider my="sm" />
              <CreateWarehouseForm
                pending={createWarehouseMutation.isPending}
                onSubmit={async (input) => {
                  await createWarehouseMutation.mutateAsync(input);
                }}
              />
            </>
          ) : null}
        </Card>

        <Card withBorder shadow="xs">
          <Title order={3}>Items</Title>
          <Divider my="sm" />
          {itemsQuery.error ? <Alert color="red">{errorMessage(itemsQuery.error)}</Alert> : null}
          {items.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>SKU</Table.Th>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>Unit</Table.Th>
                  <Table.Th>Status</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {items.map((item) => (
                  <Table.Tr key={item.id}>
                    <Table.Td>{item.sku}</Table.Td>
                    <Table.Td>{item.name}</Table.Td>
                    <Table.Td>{item.unit}</Table.Td>
                    <Table.Td>
                      <Badge color={item.isActive ? 'green' : 'gray'} variant="light">
                        {item.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : (
            <Text c="dimmed">{itemsQuery.isLoading ? 'Loading items…' : 'No items defined.'}</Text>
          )}
          {canWrite ? (
            <>
              <Divider my="sm" />
              <CreateItemForm
                pending={createItemMutation.isPending}
                onSubmit={async (input) => {
                  await createItemMutation.mutateAsync(input);
                }}
              />
            </>
          ) : null}
        </Card>
      </div>
    </Stack>
  );
}

function EntryTypeBadge({ type }: { type: StockEntryType }) {
  const color = type === 'receipt' ? 'green' : type === 'issue' ? 'orange' : 'blue';
  return (
    <Badge color={color} variant="light">
      {type}
    </Badge>
  );
}
