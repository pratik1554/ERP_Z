import { useState } from 'react';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProductionOrder, TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { today } from '../../utils/dates';
import { formatMoney } from '../../utils/money';

const statusColor: Record<string, string> = {
  planned: 'blue', in_progress: 'yellow', completed: 'teal', cancelled: 'gray',
};

function decimalMicros(value: string): bigint | null {
  const trimmed = value.trim();
  if (!/^\d+(\.\d{0,6})?$/.test(trimmed)) return null;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  return BigInt(whole) * 1_000_000n + BigInt((fraction + '000000').slice(0, 6));
}

interface LineDraft { componentItemId: string | null; quantity: string; warehouseId: string | null }

export function ManufacturingTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const canWrite = role === 'tenant_admin' || role === 'accountant';
  return (
    <Stack>
      <BomsCard tenantId={tenantId} canWrite={canWrite} />
      <OrdersCard tenantId={tenantId} canWrite={canWrite} />
    </Stack>
  );
}

function useItemsWarehouses(tenantId: string) {
  const items = useQuery({
    queryKey: ['inventory-items', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/items');
      if (error) throw error;
      return data;
    },
  });
  const warehouses = useQuery({
    queryKey: ['inventory-warehouses', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/warehouses');
      if (error) throw error;
      return data;
    },
  });
  return { items: items.data ?? [], warehouses: warehouses.data ?? [] };
}

