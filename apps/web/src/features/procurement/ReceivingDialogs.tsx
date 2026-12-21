import { useState } from 'react';
import { Alert, Button, Group, Modal, Select, Stack, Table, Text, TextInput } from '@mantine/core';
import {
  createGoodsReceiptRequestSchema,
  type CreateGoodsReceiptRequest,
  type PurchaseOrder,
  type Warehouse,
} from '@erp/contracts';
import { today } from '../../utils/dates';
import { formatDecimal, isPositiveDecimal } from '../../utils/decimal';

export function ReceiveOrderModal({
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
      setFormError(
        parsed.error.issues.map((issue) => issue.message).join('; ') || 'Goods receipt is invalid',
      );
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
            Keep quantities blank for lines that are not part of this delivery. Selecting a warehouse for an
            item-linked line posts a matching inventory receipt through the Inventory contract in the same
            transaction.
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
                      {!line.itemId ? (
                        <Text size="xs" c="orange">
                          No linked item (no stock posting)
                        </Text>
                      ) : null}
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
            <Button variant="subtle" onClick={onClose}>
              Cancel
            </Button>
            <Button loading={pending} onClick={() => void submit()}>
              Post goods receipt
            </Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}

export function CancelOrderModal({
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
      title={
        order ? `Cancel purchase order ${order.fiscalYear}-${order.orderNumber}` : 'Cancel purchase order'
      }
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
            <Button variant="subtle" onClick={onClose}>
              Keep order
            </Button>
            <Button color="red" loading={pending} onClick={() => void submit()}>
              Cancel order
            </Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}
