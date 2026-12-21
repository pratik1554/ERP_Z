import { Payables } from './Payables';
import { Alert, Badge, Button, Card, Divider, Group, Stack, Table, Text, Title } from '@mantine/core';
import { type PurchaseOrderStatus, type TenantRole } from '@erp/contracts';
import { errorMessage } from '../../api/client';
import { formatDecimal } from '../../utils/decimal';
import { CreatePurchaseOrderForm } from './OrderForm';
import { CreateSupplierForm } from './SupplierForm';
import { ReceiveOrderModal, CancelOrderModal } from './ReceivingDialogs';
import { useProcurementWorkspace } from './useProcurementWorkspace';

export function ProcurementTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const {
    canWrite,
    receiveTarget,
    setReceiveTarget,
    cancelTarget,
    setCancelTarget,
    suppliersQuery,
    ordersQuery,
    receiptsQuery,
    createSupplierMutation,
    createOrderMutation,
    approveMutation,
    cancelMutation,
    receiveMutation,
    suppliers,
    orders,
    receipts,
    items,
    warehouses,
    supplierById,
    orderById,
  } = useProcurementWorkspace(tenantId, role);

  return (
    <Stack>
      {canWrite ? (
        <Card withBorder shadow="xs">
          <Title order={3}>Create purchase order</Title>
          <Text size="sm" c="dimmed">
            Orders are saved as drafts and must be approved before goods can be received. All postings are
            audited and idempotent.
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
            <Text size="sm" c="dimmed">
              Most recent 25 orders across draft, approved, received and cancelled states.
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
                      <Text size="sm" fw={600}>
                        {order.fiscalYear}-{order.orderNumber}
                      </Text>
                      <Text size="xs" c="dimmed">
                        Expected {order.expectedDate ?? '—'}
                      </Text>
                    </Table.Td>
                    <Table.Td>{order.businessDate}</Table.Td>
                    <Table.Td>
                      {supplier ? `${supplier.code} — ${supplier.name}` : order.supplierId.slice(0, 8)}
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
                            {line.description}: {formatDecimal(line.receivedQuantity)} /{' '}
                            {formatDecimal(line.quantity)} received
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
                      {supplier.email ? (
                        <Text size="xs" c="dimmed">
                          {supplier.email}
                        </Text>
                      ) : null}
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
            <Text c="dimmed">
              {suppliersQuery.isLoading ? 'Loading suppliers…' : 'No suppliers defined.'}
            </Text>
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
              <Text size="sm" c="dimmed">
                Most recent 25 receipts. Warehouse lines post stock receipts automatically.
              </Text>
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
                      <Table.Td>
                        {receipt.fiscalYear}-{receipt.receiptNumber}
                      </Table.Td>
                      <Table.Td>{receipt.businessDate}</Table.Td>
                      <Table.Td>
                        {order ? `${order.fiscalYear}-${order.orderNumber}` : receipt.orderId.slice(0, 8)}
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          {receipt.lines.map((line) => (
                            <Text size="xs" key={line.id}>
                              {line.description}: {formatDecimal(line.quantity)} @{' '}
                              {formatDecimal(line.unitCost)}
                            </Text>
                          ))}
                          {receipt.notes ? (
                            <Text size="xs" c="dimmed">
                              {receipt.notes}
                            </Text>
                          ) : null}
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
  const color =
    status === 'draft'
      ? 'gray'
      : status === 'approved'
        ? 'blue'
        : status === 'partially_received'
          ? 'yellow'
          : status === 'received'
            ? 'green'
            : 'red';
  return (
    <Badge color={color} variant="light">
      {status.replace('_', ' ')}
    </Badge>
  );
}
