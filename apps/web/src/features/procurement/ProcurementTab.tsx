import { Payables } from './Payables';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Modal,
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
  createGoodsReceiptRequestSchema,
  createPurchaseOrderRequestSchema,
  createSupplierRequestSchema,
  type CreateGoodsReceiptRequest,
  type CreatePurchaseOrderRequest,
  type CreateSupplierRequest,
  type GoodsReceipt,
  type Item,
  type PurchaseOrder,
  type PurchaseOrderStatus,
  type Supplier,
  type TenantRole,
  type Warehouse,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { today } from '../../utils/dates';

function formatDecimal(value: string): string {
  if (!value.includes('.')) return value;
  const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-0' ? '0' : trimmed;
}

function isPositiveDecimal(value: string): boolean {
  return /[1-9]/.test(value);
}

interface PurchaseLineDraft {
  itemId: string;
  description: string;
  quantity: string;
  unitPrice: string;
}

function emptyPurchaseLine(): PurchaseLineDraft {
  return { itemId: '', description: '', quantity: '1', unitPrice: '0' };
}

export function ProcurementTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const queryClient = useQueryClient();
  const canWrite = role === 'tenant_admin' || role === 'accountant';
  const [receiveTarget, setReceiveTarget] = useState<PurchaseOrder>();
  const [cancelTarget, setCancelTarget] = useState<PurchaseOrder>();

  const invalidateProcurement = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['procurement-suppliers'] }),
      queryClient.invalidateQueries({ queryKey: ['procurement-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['procurement-receipts'] }),
      queryClient.invalidateQueries({ queryKey: ['ap-unbilled'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-balances'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
      queryClient.invalidateQueries({ queryKey: ['adjustment-sources'] }),
    ]);
  };

  const suppliersQuery = useQuery({
    queryKey: ['procurement-suppliers', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/suppliers');
      if (error) throw error;
      return data;
    },
  });

  const ordersQuery = useQuery({
    queryKey: ['procurement-orders', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/purchase-orders', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const receiptsQuery = useQuery({
    queryKey: ['procurement-receipts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/goods-receipts', {
        params: { query: { limit: 25 } },
      });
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

  const warehousesQuery = useQuery({
    queryKey: ['inventory-warehouses', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/warehouses');
      if (error) throw error;
      return data;
    },
  });

  const supplierKey = usePostingKey();
  const orderKey = usePostingKey();
  const approveKey = usePostingKey();
  const cancelKey = usePostingKey();
  const receiveKey = usePostingKey();

  const createSupplierMutation = useMutation({
    mutationFn: async (input: CreateSupplierRequest) => {
      const { data, error } = await api.POST('/procurement/suppliers', {
        params: { header: { 'Idempotency-Key': supplierKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      supplierKey.rotate();
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: 'Supplier created',
        message: `${created.code} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Supplier creation failed', message: errorMessage(error) });
    },
  });

  const createOrderMutation = useMutation({
    mutationFn: async (input: CreatePurchaseOrderRequest) => {
      const { data, error } = await api.POST('/procurement/purchase-orders', {
        params: { header: { 'Idempotency-Key': orderKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      orderKey.rotate();
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Purchase order replayed' : 'Purchase order created',
        message: `Order ${data.order.fiscalYear}-${data.order.orderNumber} saved as draft`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Order creation failed', message: errorMessage(error) });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await api.POST('/procurement/purchase-orders/{id}/approve', {
        params: { path: { id: orderId }, header: { 'Idempotency-Key': approveKey.current() } },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      approveKey.rotate();
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: 'Purchase order approved',
        message: `Order ${order.fiscalYear}-${order.orderNumber} can now receive goods`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Approval failed', message: errorMessage(error) });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await api.POST('/procurement/purchase-orders/{id}/cancel', {
        params: { path: { id: input.orderId }, header: { 'Idempotency-Key': cancelKey.current() } },
        body: { reason: input.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      cancelKey.rotate();
      setCancelTarget(undefined);
      await invalidateProcurement();
      notifications.show({
        color: 'orange',
        title: 'Purchase order cancelled',
        message: `Order ${order.fiscalYear}-${order.orderNumber} was cancelled`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Cancellation failed', message: errorMessage(error) });
    },
  });

  const receiveMutation = useMutation({
    mutationFn: async (input: { orderId: string; receipt: CreateGoodsReceiptRequest }) => {
      const { data, error } = await api.POST('/procurement/purchase-orders/{id}/receipts', {
        params: {
          path: { id: input.orderId },
          header: { 'Idempotency-Key': receiveKey.current() },
        },
        body: input.receipt,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      receiveKey.rotate();
      setReceiveTarget(undefined);
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Goods receipt replayed' : 'Goods receipt posted',
        message: `Receipt ${data.receipt.fiscalYear}-${data.receipt.receiptNumber}; order is ${data.orderStatus.replace('_', ' ')}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Goods receipt failed', message: errorMessage(error) });
    },
  });

  const suppliers = suppliersQuery.data ?? [];
  const orders = ordersQuery.data ?? [];
  const receipts = receiptsQuery.data ?? [];
  const items = itemsQuery.data ?? [];
  const warehouses = warehousesQuery.data ?? [];
  const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));
  const orderById = new Map(orders.map((order) => [order.id, order]));

  return (
    <Stack>
      {canWrite ? (
        <Card withBorder shadow="xs">
          <Title order={3}>Create purchase order</Title>
          <Text size="sm" c="dimmed">
            Orders are saved as drafts and must be approved before goods can be received. All postings are audited and idempotent.
          </Text>
          <Divider my="sm" />
          {suppliers.length === 0 ? (
            <Alert color="yellow">Add a supplier below before creating a purchase order.</Alert>
          ) : (
            <CreatePurchaseOrderForm
              suppliers={suppliers.filter((supplier) => supplier.isActive)}
              items={items.filter((item) => item.isActive)}
              pending={createOrderMutation.isPending}
              onSubmit={async (input) => {
                await createOrderMutation.mutateAsync(input);
              }}
            />
          )}
        </Card>
      ) : (
        <Alert color="blue">
          Auditor access is read-only. Purchase-order and goods-receipt postings are denied by the server.
        </Alert>
      )}

      <Card withBorder shadow="xs">
        <Group justify="space-between">
          <div>
            <Title order={3}>Purchase orders</Title>
            <Text size="sm" c="dimmed">Most recent 25 orders across draft, approved, received and cancelled states.</Text>
          </div>
          <Button
            variant="light"
            size="xs"
            loading={ordersQuery.isFetching}
            onClick={() => void ordersQuery.refetch()}
          >
            Refresh
          </Button>
        </Group>
        <Divider my="sm" />
        {ordersQuery.error ? <Alert color="red">{errorMessage(ordersQuery.error)}</Alert> : null}
        {orders.length > 0 ? (
          <Table withTableBorder striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Order</Table.Th>
                <Table.Th>Date</Table.Th>
                <Table.Th>Supplier</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th className="numeric-cell">Total</Table.Th>
                <Table.Th>Lines</Table.Th>
                {canWrite ? <Table.Th>Actions</Table.Th> : null}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {orders.map((order) => {
                const supplier = supplierById.get(order.supplierId);
                return (
                  <Table.Tr key={order.id}>
                    <Table.Td>
                      <Text size="sm" fw={600}>{order.fiscalYear}-{order.orderNumber}</Text>
                      <Text size="xs" c="dimmed">Expected {order.expectedDate ?? '—'}</Text>
                    </Table.Td>
                    <Table.Td>{order.businessDate}</Table.Td>
                    <Table.Td>{supplier ? `${supplier.code} — ${supplier.name}` : order.supplierId.slice(0, 8)}</Table.Td>
                    <Table.Td><OrderStatusBadge status={order.status} /></Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(order.totalAmount)} {order.currency}</Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {order.lines.map((line) => (
                          <Text size="xs" key={line.id}>
                            {line.description}: {formatDecimal(line.receivedQuantity)} / {formatDecimal(line.quantity)} received
                          </Text>
                        ))}
                        <Text size="xs" c="dimmed">{order.description}</Text>
                      </Stack>
                    </Table.Td>
                    {canWrite ? (
                      <Table.Td>
                        <Group gap="xs">
                          {order.status === 'draft' ? (
                            <Button
                              size="compact-xs"
                              variant="light"
                              loading={approveMutation.isPending && approveMutation.variables === order.id}
                              onClick={() => approveMutation.mutate(order.id)}
                            >
                              Approve
                            </Button>
                          ) : null}
                          {order.status === 'approved' || order.status === 'partially_received' ? (
                            <Button
                              size="compact-xs"
                              variant="light"
                              color="green"
                              onClick={() => setReceiveTarget(order)}
                            >
                              Receive
                            </Button>
                          ) : null}
                          {order.status === 'draft' || order.status === 'approved' ? (
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              color="red"
                              onClick={() => setCancelTarget(order)}
                            >
                              Cancel
                            </Button>
                          ) : null}
                        </Group>
                      </Table.Td>
                    ) : null}
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        ) : ordersQuery.isLoading ? (
          <Text>Loading purchase orders…</Text>
        ) : (
          <Text c="dimmed">No purchase orders yet.</Text>
        )}
      </Card>

      <div className="workspace-grid">
        <Card withBorder shadow="xs">
          <Title order={3}>Suppliers</Title>
          <Divider my="sm" />
          {suppliersQuery.error ? <Alert color="red">{errorMessage(suppliersQuery.error)}</Alert> : null}
          {suppliers.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Code</Table.Th>
                  <Table.Th>Name</Table.Th>
                  <Table.Th>Terms</Table.Th>
                  <Table.Th>Status</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {suppliers.map((supplier) => (
                  <Table.Tr key={supplier.id}>
                    <Table.Td>{supplier.code}</Table.Td>
                    <Table.Td>
                      <Text size="sm">{supplier.name}</Text>
                      {supplier.email ? <Text size="xs" c="dimmed">{supplier.email}</Text> : null}
                    </Table.Td>
                    <Table.Td>{supplier.paymentTermsDays} days</Table.Td>
                    <Table.Td>
                      <Badge color={supplier.isActive ? 'green' : 'gray'} variant="light">
                        {supplier.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : (
            <Text c="dimmed">{suppliersQuery.isLoading ? 'Loading suppliers…' : 'No suppliers defined.'}</Text>
          )}
          {canWrite ? (
            <>
              <Divider my="sm" />
              <CreateSupplierForm
                pending={createSupplierMutation.isPending}
                onSubmit={async (input) => {
                  await createSupplierMutation.mutateAsync(input);
                }}
              />
            </>
          ) : null}
        </Card>

        <Card withBorder shadow="xs">
          <Group justify="space-between">
            <div>
              <Title order={3}>Goods receipts</Title>
              <Text size="sm" c="dimmed">Most recent 25 receipts. Warehouse lines post stock receipts automatically.</Text>
            </div>
            <Button
              variant="light"
              size="xs"
              loading={receiptsQuery.isFetching}
              onClick={() => void receiptsQuery.refetch()}
            >
              Refresh
            </Button>
          </Group>
          <Divider my="sm" />
          {receiptsQuery.error ? <Alert color="red">{errorMessage(receiptsQuery.error)}</Alert> : null}
          {receipts.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Receipt</Table.Th>
                  <Table.Th>Date</Table.Th>
                  <Table.Th>Order</Table.Th>
                  <Table.Th>Lines</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {receipts.map((receipt) => {
                  const order = orderById.get(receipt.orderId);
                  return (
                    <Table.Tr key={receipt.id}>
                      <Table.Td>{receipt.fiscalYear}-{receipt.receiptNumber}</Table.Td>
                      <Table.Td>{receipt.businessDate}</Table.Td>
                      <Table.Td>
                        {order ? `${order.fiscalYear}-${order.orderNumber}` : receipt.orderId.slice(0, 8)}
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          {receipt.lines.map((line) => (
                            <Text size="xs" key={line.id}>
                              {line.description}: {formatDecimal(line.quantity)} @ {formatDecimal(line.unitCost)}
                            </Text>
                          ))}
                          {receipt.notes ? <Text size="xs" c="dimmed">{receipt.notes}</Text> : null}
                        </Stack>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          ) : receiptsQuery.isLoading ? (
            <Text>Loading goods receipts…</Text>
          ) : (
            <Text c="dimmed">No goods receipts posted yet.</Text>
          )}
        </Card>
      </div>

      <Payables key={tenantId} tenantId={tenantId} suppliers={suppliers} canWrite={canWrite} />

      <ReceiveOrderModal
        key={receiveTarget?.id ?? 'receive-closed'}
        order={receiveTarget}
        warehouses={warehouses}
        pending={receiveMutation.isPending}
        onSubmit={async (receipt) => {
          if (!receiveTarget) return;
          await receiveMutation.mutateAsync({ orderId: receiveTarget.id, receipt });
        }}
        onClose={() => setReceiveTarget(undefined)}
      />

      <CancelOrderModal
        key={cancelTarget?.id ?? 'cancel-closed'}
        order={cancelTarget}
        pending={cancelMutation.isPending}
        onSubmit={async (reason) => {
          if (!cancelTarget) return;
          await cancelMutation.mutateAsync({ orderId: cancelTarget.id, reason });
        }}
        onClose={() => setCancelTarget(undefined)}
      />
    </Stack>
  );
}

function OrderStatusBadge({ status }: { status: PurchaseOrderStatus }) {
  const color = status === 'draft'
    ? 'gray'
    : status === 'approved'
      ? 'blue'
      : status === 'partially_received'
        ? 'yellow'
        : status === 'received'
          ? 'green'
          : 'red';
  return <Badge color={color} variant="light">{status.replace('_', ' ')}</Badge>;
}

function CreatePurchaseOrderForm({
  suppliers,
  items,
  pending,
  onSubmit,
}: {
  suppliers: Supplier[];
  items: Item[];
  pending: boolean;
  onSubmit: (input: CreatePurchaseOrderRequest) => Promise<void>;
}) {
  const [supplierId, setSupplierId] = useState('');
  const [businessDate, setBusinessDate] = useState(today);
  const [expectedDate, setExpectedDate] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<PurchaseLineDraft[]>([emptyPurchaseLine()]);
  const [formError, setFormError] = useState<string>();

  const supplierOptions = suppliers.map((supplier) => ({
    value: supplier.id,
    label: `${supplier.code} — ${supplier.name}`,
  }));
  const itemOptions = items.map((item) => ({
    value: item.id,
    label: `${item.sku} — ${item.name}`,
  }));

  const updateLine = (index: number, patch: Partial<PurchaseLineDraft>) => {
    setLines((current) => current.map((line, lineIndex) => (
      lineIndex === index ? { ...line, ...patch } : line
    )));
  };

  const submit = async () => {
    setFormError(undefined);
    if (!supplierId) {
      setFormError('Choose a supplier');
      return;
    }
    const parsed = createPurchaseOrderRequestSchema.safeParse({
      supplierId,
      businessDate,
      expectedDate: expectedDate.trim() ? expectedDate : null,
      currency: currency.trim().toUpperCase(),
      description: description.trim(),
      lines: lines.map((line) => ({
        itemId: line.itemId || null,
        description: line.description.trim(),
        quantity: line.quantity.trim(),
        unitPrice: line.unitPrice.trim(),
      })),
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Purchase order is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setDescription('');
      setExpectedDate('');
      setLines([emptyPurchaseLine()]);
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="sm">
      <div className="form-grid">
        <Select
          label="Supplier"
          placeholder="Select supplier"
          data={supplierOptions}
          value={supplierId || null}
          onChange={(value) => setSupplierId(value ?? '')}
          searchable
        />
        <TextInput
          label="Currency"
          value={currency}
          onChange={(event) => setCurrency(event.currentTarget.value)}
          maxLength={3}
        />
        <TextInput
          label="Order date"
          type="date"
          value={businessDate}
          onChange={(event) => setBusinessDate(event.currentTarget.value)}
        />
        <TextInput
          label="Expected date"
          type="date"
          value={expectedDate}
          onChange={(event) => setExpectedDate(event.currentTarget.value)}
        />
        <TextInput
          className="span-2"
          label="Description"
          value={description}
          onChange={(event) => setDescription(event.currentTarget.value)}
          placeholder="Raw material order"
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
                label="Item (optional)"
                description="Link an inventory item to enable automatic stock posting on receipt"
                placeholder="Select item"
                data={itemOptions}
                value={line.itemId || null}
                onChange={(value) => {
                  const selected = items.find((item) => item.id === value);
                  updateLine(index, {
                    itemId: value ?? '',
                    description: line.description || (selected ? `${selected.sku} — ${selected.name}` : ''),
                  });
                }}
                searchable
                clearable
              />
              <TextInput
                label="Description"
                value={line.description}
                onChange={(event) => updateLine(index, { description: event.currentTarget.value })}
                placeholder="Line description"
              />
              <TextInput
                label="Quantity"
                inputMode="decimal"
                value={line.quantity}
                onChange={(event) => updateLine(index, { quantity: event.currentTarget.value })}
              />
              <TextInput
                label="Unit price"
                inputMode="decimal"
                value={line.unitPrice}
                onChange={(event) => updateLine(index, { unitPrice: event.currentTarget.value })}
              />
            </div>
          </Card>
        ))}
        {lines.length < 100 ? (
          <Group>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => setLines((current) => [...current, emptyPurchaseLine()])}
            >
              Add line
            </Button>
          </Group>
        ) : null}
      </Stack>

      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button loading={pending} onClick={() => void submit()}>Create purchase order</Button>
        <Text size="sm" c="dimmed">Totals are rounded to 6 decimals and stored as decimal strings.</Text>
      </div>
    </Stack>
  );
}

function CreateSupplierForm({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (input: CreateSupplierRequest) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [paymentTermsDays, setPaymentTermsDays] = useState('30');
  const [formError, setFormError] = useState<string>();

  const submit = async () => {
    setFormError(undefined);
    if (!/^\d+$/.test(paymentTermsDays.trim())) {
      setFormError('Payment terms must be a whole number of days');
      return;
    }
    const parsed = createSupplierRequestSchema.safeParse({
      code,
      name,
      email: email.trim() ? email.trim() : null,
      paymentTermsDays: Number(paymentTermsDays.trim()),
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Supplier is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setCode('');
      setName('');
      setEmail('');
      setPaymentTermsDays('30');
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
          placeholder="SUP-900"
        />
        <TextInput
          label="Payment terms (days)"
          inputMode="numeric"
          value={paymentTermsDays}
          onChange={(event) => setPaymentTermsDays(event.currentTarget.value)}
        />
        <TextInput
          label="Name"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          placeholder="Supplier legal name"
        />
        <TextInput
          label="Email"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.currentTarget.value)}
          placeholder="Optional"
        />
      </div>
      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button size="xs" loading={pending} onClick={() => void submit()}>Add supplier</Button>
      </div>
    </Stack>
  );
}

function ReceiveOrderModal({
  order,
  warehouses,
  pending,
  onSubmit,
  onClose,
}: {
  order: PurchaseOrder | undefined;
  warehouses: Warehouse[];
  pending: boolean;
  onSubmit: (input: CreateGoodsReceiptRequest) => Promise<void>;
  onClose: () => void;
}) {
  const [businessDate, setBusinessDate] = useState(today);
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<Record<string, { quantity: string; warehouseId: string }>>({});
  const [formError, setFormError] = useState<string>();

  const warehouseOptions = warehouses
    .filter((warehouse) => warehouse.isActive)
    .map((warehouse) => ({
      value: warehouse.id,
      label: `${warehouse.code} — ${warehouse.name}`,
    }));

  const updateRow = (lineId: string, patch: Partial<{ quantity: string; warehouseId: string }>) => {
    setRows((current) => ({
      ...current,
      [lineId]: {
        quantity: current[lineId]?.quantity ?? '',
        warehouseId: current[lineId]?.warehouseId ?? '',
        ...patch,
      },
    }));
  };

  const submit = async () => {
    if (!order) return;
    setFormError(undefined);
    const lines = order.lines
      .map((line) => ({
        line,
        quantity: rows[line.id]?.quantity?.trim() ?? '',
        warehouseId: rows[line.id]?.warehouseId ?? '',
      }))
      .filter(({ quantity }) => quantity.length > 0)
      .map(({ line, quantity, warehouseId }) => ({
        orderLineId: line.id,
        quantity,
        warehouseId: warehouseId || null,
      }));
    if (lines.length === 0) {
      setFormError('Enter a quantity for at least one line');
      return;
    }
    const parsed = createGoodsReceiptRequestSchema.safeParse({
      businessDate,
      notes: notes.trim() ? notes.trim() : null,
      lines,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Goods receipt is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Modal
      opened={order !== undefined}
      onClose={onClose}
      title={order ? `Receive goods for order ${order.fiscalYear}-${order.orderNumber}` : 'Receive goods'}
      size="xl"
      centered
    >
      {order ? (
        <Stack>
          <div className="form-grid">
            <TextInput
              label="Receipt date"
              type="date"
              value={businessDate}
              onChange={(event) => setBusinessDate(event.currentTarget.value)}
            />
            <TextInput
              label="Notes"
              value={notes}
              onChange={(event) => setNotes(event.currentTarget.value)}
              placeholder="Optional delivery notes"
            />
          </div>
          <Text size="xs" c="dimmed">
            Keep quantities blank for lines that are not part of this delivery. Selecting a warehouse for an item-linked line
            posts a matching inventory receipt through the Inventory contract in the same transaction.
          </Text>
          <Table withTableBorder striped>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Line</Table.Th>
                <Table.Th className="numeric-cell">Ordered</Table.Th>
                <Table.Th className="numeric-cell">Received</Table.Th>
                <Table.Th className="numeric-cell">Remaining</Table.Th>
                <Table.Th>Receive quantity</Table.Th>
                <Table.Th>Warehouse</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {order.lines.map((line) => {
                const remaining = isPositiveDecimal(line.remainingQuantity);
                const row = rows[line.id];
                return (
                  <Table.Tr key={line.id}>
                    <Table.Td>
                      <Text size="sm">{line.description}</Text>
                      {!line.itemId ? <Text size="xs" c="orange">No linked item (no stock posting)</Text> : null}
                    </Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(line.quantity)}</Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(line.receivedQuantity)}</Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(line.remainingQuantity)}</Table.Td>
                    <Table.Td>
                      <TextInput
                        aria-label={`Receive quantity for ${line.description}`}
                        placeholder={formatDecimal(line.remainingQuantity)}
                        inputMode="decimal"
                        disabled={!remaining}
                        value={row?.quantity ?? ''}
                        onChange={(event) => updateRow(line.id, { quantity: event.currentTarget.value })}
                        w={130}
                      />
                    </Table.Td>
                    <Table.Td>
                      <Select
                        aria-label={`Warehouse for ${line.description}`}
                        placeholder="Optional"
                        data={warehouseOptions}
                        value={row?.warehouseId || null}
                        onChange={(value) => updateRow(line.id, { warehouseId: value ?? '' })}
                        disabled={!remaining || !line.itemId}
                        clearable
                        searchable
                        w={190}
                      />
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
          {formError ? <Alert color="red">{formError}</Alert> : null}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>Cancel</Button>
            <Button loading={pending} onClick={() => void submit()}>Post goods receipt</Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}

function CancelOrderModal({
  order,
  pending,
  onSubmit,
  onClose,
}: {
  order: PurchaseOrder | undefined;
  pending: boolean;
  onSubmit: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string>();

  const submit = async () => {
    setFormError(undefined);
    if (reason.trim().length < 3) {
      setFormError('Provide a cancellation reason of at least 3 characters');
      return;
    }
    try {
      await onSubmit(reason.trim());
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Modal
      opened={order !== undefined}
      onClose={onClose}
      title={order ? `Cancel purchase order ${order.fiscalYear}-${order.orderNumber}` : 'Cancel purchase order'}
      centered
    >
      {order ? (
        <Stack>
          <Text size="sm">
            Cancelling keeps the order in the ledger with an audit trail. Received orders cannot be cancelled.
          </Text>
          <TextInput
            label="Reason"
            description="Stored in the append-only audit chain."
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
            placeholder="No longer required"
          />
          {formError ? <Alert color="red">{formError}</Alert> : null}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>Keep order</Button>
            <Button color="red" loading={pending} onClick={() => void submit()}>Cancel order</Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}