function BomsCard({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const cache = useQueryClient();
  const createKey = usePostingKey();
  const [creating, setCreating] = useState(false);
  const [finishedItemId, setFinishedItemId] = useState<string | null>(null);
  const [outputQuantity, setOutputQuantity] = useState('1');
  const [lines, setLines] = useState<LineDraft[]>([{ componentItemId: null, quantity: '1', warehouseId: null }]);
  const { items, warehouses } = useItemsWarehouses(tenantId);
  const activeItems = items.filter((i) => i.isActive);
  const activeWarehouses = warehouses.filter((w) => w.isActive);
  const boms = useQuery({
    queryKey: ['manufacturing-boms', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/manufacturing/boms');
      if (error) throw error;
      return data;
    },
  });
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/manufacturing/boms', {
        params: { header: { 'Idempotency-Key': createKey.current() } },
        body: {
          finishedItemId: finishedItemId ?? '',
          outputQuantity,
          lines: lines.map((l) => ({ componentItemId: l.componentItemId ?? '', quantity: l.quantity, warehouseId: l.warehouseId })),
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      createKey.rotate();
      setCreating(false);
      setLines([{ componentItemId: null, quantity: '1', warehouseId: null }]);
      await cache.invalidateQueries({ queryKey: ['manufacturing-boms'] });
      notifications.show({ color: 'green', message: 'BOM created' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not create BOM', message: errorMessage(e) }),
  });
  const list = boms.data ?? [];
  const seenLines = new Set<string>();
  const noDuplicateLines = lines.every((l) => {
    if (!l.componentItemId) return false;
    const key = `${l.componentItemId}:${l.warehouseId ?? ''}`;
    if (seenLines.has(key)) return false;
    seenLines.add(key);
    return true;
  });
  const valid = Boolean(finishedItemId)
    && lines.every((l) => l.componentItemId && l.componentItemId !== finishedItemId && Number(l.quantity) > 0)
    && noDuplicateLines;
  const warehouseCode = (id: string | null) => (id ? warehouses.find((w) => w.id === id)?.code ?? 'warehouse' : null);
  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={3}>Bills of materials</Title>
          <Text size="sm" c="dimmed">Each version defines the components needed for one output quantity.</Text>
        </div>
        {canWrite && <Button onClick={() => { createKey.rotate(); setCreating(true); }}>Create BOM</Button>}
      </Group>
      {boms.error && <Alert color="red">{errorMessage(boms.error)}</Alert>}
      {boms.isLoading ? <Text>Loading BOMs…</Text> : list.length === 0 ? (
        <Text c="dimmed" size="sm">No BOMs yet. Create one from stocked items to plan production.</Text>
      ) : (
        <Table.ScrollContainer minWidth={720}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>{['Finished item', 'Output qty', 'Version', 'Components', 'Status'].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.map((b) => (
                <Table.Tr key={b.id}>
                  <Table.Td>{b.finishedSku} · {b.finishedName}</Table.Td>
                  <Table.Td className="numeric-cell">{b.outputQuantity}</Table.Td>
                  <Table.Td>v{b.versionNo}</Table.Td>
                  <Table.Td>{b.lines.map((l) => `${l.componentSku} ×${l.quantity}${l.warehouseId ? ` @ ${warehouseCode(l.warehouseId)}` : ''}`).join(', ')}</Table.Td>
                  <Table.Td><Badge color={b.isActive ? 'teal' : 'gray'}>{b.isActive ? 'Active' : 'Inactive'}</Badge></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal opened={creating} onClose={() => !create.isPending && setCreating(false)} title="Create bill of materials" centered size="lg">
        <Stack>
          <Group grow>
            <Select required label="Finished item" placeholder="Select item" value={finishedItemId}
              onChange={(v) => {
                setFinishedItemId(v);
                setLines((current) => current.map((l) => (l.componentItemId === v ? { ...l, componentItemId: null } : l)));
              }}
              data={activeItems.map((i) => ({ value: i.id, label: `${i.sku} · ${i.name}` }))} />
            <TextInput required label="Output quantity" inputMode="decimal" value={outputQuantity}
              onChange={(e) => setOutputQuantity(e.currentTarget.value)} />
          </Group>
          {lines.map((line, index) => (
            <Group key={index} grow align="end">
              <Select label={`Component ${index + 1}`} placeholder="Select component" value={line.componentItemId}
                onChange={(v) => setLines(lines.map((l, i) => (i === index ? { ...l, componentItemId: v } : l)))}
                data={activeItems.filter((i) => i.id !== finishedItemId).map((i) => ({ value: i.id, label: `${i.sku} · ${i.name}` }))} />
              <TextInput label="Quantity" inputMode="decimal" value={line.quantity}
                onChange={(e) => setLines(lines.map((l, i) => (i === index ? { ...l, quantity: e.currentTarget.value } : l)))} />
              <Select label="Warehouse (optional)" placeholder="Order warehouse" value={line.warehouseId} clearable
                onChange={(v) => setLines(lines.map((l, i) => (i === index ? { ...l, warehouseId: v } : l)))}
                data={activeWarehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
              <ActionIcon variant="light" color="red" disabled={lines.length === 1}
                onClick={() => setLines(lines.filter((_, i) => i !== index))} aria-label="Remove line">
                <IconTrash size={16} />
              </ActionIcon>
            </Group>
          ))}
          <Button variant="light" leftSection={<IconPlus size={16} />}
            onClick={() => setLines([...lines, { componentItemId: null, quantity: '1', warehouseId: null }])}>
            Add component
          </Button>
          {create.error && <Alert color="red">{errorMessage(create.error)}</Alert>}
          <Button loading={create.isPending} disabled={!valid} onClick={() => create.mutate()}>Create BOM</Button>
        </Stack>
      </Modal>
    </Card>
  );
}

function OrdersCard({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const cache = useQueryClient();
  const createKey = usePostingKey();
  const actionKey = usePostingKey();
  const [creating, setCreating] = useState(false);
  const [bomId, setBomId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [plannedDate, setPlannedDate] = useState(today());
  const [starting, setStarting] = useState<ProductionOrder>();
  const [startDate, setStartDate] = useState(today());
  const [completing, setCompleting] = useState<ProductionOrder>();
  const [completeDate, setCompleteDate] = useState(today());
  const [goodQty, setGoodQty] = useState('');
  const [scrapQty, setScrapQty] = useState('0');
  const [cancelling, setCancelling] = useState<ProductionOrder>();
  const [cancelReason, setCancelReason] = useState('');
  const { warehouses } = useItemsWarehouses(tenantId);
  const boms = useQuery({
    queryKey: ['manufacturing-boms', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/manufacturing/boms');
      if (error) throw error;
      return data;
    },
  });
  const orders = useQuery({
    queryKey: ['manufacturing-orders', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/manufacturing/production-orders', { params: { query: { limit: 50 } } });
      if (error) throw error;
      return data;
    },
  });
  const invalidate = () => Promise.all([
    cache.invalidateQueries({ queryKey: ['manufacturing-orders'] }),
    cache.invalidateQueries({ queryKey: ['inventory-balances'] }),
    cache.invalidateQueries({ queryKey: ['inventory-entries'] }),
    cache.invalidateQueries({ queryKey: ['trial-balance'] }),
    cache.invalidateQueries({ queryKey: ['journals'] }),
  ]);
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/manufacturing/production-orders', {
        params: { header: { 'Idempotency-Key': createKey.current() } },
        body: { bomId: bomId ?? '', quantity, warehouseId: warehouseId ?? '', plannedDate },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      createKey.rotate();
      setCreating(false);
      await invalidate();
      notifications.show({ color: 'green', message: 'Production order created' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not create order', message: errorMessage(e) }),
  });
  const start = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/manufacturing/production-orders/{id}/start', {
        params: { path: { id: starting!.id }, header: { 'Idempotency-Key': actionKey.current() } },
        body: { businessDate: startDate },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      actionKey.rotate();
      setStarting(undefined);
      await invalidate();
      notifications.show({ color: 'green', message: 'Production started; components issued to WIP' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not start production', message: errorMessage(e) }),
  });
  const complete = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/manufacturing/production-orders/{id}/complete', {
        params: { path: { id: completing!.id }, header: { 'Idempotency-Key': actionKey.current() } },
        body: { businessDate: completeDate, goodQuantity: goodQty, scrapQuantity: scrapQty || '0' },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      actionKey.rotate();
      setCompleting(undefined);
      await invalidate();
      notifications.show({ color: 'green', message: 'Production completed; finished goods received' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not complete production', message: errorMessage(e) }),
  });
  const cancel = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/manufacturing/production-orders/{id}/cancel', {
        params: { path: { id: cancelling!.id }, header: { 'Idempotency-Key': actionKey.current() } },
        body: { reason: cancelReason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      actionKey.rotate();
      setCancelling(undefined);
      setCancelReason('');
      await invalidate();
      notifications.show({ color: 'orange', message: 'Production order cancelled' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not cancel order', message: errorMessage(e) }),
  });
  const list = orders.data ?? [];
  const bomsList = boms.data ?? [];
  const activeBoms = bomsList.filter((b) => b.isActive);
  const activeWarehouses = warehouses.filter((w) => w.isActive);
  const goodMicros = decimalMicros(goodQty);
  const scrapMicros = decimalMicros(scrapQty || '0');
  const orderedMicros = completing ? decimalMicros(completing.quantity) : null;
  const completionValid = goodMicros !== null && scrapMicros !== null && orderedMicros !== null
    && goodMicros > 0n && scrapMicros >= 0n && goodMicros + scrapMicros === orderedMicros;
  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={3}>Production orders</Title>
          <Text size="sm" c="dimmed">Starting issues components to work-in-progress; completing receipts finished goods at consumed WIP value.</Text>
        </div>
        {canWrite && <Button onClick={() => { createKey.rotate(); setCreating(true); }}>Create order</Button>}
      </Group>
      {boms.error && <Alert color="red">{errorMessage(boms.error)}</Alert>}
      {orders.error && <Alert color="red">{errorMessage(orders.error)}</Alert>}
      {orders.isLoading ? <Text>Loading production orders…</Text> : list.length === 0 ? (
        <Text c="dimmed" size="sm">No production orders yet. Create a BOM first, then plan an order.</Text>
      ) : (
        <Table.ScrollContainer minWidth={820}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>{['Order', 'Finished item', 'Qty', 'WIP value', 'Status', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.map((o) => (
                <Table.Tr key={o.id}>
                  <Table.Td>{o.fiscalYear}-{o.orderNumber}
                    <Text size="xs" c="dimmed">planned {o.plannedDate}{o.completedOn ? ` · done ${o.completedOn}` : ''}</Text>
                  </Table.Td>
                  <Table.Td>{o.finishedSku} · {o.finishedName}
                    <Text size="xs" c="dimmed">BOM v{bomsList.find((b) => b.id === o.bomId)?.versionNo ?? '?'}</Text>
                  </Table.Td>
                  <Table.Td className="numeric-cell">{o.goodQuantity ?? o.quantity}{o.scrapQuantity && Number(o.scrapQuantity) > 0 ? ` (+${o.scrapQuantity} scrap)` : ''}</Table.Td>
                  <Table.Td className="numeric-cell">{formatMoney(o.wipValue)}</Table.Td>
                  <Table.Td>
                    <Badge color={statusColor[o.status] ?? 'gray'}>{o.status.replace('_', ' ')}</Badge>
                    {o.status === 'cancelled' && o.cancelReason && <Text size="xs" c="dimmed">{o.cancelReason}</Text>}
                  </Table.Td>
                  <Table.Td>
                    {canWrite && (
                      <Group gap="xs">
                        {o.status === 'planned' && (
                          <>
                            <Button size="compact-xs" variant="light" color="teal"
                              onClick={() => { actionKey.rotate(); setStartDate(today()); setStarting(o); }}>Start</Button>
                            <Button size="compact-xs" variant="subtle" color="red"
                              onClick={() => { actionKey.rotate(); setCancelling(o); }}>Cancel</Button>
                          </>
                        )}
                        {o.status === 'in_progress' && (
                          <Button size="compact-xs" variant="light" color="teal"
                            onClick={() => { actionKey.rotate(); setCompleteDate(today()); setGoodQty(o.quantity); setScrapQty('0'); setCompleting(o); }}>Complete</Button>
                        )}
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal opened={creating} onClose={() => !create.isPending && setCreating(false)} title="Create production order" centered>
        <Stack>
          <Select required label="Bill of materials" placeholder="Select BOM" value={bomId} onChange={setBomId}
            data={activeBoms.map((b) => ({ value: b.id, label: `${b.finishedSku} · ${b.finishedName} v${b.versionNo} (out ${b.outputQuantity})` }))} />
          <Group grow>
            <TextInput required label="Quantity" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.currentTarget.value)} />
            <TextInput required label="Planned date" type="date" value={plannedDate} onChange={(e) => setPlannedDate(e.currentTarget.value)} />
          </Group>
          <Select required label="Finished goods warehouse" placeholder="Select warehouse" value={warehouseId} onChange={setWarehouseId}
            data={activeWarehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
          {create.error && <Alert color="red">{errorMessage(create.error)}</Alert>}
          <Button loading={create.isPending} disabled={!bomId || !warehouseId || !(Number(quantity) > 0)} onClick={() => create.mutate()}>
            Create order
          </Button>
        </Stack>
      </Modal>
      <Modal opened={starting !== undefined} onClose={() => !start.isPending && setStarting(undefined)} title="Start production" centered>
        <Stack>
          <Text size="sm" c="dimmed">Components are issued to work-in-progress at weighted-average cost.</Text>
          <TextInput required label="Business date" type="date" value={startDate} onChange={(e) => setStartDate(e.currentTarget.value)} />
          {start.error && <Alert color="red">{errorMessage(start.error)}</Alert>}
          <Button loading={start.isPending} disabled={!startDate} onClick={() => start.mutate()}>Start production</Button>
        </Stack>
      </Modal>
      <Modal opened={completing !== undefined} onClose={() => !complete.isPending && setCompleting(undefined)} title="Complete production" centered>
        <Stack>
          <Text size="sm" c="dimmed">Scrap share of WIP is written off to purchase price variance (5200).</Text>
          <TextInput required label="Business date" type="date" value={completeDate} onChange={(e) => setCompleteDate(e.currentTarget.value)} />
          <Group grow>
            <TextInput required label="Good quantity" inputMode="decimal" value={goodQty} onChange={(e) => setGoodQty(e.currentTarget.value)} />
            <TextInput label="Scrap quantity" inputMode="decimal" value={scrapQty} onChange={(e) => setScrapQty(e.currentTarget.value)} />
          </Group>
          <Text size="xs" c={completionValid ? 'dimmed' : 'red'}>
            Good + scrap must equal the ordered quantity ({completing?.quantity ?? '0'}).
          </Text>
          {complete.error && <Alert color="red">{errorMessage(complete.error)}</Alert>}
          <Button loading={complete.isPending} disabled={!completionValid || !completeDate} onClick={() => complete.mutate()}>Complete order</Button>
        </Stack>
      </Modal>
      <Modal opened={cancelling !== undefined} onClose={() => !cancel.isPending && setCancelling(undefined)} title="Cancel production order" centered>
        <Stack>
          <TextInput required label="Reason" value={cancelReason} onChange={(e) => setCancelReason(e.currentTarget.value)} />
          {cancel.error && <Alert color="red">{errorMessage(cancel.error)}</Alert>}
          <Button color="red" loading={cancel.isPending} disabled={cancelReason.trim().length < 3} onClick={() => cancel.mutate()}>
            Cancel order
          </Button>
        </Stack>
      </Modal>
    </Card>
  );
}