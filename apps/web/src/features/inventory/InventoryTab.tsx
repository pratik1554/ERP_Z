import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createItemRequestSchema,
  createStockEntryRequestSchema,
  createWarehouseRequestSchema,
  type CreateItemRequest,
  type CreateStockEntryRequest,
  type CreateWarehouseRequest,
  type Item,
  type StockEntryType,
  type TenantRole,
  type Warehouse,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { today } from '../../utils/dates';

interface StockLineDraft {
  itemId: string;
  warehouseId: string;
  toWarehouseId: string;
  quantity: string;
  unitCost: string;
  description: string;
}

function emptyStockLine(): StockLineDraft {
  return {
    itemId: '',
    warehouseId: '',
    toWarehouseId: '',
    quantity: '1',
    unitCost: '0',
    description: '',
  };
}

function formatDecimal(value: string): string {
  if (!value.includes('.')) return value;
  const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-0' ? '0' : trimmed;
}

export function InventoryTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const queryClient = useQueryClient();
  const canWrite = role === 'tenant_admin' || role === 'accountant';

  const invalidateInventory = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['inventory-warehouses'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-balances'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
    ]);
  };

  const warehousesQuery = useQuery({
    queryKey: ['inventory-warehouses', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/warehouses');
      if (error) throw error;
      return data;
    },
  });

  const itemsQuery = useQuery({
    queryKey: ['inventory-items', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/items');
      if (error) throw error;
      return data;
    },
  });

  const balancesQuery = useQuery({
    queryKey: ['inventory-balances', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/balances');
      if (error) throw error;
      return data;
    },
  });

  const entriesQuery = useQuery({
    queryKey: ['inventory-entries', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/entries', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const warehouseKey = usePostingKey();
  const itemKey = usePostingKey();
  const entryKey = usePostingKey();

  const createWarehouseMutation = useMutation({
    mutationFn: async (input: CreateWarehouseRequest) => {
      const { data, error } = await api.POST('/inventory/warehouses', {
        params: { header: { 'Idempotency-Key': warehouseKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      warehouseKey.rotate();
      await invalidateInventory();
      notifications.show({
        color: 'green',
        title: 'Warehouse created',
        message: `${created.code} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Warehouse creation failed', message: errorMessage(error) });
    },
  });

  const createItemMutation = useMutation({
    mutationFn: async (input: CreateItemRequest) => {
      const { data, error } = await api.POST('/inventory/items', {
        params: { header: { 'Idempotency-Key': itemKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      itemKey.rotate();
      await invalidateInventory();
      notifications.show({
        color: 'green',
        title: 'Item created',
        message: `${created.sku} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Item creation failed', message: errorMessage(error) });
    },
  });

  const postEntryMutation = useMutation({
    mutationFn: async (input: CreateStockEntryRequest) => {
      const { data, error } = await api.POST('/inventory/entries', {
        params: { header: { 'Idempotency-Key': entryKey.current() } },
        body: {
          ...input,
          lines: input.lines.map(({ unitCost, ...line }) => unitCost === undefined ? line : { ...line, unitCost }),
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      entryKey.rotate();
      await invalidateInventory();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Stock entry replayed' : 'Stock entry posted',
        message: `Entry ${data.entry.entryNumber} (${data.entry.entryType}) committed to the ledger`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Stock posting failed', message: errorMessage(error) });
    },
  });

  const warehouses = warehousesQuery.data ?? [];
  const items = itemsQuery.data ?? [];
  const balances = balancesQuery.data ?? [];
  const entries = entriesQuery.data ?? [];
  const itemById = new Map(items.map((item) => [item.id, item]));
  const warehouseById = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse]));

  return (
    <Stack>
      {canWrite ? (
        <Card withBorder shadow="xs">
          <Title order={3}>Post stock entry</Title>
          <Text size="sm" c="dimmed">
            Receipts add stock, issues remove stock, and transfers move stock between warehouses. Posted entries are immutable.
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
              <Text size="sm" c="dimmed">Moving weighted average by item and warehouse, in base currency.</Text>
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
                      <Text size="sm" fw={500}>{balance.sku}</Text>
                      <Text size="xs" c="dimmed">{balance.itemName}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm" fw={500}>{balance.warehouseCode}</Text>
                      <Text size="xs" c="dimmed">{balance.warehouseName}</Text>
                    </Table.Td>
                    <Table.Td>{balance.unit}</Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(balance.quantity)}</Table.Td>
                    <Table.Td className="numeric-cell">{balance.averageCost === null ? 'Pending' : formatDecimal(balance.averageCost)}</Table.Td>
                    <Table.Td className="numeric-cell">{balance.stockValue === null ? 'Opening required' : formatDecimal(balance.stockValue)}</Table.Td>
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
              <Text size="sm" c="dimmed">Most recent 25 entries. Corrections are new entries, never edits.</Text>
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
                    <Table.Td><EntryTypeBadge type={entry.entryType} /></Table.Td>
                    <Table.Td>
                      <Text size="sm">{entry.description}</Text>
                      {entry.journalEntryId ? (
                        <Text size="xs" c="dimmed" title={entry.journalEntryId}>Journal …{entry.journalEntryId.slice(-12)}</Text>
                      ) : null}
                      {entry.reference ? <Text size="xs" c="dimmed">Ref: {entry.reference}</Text> : null}
                    </Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {entry.lines.map((line) => {
                          const item = itemById.get(line.itemId);
                          const warehouse = warehouseById.get(line.warehouseId);
                          return (
                            <Text size="xs" key={line.id}>
                              {item ? item.sku : line.itemId.slice(0, 8)} @ {warehouse ? warehouse.code : line.warehouseId.slice(0, 8)}:{' '}
                              {formatDecimal(line.quantity)} (unit cost {formatDecimal(line.unitCost)}{line.lineValue != null ? ', value ' + formatDecimal(line.lineValue) : ''})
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
            <Text c="dimmed">{warehousesQuery.isLoading ? 'Loading warehouses…' : 'No warehouses defined.'}</Text>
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
  return <Badge color={color} variant="light">{type}</Badge>;
}

function StockEntryForm({
  items,
  warehouses,
  pending,
  onSubmit,
}: {
  items: Item[];
  warehouses: Warehouse[];
  pending: boolean;
  onSubmit: (input: CreateStockEntryRequest) => Promise<void>;
}) {
  const [businessDate, setBusinessDate] = useState(today);
  const [entryType, setEntryType] = useState<StockEntryType>('receipt');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<StockLineDraft[]>([emptyStockLine()]);
  const [formError, setFormError] = useState<string>();

  const itemOptions = items.map((item) => ({
    value: item.id,
    label: `${item.sku} — ${item.name} (${item.unit})`,
  }));
  const warehouseOptions = warehouses.map((warehouse) => ({
    value: warehouse.id,
    label: `${warehouse.code} — ${warehouse.name}`,
  }));

  const updateLine = (index: number, patch: Partial<StockLineDraft>) => {
    setLines((current) => current.map((line, lineIndex) => (
      lineIndex === index ? { ...line, ...patch } : line
    )));
  };

  const newLine = (): StockLineDraft => {
    const previous = lines[lines.length - 1];
    return {
      ...emptyStockLine(),
      itemId: previous?.itemId ?? '',
      warehouseId: previous?.warehouseId ?? '',
    };
  };

  const submit = async () => {
    setFormError(undefined);
    for (const [index, line] of lines.entries()) {
      if (!line.itemId || !line.warehouseId) {
        setFormError(`Line ${index + 1}: choose an item and a source warehouse`);
        return;
      }
      if (entryType === 'transfer' && !line.toWarehouseId) {
        setFormError(`Line ${index + 1}: choose a destination warehouse for the transfer`);
        return;
      }
    }
    const payload = {
      businessDate,
      entryType,
      description: description.trim(),
      reference: reference.trim() ? reference.trim() : null,
      lines: lines.map((line) => ({
        itemId: line.itemId,
        warehouseId: line.warehouseId,
        toWarehouseId: entryType === 'transfer' ? line.toWarehouseId : null,
        quantity: line.quantity.trim(),
        ...(entryType === 'receipt' ? { unitCost: line.unitCost.trim() } : {}),
        description: line.description.trim() ? line.description.trim() : null,
      })),
    };
    const parsed = createStockEntryRequestSchema.safeParse(payload);
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Stock entry is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setDescription('');
      setReference('');
      setLines([emptyStockLine()]);
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="sm">
      <div className="form-grid">
        <TextInput
          label="Business date"
          type="date"
          value={businessDate}
          onChange={(event) => setBusinessDate(event.currentTarget.value)}
        />
        <Select
          label="Entry type"
          value={entryType}
          onChange={(value) => {
            if (value === 'receipt' || value === 'issue' || value === 'transfer') {
              setEntryType(value);
            }
          }}
          data={[
            { value: 'receipt', label: 'Receipt' },
            { value: 'issue', label: 'Issue' },
            { value: 'transfer', label: 'Transfer' },
          ]}
          allowDeselect={false}
        />
        <TextInput
          label="Description"
          value={description}
          onChange={(event) => setDescription(event.currentTarget.value)}
          placeholder="Opening stock, production issue, rebalance…"
        />
        <TextInput
          label="Reference"
          value={reference}
          onChange={(event) => setReference(event.currentTarget.value)}
          placeholder="Optional document reference"
        />
      </div>

      <Stack gap="xs">
        {lines.map((line, index) => (
          <Card key={index} withBorder padding="xs" radius="sm">
            <Group justify="space-between" mb={4}>
              <Text size="xs" fw={600}>Line {index + 1}</Text>
              {lines.length > 1 ? (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color="red"
                  onClick={() => setLines((current) => current.filter((_, lineIndex) => lineIndex !== index))}
                >
                  Remove
                </Button>
              ) : null}
            </Group>
            <div className="form-grid">
              <Select
                label="Item"
                placeholder="Select item"
                data={itemOptions}
                value={line.itemId || null}
                onChange={(value) => updateLine(index, { itemId: value ?? '' })}
                searchable
              />
              <Select
                label={entryType === 'transfer' ? 'From warehouse' : 'Warehouse'}
                placeholder="Select warehouse"
                data={warehouseOptions}
                value={line.warehouseId || null}
                onChange={(value) => updateLine(index, { warehouseId: value ?? '' })}
                searchable
              />
              {entryType === 'transfer' ? (
                <Select
                  label="To warehouse"
                  placeholder="Select destination"
                  data={warehouseOptions}
                  value={line.toWarehouseId || null}
                  onChange={(value) => updateLine(index, { toWarehouseId: value ?? '' })}
                  searchable
                />
              ) : null}
              <TextInput
                label="Quantity"
                inputMode="decimal"
                value={line.quantity}
                onChange={(event) => updateLine(index, { quantity: event.currentTarget.value })}
              />
              <TextInput
                label="Unit cost"
                disabled={entryType !== 'receipt'}
                placeholder="Weighted average"
                inputMode="decimal"
                value={entryType === 'receipt' ? line.unitCost : ''}
                onChange={(event) => updateLine(index, { unitCost: event.currentTarget.value })}
              />
              <TextInput
                label="Line description"
                value={line.description}
                onChange={(event) => updateLine(index, { description: event.currentTarget.value })}
                placeholder="Optional"
              />
            </div>
          </Card>
        ))}
        {lines.length < 100 ? (
          <Group>
            <Button size="compact-xs" variant="light" onClick={() => setLines((current) => [...current, newLine()])}>
              Add line
            </Button>
          </Group>
        ) : null}
      </Stack>

      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button loading={pending} onClick={() => void submit()}>Post stock entry</Button>
        <Text size="sm" c="dimmed">Posted entries are immutable and audited with an outbox event.</Text>
      </div>
    </Stack>
  );
}

function CreateWarehouseForm({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (input: CreateWarehouseRequest) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [formError, setFormError] = useState<string>();

  const submit = async () => {
    setFormError(undefined);
    const parsed = createWarehouseRequestSchema.safeParse({ code, name });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Warehouse is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setCode('');
      setName('');
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="xs">
      <div className="form-grid">
        <TextInput
          label="Code"
          value={code}
          onChange={(event) => setCode(event.currentTarget.value)}
          placeholder="NORTH"
        />
        <TextInput
          label="Name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          placeholder="North Depot"
        />
      </div>
      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button size="xs" loading={pending} onClick={() => void submit()}>Add warehouse</Button>
      </div>
    </Stack>
  );
}

function CreateItemForm({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (input: CreateItemRequest) => Promise<void>;
}) {
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('each');
  const [formError, setFormError] = useState<string>();

  const submit = async () => {
    setFormError(undefined);
    const parsed = createItemRequestSchema.safeParse({ sku, name, unit });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Item is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setSku('');
      setName('');
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="xs">
      <div className="form-grid">
        <TextInput
          label="SKU"
          value={sku}
          onChange={(event) => setSku(event.currentTarget.value)}
          placeholder="SKU-2001"
        />
        <TextInput
          label="Unit"
          value={unit}
          onChange={(event) => setUnit(event.currentTarget.value)}
          placeholder="each"
        />
        <TextInput
          className="span-2"
          label="Name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          placeholder="Item description"
        />
      </div>
      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button size="xs" loading={pending} onClick={() => void submit()}>Add item</Button>
      </div>
    </Stack>
  );
}
