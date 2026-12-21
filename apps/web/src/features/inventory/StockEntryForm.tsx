import { useState } from 'react';
import { Alert, Button, Card, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import {
  createStockEntryRequestSchema,
  type CreateStockEntryRequest,
  type Item,
  type StockEntryType,
  type Warehouse,
} from '@erp/contracts';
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

export function StockEntryForm({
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
    setLines((current) =>
      current.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)),
    );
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
              <Text size="xs" fw={600}>
                Line {index + 1}
              </Text>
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
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => setLines((current) => [...current, newLine()])}
            >
              Add line
            </Button>
          </Group>
        ) : null}
      </Stack>

      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button loading={pending} onClick={() => void submit()}>
          Post stock entry
        </Button>
        <Text size="sm" c="dimmed">
          Posted entries are immutable and audited with an outbox event.
        </Text>
      </div>
    </Stack>
  );
}
