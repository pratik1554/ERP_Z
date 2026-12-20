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
  cancelInvoiceRequestSchema,
  createCustomerReceiptRequestSchema,
  createCustomerRequestSchema,
  createInvoiceRequestSchema,
  createSalesOrderRequestSchema,
  createShipmentRequestSchema,
  type Account,
  type CreateCustomerReceiptRequest,
  type CreateCustomerRequest,
  type CreateInvoiceRequest,
  type CreateSalesOrderRequest,
  type CreateShipmentRequest,
  type Customer,
  type Invoice,
  type Item,
  type SalesOrder,
  type SalesOrderStatus,
  type Shipment,
  type TenantRole,
  type Warehouse,
} from '@erp/contracts';
import { TaxPicker } from '../taxes/TaxPicker';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { today, yearEnd } from '../../utils/dates';

function formatDecimal(value: string): string {
  if (!value.includes('.')) return value;
  const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-0' ? '0' : trimmed;
}

function isPositiveDecimal(value: string): boolean {
  return /[1-9]/.test(value);
}

interface SalesLineDraft {
  itemId: string;
  description: string;
  quantity: string;
  unitPrice: string;
}

function emptySalesLine(): SalesLineDraft {
  return { itemId: '', description: '', quantity: '1', unitPrice: '0' };
}

