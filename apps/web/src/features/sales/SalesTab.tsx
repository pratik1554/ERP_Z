import { RegisterControls } from './RegisterControls';
import { Alert, Badge, Button, Card, Divider, Group, Stack, Table, Text, Title } from '@mantine/core';
import { type SalesOrderStatus, type TenantRole } from '@erp/contracts';
import { CancelInvoiceModal } from './BillingForms';
import { errorMessage } from '../../api/client';
import { formatDecimal } from '../../utils/decimal';
import { CreateSalesOrderForm } from './OrderForm';
import { CreateCustomerForm } from './CustomerForm';
import { ShipOrderModal, CancelOrderModal } from './ShippingDialogs';
import { useSalesWorkspace } from './useSalesWorkspace';
import { BillingRegister } from './BillingRegister';
import { ReceivablesAging } from './ReceivablesAging';

export function SalesTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const {
    billing,
    receivables,
    canWrite,
    shipTarget,
    setShipTarget,
    cancelTarget,
    setCancelTarget,
    cancelInvoiceTarget,
    setCancelInvoiceTarget,
    customersQuery,
    ordersRegister,
    ordersQuery,
    shipmentsRegister,
    shipmentsQuery,
    createCustomerMutation,
    createOrderMutation,
    approveMutation,
    cancelMutation,
    shipMutation,
    cancelInvoiceMutation,
    customers,
    orders,
    shipments,
    items,
    warehouses,
    customerById,
    orderById,
  } = useSalesWorkspace(tenantId, role);

  return (
    <Stack>
      {canWrite ? (
        <Card withBorder shadow="xs">
          <Title order={3}>Create sales order</Title>
          <Text size="sm" c="dimmed">
            Orders are saved as drafts and must be approved before shipment. Creation and shipment postings
            are idempotent and audited.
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
            <Text size="sm" c="dimmed">
              Most recent 25 orders across draft, approved, shipped and cancelled states.
            </Text>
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
        <RegisterControls label="Order number" register={ordersRegister} count={orders.length} openLabel="" />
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
                      <Text size="sm" fw={600}>
                        {order.fiscalYear}-{order.orderNumber}
                      </Text>
                      <Text size="xs" c="dimmed">
                        Expected {order.expectedDate ?? '—'}
                      </Text>
                    </Table.Td>
                    <Table.Td>{order.businessDate}</Table.Td>
                    <Table.Td>
                      {customer ? `${customer.code} — ${customer.name}` : order.customerId.slice(0, 8)}
                    </Table.Td>
                    <Table.Td>
                      <OrderStatusBadge status={order.status} />
                    </Table.Td>
                    <Table.Td className="numeric-cell">
                      {formatDecimal(order.totalAmount)} {order.currency}
                    </Table.Td>
                    <Table.Td>
                      <Stack gap={2}>
                        {order.lines.map((line) => (
                          <Text size="xs" key={line.id}>
                            {line.description}: {formatDecimal(line.shippedQuantity)} /{' '}
                            {formatDecimal(line.quantity)} shipped
                          </Text>
                        ))}
                        <Text size="xs" c="dimmed">
                          {order.description}
                        </Text>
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
                      {customer.email ? (
                        <Text size="xs" c="dimmed">
                          {customer.email}
                        </Text>
                      ) : null}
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
            <Text c="dimmed">
              {customersQuery.isLoading ? 'Loading customers…' : 'No customers defined.'}
            </Text>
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
              <Text size="sm" c="dimmed">
                Most recent 25 shipments. Warehouse lines issue stock automatically.
              </Text>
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
          <RegisterControls
            label="Shipment number"
            register={shipmentsRegister}
            count={shipments.length}
            openLabel="Unbilled only"
          />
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
                      <Table.Td>
                        {shipment.fiscalYear}-{shipment.shipmentNumber}
                      </Table.Td>
                      <Table.Td>{shipment.businessDate}</Table.Td>
                      <Table.Td>
                        {order ? `${order.fiscalYear}-${order.orderNumber}` : shipment.orderId.slice(0, 8)}
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          {shipment.lines.map((line) => (
                            <Text size="xs" key={line.id}>
                              {line.description}: {formatDecimal(line.quantity)} @{' '}
                              {formatDecimal(line.unitPrice)}
                            </Text>
                          ))}
                          {shipment.notes ? (
                            <Text size="xs" c="dimmed">
                              {shipment.notes}
                            </Text>
                          ) : null}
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

      <BillingRegister {...billing} />
      <ReceivablesAging {...receivables} />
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
  const color =
    status === 'draft'
      ? 'gray'
      : status === 'approved'
        ? 'blue'
        : status === 'partially_shipped'
          ? 'yellow'
          : status === 'shipped'
            ? 'green'
            : 'red';
  return (
    <Badge color={color} variant="light">
      {status.replace('_', ' ')}
    </Badge>
  );
}
