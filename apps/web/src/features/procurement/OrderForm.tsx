import { useState } from 'react';
import { Alert, Button, Card, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import {
  createPurchaseOrderRequestSchema,
  type CreatePurchaseOrderRequest,
  type Item,
  type Supplier,
} from '@erp/contracts';
import { today } from '../../utils/dates';

interface PurchaseLineDraft {
  itemId: string;
  description: string;
  quantity: string;
  unitPrice: string;
}

function emptyPurchaseLine(): PurchaseLineDraft {
  return { itemId: '', description: '', quantity: '1', unitPrice: '0' };
}

export function CreatePurchaseOrderForm({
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
    setLines((current) =>
      current.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)),
    );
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
      setFormError(
        parsed.error.issues.map((issue) => issue.message).join('; ') || 'Purchase order is invalid',
      );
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
        <Button loading={pending} onClick={() => void submit()}>
          Create purchase order
        </Button>
        <Text size="sm" c="dimmed">
          Totals are rounded to 6 decimals and stored as decimal strings.
        </Text>
      </div>
    </Stack>
  );
}