export function SalesTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const queryClient = useQueryClient();
  const canWrite = role === 'tenant_admin' || role === 'accountant';
  const [shipTarget, setShipTarget] = useState<SalesOrder>();
  const [cancelTarget, setCancelTarget] = useState<SalesOrder>();
  const [cancelInvoiceTarget, setCancelInvoiceTarget] = useState<Invoice>();
  const [receiptInvoiceId, setReceiptInvoiceId] = useState('');
  const [agingAsOf, setAgingAsOf] = useState(yearEnd);

  const invalidateSales = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['sales-customers'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-shipments'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-invoices'] }),
      queryClient.invalidateQueries({ queryKey: ['tax-report'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-customer-receipts'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-ar-aging'] }),
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-balances'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
      queryClient.invalidateQueries({ queryKey: ['adjustment-sources'] }),
    ]);
  };

  const customersQuery = useQuery({
    queryKey: ['sales-customers', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/customers');
      if (error) throw error;
      return data;
    },
  });

  const ordersQuery = useQuery({
    queryKey: ['sales-orders', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/sales-orders', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const shipmentsQuery = useQuery({
    queryKey: ['sales-shipments', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/shipments', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const invoicesQuery = useQuery({
    queryKey: ['sales-invoices', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/invoices', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const receiptsQuery = useQuery({
    queryKey: ['sales-customer-receipts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/customer-receipts', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const agingQuery = useQuery({
    queryKey: ['sales-ar-aging', tenantId, agingAsOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/ar-aging', {
        params: { query: { asOf: agingAsOf } },
      });
      if (error) throw error;
      return data;
    },
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/accounts');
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

  const customerKey = usePostingKey();
  const orderKey = usePostingKey();
  const approveKey = usePostingKey();
  const cancelKey = usePostingKey();
  const shipKey = usePostingKey();
  const invoiceKey = usePostingKey();
  const receiptKey = usePostingKey();
  const cancelInvoiceKey = usePostingKey();

  const createCustomerMutation = useMutation({
    mutationFn: async (input: CreateCustomerRequest) => {
      const { data, error } = await api.POST('/sales/customers', {
        params: { header: { 'Idempotency-Key': customerKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      customerKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: 'Customer created',
        message: `${created.code} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Customer creation failed', message: errorMessage(error) });
    },
  });

  const createOrderMutation = useMutation({
    mutationFn: async (input: CreateSalesOrderRequest) => {
      const { data, error } = await api.POST('/sales/sales-orders', {
        params: { header: { 'Idempotency-Key': orderKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      orderKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Sales order replayed' : 'Sales order created',
        message: `Order ${data.order.fiscalYear}-${data.order.orderNumber} saved as draft`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Order creation failed', message: errorMessage(error) });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await api.POST('/sales/sales-orders/{id}/approve', {
        params: { path: { id: orderId }, header: { 'Idempotency-Key': approveKey.current() } },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      approveKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: 'Sales order approved',
        message: `Order ${order.fiscalYear}-${order.orderNumber} can now be shipped`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Approval failed', message: errorMessage(error) });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await api.POST('/sales/sales-orders/{id}/cancel', {
        params: { path: { id: input.orderId }, header: { 'Idempotency-Key': cancelKey.current() } },
        body: { reason: input.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      cancelKey.rotate();
      setCancelTarget(undefined);
      await invalidateSales();
      notifications.show({
        color: 'orange',
        title: 'Sales order cancelled',
        message: `Order ${order.fiscalYear}-${order.orderNumber} was cancelled`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Cancellation failed', message: errorMessage(error) });
    },
  });

  const shipMutation = useMutation({
    mutationFn: async (input: { orderId: string; shipment: CreateShipmentRequest }) => {
      const { data, error } = await api.POST('/sales/sales-orders/{id}/shipments', {
        params: {
          path: { id: input.orderId },
          header: { 'Idempotency-Key': shipKey.current() },
        },
        body: input.shipment,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      shipKey.rotate();
      setShipTarget(undefined);
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Shipment replayed' : 'Shipment posted',
        message: `Shipment ${data.shipment.fiscalYear}-${data.shipment.shipmentNumber}; order is ${data.orderStatus.replace('_', ' ')}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Shipment failed', message: errorMessage(error) });
    },
  });

  const createInvoiceMutation = useMutation({
    mutationFn: async (input: CreateInvoiceRequest) => {
      const { data, error } = await api.POST('/sales/invoices', {
        params: { header: { 'Idempotency-Key': invoiceKey.current() } },
        body: { ...input, taxCodeId: input.taxCodeId ?? null },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      invoiceKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Invoice replayed' : 'Invoice posted',
        message: `Invoice ${data.invoice.fiscalYear}-${data.invoice.invoiceNumber} for ${formatDecimal(data.invoice.totalAmount)} ${data.invoice.currency}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Invoice failed', message: errorMessage(error) });
    },
  });

  const createReceiptMutation = useMutation({
    mutationFn: async (input: CreateCustomerReceiptRequest) => {
      const { data, error } = await api.POST('/sales/customer-receipts', {
        params: { header: { 'Idempotency-Key': receiptKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      receiptKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Customer receipt replayed' : 'Customer receipt posted',
        message: `Receipt ${data.receipt.fiscalYear}-${data.receipt.receiptNumber}; outstanding ${formatDecimal(data.invoiceOutstandingAmount)}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Customer receipt failed', message: errorMessage(error) });
    },
  });

  const cancelInvoiceMutation = useMutation({
    mutationFn: async (input: { invoiceId: string; businessDate: string; reason: string }) => {
      const parsed = cancelInvoiceRequestSchema.parse(input);
      const { data, error } = await api.POST('/sales/invoices/{id}/cancel', {
        params: { path: { id: input.invoiceId }, header: { 'Idempotency-Key': cancelInvoiceKey.current() } },
        body: { businessDate: parsed.businessDate, reason: parsed.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (invoice) => {
      cancelInvoiceKey.rotate();
      setCancelInvoiceTarget(undefined);
      await invalidateSales();
      notifications.show({
        color: 'orange',
        title: 'Invoice cancelled',
        message: `Invoice ${invoice.fiscalYear}-${invoice.invoiceNumber} was reversed and cancelled`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Invoice cancellation failed', message: errorMessage(error) });
    },
  });

  const customers = customersQuery.data ?? [];
  const orders = ordersQuery.data ?? [];
  const shipments = shipmentsQuery.data ?? [];
  const invoices = invoicesQuery.data ?? [];
  const receipts = receiptsQuery.data ?? [];
  const aging = agingQuery.data ?? [];
  const accounts = accountsQuery.data ?? [];
  const items = itemsQuery.data ?? [];
  const warehouses = warehousesQuery.data ?? [];
  const invoicedShipmentIds = new Set(
    invoices.filter((invoice) => invoice.status === 'posted').map((invoice) => invoice.shipmentId),
  );
  const invoiceById = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const customerById = new Map(customers.map((customer) => [customer.id, customer]));
  const orderById = new Map(orders.map((order) => [order.id, order]));

  return (
    <Stack>
      {canWrite ? (
        <Card withBorder shadow="xs">
          <Title order={3}>Create sales order</Title>
          <Text size="sm" c="dimmed">
            Orders are saved as drafts and must be approved before shipment. Creation and shipment postings are idempotent and audited.
          </Text>
          <Divider my="sm" />
          {customers.length === 0 ? (
            <Alert color="yellow">Add a customer below before creating a sales order.</Alert>
          ) : (
            <CreateSalesOrderForm
              customers={customers.filter((customer) => customer.isActive)}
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
          Auditor access is read-only. Sales-order and shipment postings are denied by the server.
        </Alert>
      )}

      <Card withBorder shadow="xs">
        <Group justify="space-between">
          <div>
            <Title order={3}>Sales orders</Title>
            <Text size="sm" c="dimmed">Most recent 25 orders across draft, approved, shipped and cancelled states.</Text>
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
                <Table.Th>Customer</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th className="numeric-cell">Total</Table.Th>
                <Table.Th>Lines</Table.Th>
                {canWrite ? <Table.Th>Actions</Table.Th> : null}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {orders.map((order) => {
                const customer = customerById.get(order.customerId);
                return (
                  <Table.Tr key={order.id}>
                    <Table.Td>
                      <Text size="sm" fw={600}>{order.fiscalYear}-{order.orderNumber}</Text>
                      <Text size="xs" c="dimmed">Expected {order.expectedDate ?? '—'}</Text>
                    </Table.Td>
                    <Table.Td>{order.businessDate}</Table.Td>
                    <Table.Td>{customer ? `${customer.code} — ${customer.name}` : order.customerId.slice(0, 8)}</Table.Td>
                    <Table.Td><OrderStatusBadge status={order.status} /></Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(order.totalAmount)} {order.currency}</Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {order.lines.map((line) => (
                          <Text size="xs" key={line.id}>
                            {line.description}: {formatDecimal(line.shippedQuantity)} / {formatDecimal(line.quantity)} shipped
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
                          {order.status === 'approved' || order.status === 'partially_shipped' ? (
                            <Button
                              size="compact-xs"
                              variant="light"
                              color="green"
                              onClick={() => setShipTarget(order)}
                            >
                              Ship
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
          <Text>Loading sales orders…</Text>
        ) : (
          <Text c="dimmed">No sales orders yet.</Text>
        )}
      </Card>

      <div className="workspace-grid">
        <Card withBorder shadow="xs">
          <Title order={3}>Customers</Title>
          <Divider my="sm" />
          {customersQuery.error ? <Alert color="red">{errorMessage(customersQuery.error)}</Alert> : null}
          {customers.length > 0 ? (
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
                {customers.map((customer) => (
                  <Table.Tr key={customer.id}>
                    <Table.Td>{customer.code}</Table.Td>
                    <Table.Td>
                      <Text size="sm">{customer.name}</Text>
                      {customer.email ? <Text size="xs" c="dimmed">{customer.email}</Text> : null}
                    </Table.Td>
                    <Table.Td>{customer.paymentTermsDays} days</Table.Td>
                    <Table.Td>
                      <Badge color={customer.isActive ? 'green' : 'gray'} variant="light">
                        {customer.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : (
            <Text c="dimmed">{customersQuery.isLoading ? 'Loading customers…' : 'No customers defined.'}</Text>
          )}
          {canWrite ? (
            <>
              <Divider my="sm" />
              <CreateCustomerForm
                pending={createCustomerMutation.isPending}
                onSubmit={async (input) => {
                  await createCustomerMutation.mutateAsync(input);
                }}
              />
            </>
          ) : null}
        </Card>

        <Card withBorder shadow="xs">
          <Group justify="space-between">
            <div>
              <Title order={3}>Shipments</Title>
              <Text size="sm" c="dimmed">Most recent 25 shipments. Warehouse lines issue stock automatically.</Text>
            </div>
            <Button
              variant="light"
              size="xs"
              loading={shipmentsQuery.isFetching}
              onClick={() => void shipmentsQuery.refetch()}
            >
              Refresh
            </Button>
          </Group>
          <Divider my="sm" />
          {shipmentsQuery.error ? <Alert color="red">{errorMessage(shipmentsQuery.error)}</Alert> : null}
          {shipments.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Shipment</Table.Th>
                  <Table.Th>Date</Table.Th>
                  <Table.Th>Order</Table.Th>
                  <Table.Th>Lines</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {shipments.map((shipment) => {
                  const order = orderById.get(shipment.orderId);
                  return (
                    <Table.Tr key={shipment.id}>
                      <Table.Td>{shipment.fiscalYear}-{shipment.shipmentNumber}</Table.Td>
                      <Table.Td>{shipment.businessDate}</Table.Td>
                      <Table.Td>
                        {order ? `${order.fiscalYear}-${order.orderNumber}` : shipment.orderId.slice(0, 8)}
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          {shipment.lines.map((line) => (
                            <Text size="xs" key={line.id}>
                              {line.description}: {formatDecimal(line.quantity)} @ {formatDecimal(line.unitPrice)}
                            </Text>
                          ))}
                          {shipment.notes ? <Text size="xs" c="dimmed">{shipment.notes}</Text> : null}
                        </Stack>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          ) : shipmentsQuery.isLoading ? (
            <Text>Loading shipments…</Text>
          ) : (
            <Text c="dimmed">No shipments posted yet.</Text>
          )}
        </Card>
      </div>

      <Card withBorder shadow="xs">
        <Group justify="space-between">
          <div>
            <Title order={3}>Invoices and customer receipts</Title>
            <Text size="sm" c="dimmed">
              Invoicing a shipment posts debit receivables / credit revenue. Receipts post debit cash or bank / credit receivables.
            </Text>
          </div>
          <Button
            variant="light"
            size="xs"
            loading={invoicesQuery.isFetching}
            onClick={() => void invoicesQuery.refetch()}
          >
            Refresh
          </Button>
        </Group>
        <Divider my="sm" />
        {invoicesQuery.error ? <Alert color="red">{errorMessage(invoicesQuery.error)}</Alert> : null}
        {invoices.length > 0 ? (
          <Table withTableBorder striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Invoice</Table.Th>
                <Table.Th>Customer</Table.Th>
                <Table.Th>Due</Table.Th>
                <Table.Th>Status</Table.Th>
                <Table.Th className="numeric-cell">Total</Table.Th>
                <Table.Th className="numeric-cell">Paid</Table.Th>
                <Table.Th className="numeric-cell">Outstanding</Table.Th>
                {canWrite ? <Table.Th>Actions</Table.Th> : null}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {invoices.map((invoice) => {
                const customer = customerById.get(invoice.customerId);
                return (
                  <Table.Tr key={invoice.id}>
                    <Table.Td>
                      <Text size="sm" fw={600}>{invoice.fiscalYear}-{invoice.invoiceNumber}</Text>
                      <Text size="xs" c="dimmed">{invoice.businessDate}</Text>
                    </Table.Td>
                    <Table.Td>{customer ? `${customer.code} — ${customer.name}` : invoice.customerId.slice(0, 8)}</Table.Td>
                    <Table.Td>{invoice.dueDate}</Table.Td>
                    <Table.Td>
                      <Badge color={invoice.status === 'posted' ? 'green' : 'red'} variant="light">
                        {invoice.status}
                      </Badge>
                    </Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(invoice.totalAmount)} {invoice.currency}
                      {invoice.taxCode && <Text size="xs" c="dimmed">{invoice.taxCode} {invoice.taxRate}% · Tax {formatDecimal(invoice.taxAmount)}</Text>}
                    </Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(invoice.amountPaid)}</Table.Td>
                    <Table.Td className="numeric-cell">
                      {formatDecimal(invoice.amountOutstanding)}
                      {isPositiveDecimal(invoice.amountAdjusted) && <Text size="xs">Credited {formatDecimal(invoice.amountAdjusted)}</Text>}
                      {isPositiveDecimal(invoice.refundDue) && <Text size="xs" c="orange">Refund due {formatDecimal(invoice.refundDue)}</Text>}
                    </Table.Td>
                    {canWrite ? (
                      <Table.Td>
                        <Group gap="xs">
                          {invoice.status === 'posted' && isPositiveDecimal(invoice.amountOutstanding) ? (
                            <Button
                              size="compact-xs"
                              variant="light"
                              color="green"
                              onClick={() => setReceiptInvoiceId(invoice.id)}
                            >
                              Record receipt
                            </Button>
                          ) : null}
                          {invoice.status === 'posted' && !isPositiveDecimal(invoice.amountPaid) && !isPositiveDecimal(invoice.amountAdjusted) ? (
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              color="red"
                              onClick={() => setCancelInvoiceTarget(invoice)}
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
        ) : invoicesQuery.isLoading ? (
          <Text>Loading invoices…</Text>
        ) : (
          <Text c="dimmed">No invoices yet. Invoice a shipment below to create receivables.</Text>
        )}
        {receipts.length > 0 ? (
          <>
            <Divider my="sm" />
            <Title order={4}>Recent customer receipts</Title>
            <Table withTableBorder striped>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Receipt</Table.Th>
                  <Table.Th>Date</Table.Th>
                  <Table.Th>Invoice</Table.Th>
                  <Table.Th>Reference</Table.Th>
                  <Table.Th className="numeric-cell">Amount</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {receipts.map((receipt) => {
                  const invoice = invoiceById.get(receipt.invoiceId);
                  return (
                    <Table.Tr key={receipt.id}>
                      <Table.Td>{receipt.fiscalYear}-{receipt.receiptNumber}</Table.Td>
                      <Table.Td>{receipt.businessDate}</Table.Td>
                      <Table.Td>{invoice ? `${invoice.fiscalYear}-${invoice.invoiceNumber}` : receipt.invoiceId.slice(0, 8)}</Table.Td>
                      <Table.Td>{receipt.reference ?? '—'}</Table.Td>
                      <Table.Td className="numeric-cell">{formatDecimal(receipt.amount)}</Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </>
        ) : null}
        {canWrite ? (
          <>
            <Divider my="sm" />
            <div className="workspace-grid">
              <CreateInvoiceForm tenantId={tenantId} key={tenantId}
                shipments={shipments.filter((shipment) => !invoicedShipmentIds.has(shipment.id) && isPositiveDecimal(shipment.billableTotal ?? '0'))}
                pending={createInvoiceMutation.isPending}
                onSubmit={async (input) => {
                  await createInvoiceMutation.mutateAsync(input);
                }}
              />
              <CreateCustomerReceiptForm
                key={receiptInvoiceId || 'no-invoice-selected'}
                invoices={invoices.filter(
                  (invoice) => invoice.status === 'posted' && isPositiveDecimal(invoice.amountOutstanding),
                )}
                accounts={accounts.filter((account) => account.isActive && account.type === 'asset' && !['1150', '1200', '1300'].includes(account.code))}
                initialInvoiceId={receiptInvoiceId}
                pending={createReceiptMutation.isPending}
                onSubmit={async (input) => {
                  await createReceiptMutation.mutateAsync(input);
                }}
              />
            </div>
          </>
        ) : null}
      </Card>

      <Card withBorder shadow="xs">
        <Group justify="space-between">
          <div>
            <Title order={3}>Accounts receivable aging</Title>
            <Text size="sm" c="dimmed">Outstanding posted invoices by days past due as of the selected date.</Text>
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
                  <Table.Td>{row.customerCode} — {row.customerName}</Table.Td>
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

      <ShipOrderModal
        key={shipTarget?.id ?? 'ship-closed'}
        order={shipTarget}
        warehouses={warehouses}
        pending={shipMutation.isPending}
        onSubmit={async (shipment) => {
          if (!shipTarget) return;
          await shipMutation.mutateAsync({ orderId: shipTarget.id, shipment });
        }}
        onClose={() => setShipTarget(undefined)}
      />

      <CancelInvoiceModal
        key={cancelInvoiceTarget?.id ?? 'cancel-invoice-closed'}
        invoice={cancelInvoiceTarget}
        pending={cancelInvoiceMutation.isPending}
        onSubmit={async (input) => {
          if (!cancelInvoiceTarget) return;
          await cancelInvoiceMutation.mutateAsync({ invoiceId: cancelInvoiceTarget.id, ...input });
        }}
        onClose={() => setCancelInvoiceTarget(undefined)}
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

function OrderStatusBadge({ status }: { status: SalesOrderStatus }) {
  const color = status === 'draft'
    ? 'gray'
    : status === 'approved'
      ? 'blue'
      : status === 'partially_shipped'
        ? 'yellow'
        : status === 'shipped'
          ? 'green'
          : 'red';
  return <Badge color={color} variant="light">{status.replace('_', ' ')}</Badge>;
}

function CreateSalesOrderForm({
  customers,
  items,
  pending,
  onSubmit,
}: {
  customers: Customer[];
  items: Item[];
  pending: boolean;
  onSubmit: (input: CreateSalesOrderRequest) => Promise<void>;
}) {
  const [customerId, setCustomerId] = useState('');
  const [businessDate, setBusinessDate] = useState(today);
  const [expectedDate, setExpectedDate] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<SalesLineDraft[]>([emptySalesLine()]);
  const [formError, setFormError] = useState<string>();

  const customerOptions = customers.map((customer) => ({
    value: customer.id,
    label: `${customer.code} — ${customer.name}`,
  }));
  const itemOptions = items.map((item) => ({
    value: item.id,
    label: `${item.sku} — ${item.name}`,
  }));

  const updateLine = (index: number, patch: Partial<SalesLineDraft>) => {
    setLines((current) => current.map((line, lineIndex) => (
      lineIndex === index ? { ...line, ...patch } : line
    )));
  };

  const submit = async () => {
    setFormError(undefined);
    if (!customerId) {
      setFormError('Choose a customer');
      return;
    }
    const parsed = createSalesOrderRequestSchema.safeParse({
      customerId,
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
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Sales order is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setDescription('');
      setExpectedDate('');
      setLines([emptySalesLine()]);
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="sm">
      <div className="form-grid">
        <Select
          label="Customer"
          placeholder="Select customer"
          data={customerOptions}
          value={customerId || null}
          onChange={(value) => setCustomerId(value ?? '')}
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
          placeholder="Finished goods order"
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
                description="Link an inventory item to enable automatic stock issues on shipment"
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
                placeholder="Product or service description"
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
              onClick={() => setLines((current) => [...current, emptySalesLine()])}
            >
              Add line
            </Button>
          </Group>
        ) : null}
      </Stack>

      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button loading={pending} onClick={() => void submit()}>Create sales order</Button>
        <Text size="sm" c="dimmed">Totals are rounded to 6 decimals and stored as decimal strings.</Text>
      </div>
    </Stack>
  );
}

function CreateCustomerForm({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (input: CreateCustomerRequest) => Promise<void>;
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
    const parsed = createCustomerRequestSchema.safeParse({
      code,
      name,
      email: email.trim() ? email.trim() : null,
      paymentTermsDays: Number(paymentTermsDays.trim()),
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Customer is invalid');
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
          placeholder="CUS-900"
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
          placeholder="Customer legal name"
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
        <Button size="xs" loading={pending} onClick={() => void submit()}>Add customer</Button>
      </div>
    </Stack>
  );
}

function ShipOrderModal({
  order,
  warehouses,
  pending,
  onSubmit,
  onClose,
}: {
  order: SalesOrder | undefined;
  warehouses: Warehouse[];
  pending: boolean;
  onSubmit: (input: CreateShipmentRequest) => Promise<void>;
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
    const parsed = createShipmentRequestSchema.safeParse({
      businessDate,
      notes: notes.trim() ? notes.trim() : null,
      lines,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Shipment is invalid');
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
      title={order ? `Ship order ${order.fiscalYear}-${order.orderNumber}` : 'Ship sales order'}
      size="xl"
      centered
    >
      {order ? (
        <Stack>
          <div className="form-grid">
            <TextInput
              label="Shipment date"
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
            Keep quantities blank for lines that are not part of this shipment. Selecting a warehouse for an item-linked line
            issues stock at the warehouse’s weighted-average cost and posts COGS immediately. Invoicing records revenue separately.
          </Text>
          <Table withTableBorder striped>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Line</Table.Th>
                <Table.Th className="numeric-cell">Ordered</Table.Th>
                <Table.Th className="numeric-cell">Shipped</Table.Th>
                <Table.Th className="numeric-cell">Remaining</Table.Th>
                <Table.Th>Ship quantity</Table.Th>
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
                      {!line.itemId ? <Text size="xs" c="orange">No linked item (service or non-stock line)</Text> : null}
                    </Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(line.quantity)}</Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(line.shippedQuantity)}</Table.Td>
                    <Table.Td className="numeric-cell">{formatDecimal(line.remainingQuantity)}</Table.Td>
                    <Table.Td>
                      <TextInput
                        aria-label={`Ship quantity for ${line.description}`}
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
            <Button loading={pending} onClick={() => void submit()}>Post shipment</Button>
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
  order: SalesOrder | undefined;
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
      title={order ? `Cancel sales order ${order.fiscalYear}-${order.orderNumber}` : 'Cancel sales order'}
      centered
    >
      {order ? (
        <Stack>
          <Text size="sm">
            Cancelling keeps the order in the register with an audit trail. Shipped orders cannot be cancelled.
          </Text>
          <TextInput
            label="Reason"
            description="Stored in the append-only audit chain."
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
            placeholder="Customer withdrew the order"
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

function CreateInvoiceForm({
  tenantId, shipments,
  pending,
  onSubmit,
}: {
  tenantId: string;
  shipments: Shipment[];
  pending: boolean;
  onSubmit: (input: CreateInvoiceRequest) => Promise<void>;
}) {
  const [taxCodeId,setTaxCodeId] = useState<string|null>(null);
  const [shipmentId, setShipmentId] = useState('');
  const [businessDate, setBusinessDate] = useState(today);
  const [dueDate, setDueDate] = useState('');
  const [formError, setFormError] = useState<string>();

  const shipmentOptions = shipments.map((shipment) => ({
    value: shipment.id,
    label: `${shipment.fiscalYear}-${shipment.shipmentNumber} — ${shipment.businessDate} · ${formatDecimal(shipment.billableTotal ?? "0")} net`,
  }));

  const submit = async () => {
    setFormError(undefined);
    if (!shipmentId) {
      setFormError('Choose a shipment to invoice');
      return;
    }
    const parsed = createInvoiceRequestSchema.safeParse({
      shipmentId,
      businessDate,
      dueDate: dueDate.trim() ? dueDate : null,
      taxCodeId,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Invoice is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setShipmentId('');
      setTaxCodeId(null);
      setDueDate('');
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="xs">
      <Title order={4}>Invoice a shipment</Title>
      <Text size="xs" c="dimmed">Due date defaults to the customer payment terms. Revenue uses account 4000.</Text>
      <div className="form-grid">
        <Select
          label="Shipment"
          placeholder="Select shipment"
          data={shipmentOptions}
          value={shipmentId || null}
          onChange={(value) => setShipmentId(value ?? '')}
          searchable
        />
        <TextInput
          label="Invoice date"
          type="date"
          value={businessDate}
          onChange={(event) => setBusinessDate(event.currentTarget.value)}
        />
        <TextInput
          label="Due date (optional)"
          type="date"
          value={dueDate}
          onChange={(event) => setDueDate(event.currentTarget.value)}
        />
      </div>
      <TaxPicker tenantId={tenantId} date={businessDate} value={taxCodeId} onChange={setTaxCodeId}
        lines={(shipments.find(s => s.id === shipmentId)?.lines ?? []).map(l => ({
          quantity: l.billableQuantity ?? l.quantity, price: l.unitPrice,
        }))} />
      {shipments.length === 0 ? <Alert color="yellow">All shipments are already invoiced.</Alert> : null}
      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button size="xs" loading={pending} onClick={() => void submit()}>Post invoice</Button>
      </div>
    </Stack>
  );
}

function CreateCustomerReceiptForm({
  invoices,
  accounts,
  initialInvoiceId,
  pending,
  onSubmit,
}: {
  invoices: Invoice[];
  accounts: Account[];
  initialInvoiceId: string;
  pending: boolean;
  onSubmit: (input: CreateCustomerReceiptRequest) => Promise<void>;
}) {
  const [invoiceId, setInvoiceId] = useState(initialInvoiceId);
  const [accountId, setAccountId] = useState('');
  const [businessDate, setBusinessDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [formError, setFormError] = useState<string>();

  const invoiceOptions = invoices.map((invoice) => ({
    value: invoice.id,
    label: `${invoice.fiscalYear}-${invoice.invoiceNumber} — outstanding ${formatDecimal(invoice.amountOutstanding)}`,
  }));
  const accountOptions = accounts.map((account) => ({
    value: account.id,
    label: `${account.code} — ${account.name}`,
  }));

  const submit = async () => {
    setFormError(undefined);
    if (!invoiceId) {
      setFormError('Choose an invoice');
      return;
    }
    if (!accountId) {
      setFormError('Choose the cash or bank account');
      return;
    }
    const parsed = createCustomerReceiptRequestSchema.safeParse({
      invoiceId,
      businessDate,
      accountId,
      amount: amount.trim(),
      reference: reference.trim() ? reference.trim() : null,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Customer receipt is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setAmount('');
      setReference('');
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="xs">
      <Title order={4}>Record customer receipt</Title>
      <Text size="xs" c="dimmed">Partial payments are allowed; overpayment is rejected by the server.</Text>
      <div className="form-grid">
        <Select
          label="Invoice"
          placeholder="Select invoice"
          data={invoiceOptions}
          value={invoiceId || null}
          onChange={(value) => setInvoiceId(value ?? '')}
          searchable
        />
        <Select
          label="Paid into account"
          placeholder="Select cash/bank account"
          data={accountOptions}
          value={accountId || null}
          onChange={(value) => setAccountId(value ?? '')}
          searchable
        />
        <TextInput
          label="Receipt date"
          type="date"
          value={businessDate}
          onChange={(event) => setBusinessDate(event.currentTarget.value)}
        />
        <TextInput
          label="Amount"
          inputMode="decimal"
          value={amount}
          onChange={(event) => setAmount(event.currentTarget.value)}
          placeholder="100.00"
        />
        <TextInput
          label="Reference (optional)"
          value={reference}
          onChange={(event) => setReference(event.currentTarget.value)}
          placeholder="Cheque / UTR / bank reference"
        />
      </div>
      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button size="xs" loading={pending} onClick={() => void submit()}>Post receipt</Button>
      </div>
    </Stack>
  );
}

function CancelInvoiceModal({
  invoice,
  pending,
  onSubmit,
  onClose,
}: {
  invoice: Invoice | undefined;
  pending: boolean;
  onSubmit: (input: { businessDate: string; reason: string }) => Promise<void>;
  onClose: () => void;
}) {
  const [businessDate, setBusinessDate] = useState(today);
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string>();

  const submit = async () => {
    if (!invoice) return;
    setFormError(undefined);
    const parsed = cancelInvoiceRequestSchema.safeParse({ businessDate, reason: reason.trim() });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Cancellation is invalid');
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
      opened={invoice !== undefined}
      onClose={onClose}
      title={invoice ? `Cancel invoice ${invoice.fiscalYear}-${invoice.invoiceNumber}` : 'Cancel invoice'}
      centered
    >
      {invoice ? (
        <Stack>
          <Text size="sm">
            Cancelling posts a reversing journal and marks the invoice cancelled. Invoices with customer receipts cannot be cancelled.
          </Text>
          <TextInput
            label="Cancellation date"
            type="date"
            value={businessDate}
            onChange={(event) => setBusinessDate(event.currentTarget.value)}
          />
          <TextInput
            label="Reason"
            description="Stored in the append-only audit chain."
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
            placeholder="Issued to the wrong customer"
          />
          {formError ? <Alert color="red">{formError}</Alert> : null}
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>Keep invoice</Button>
            <Button color="red" loading={pending} onClick={() => void submit()}>Cancel invoice</Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}
