import { readLines } from './orderImport';
import { downloadCsv } from '../../utils/csv';
import { useState } from 'react';
import { Alert, Button, Card, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import {
  createSalesOrderRequestSchema,
  type CreateSalesOrderRequest,
  type Customer,
  type Item,
} from '@erp/contracts';
import { today } from '../../utils/dates';

interface SalesLineDraft {
  itemId: string;
  description: string;
  quantity: string;
  unitPrice: string;
}

function emptySalesLine(): SalesLineDraft {
  return { itemId: '', description: '', quantity: '1', unitPrice: '0' };
}

export function CreateSalesOrderForm({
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
    setLines((current) =>
      current.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)),
    );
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
        <Group>
          <Button
            size="xs"
            variant="default"
            onClick={() =>
              downloadCsv('order-lines', [
                ['SKU', 'Description', 'Quantity', 'Unit price'],
                ...lines.map((l) => [
                  items.find((item) => item.id === l.itemId)?.sku ?? '',
                  l.description,
                  l.quantity,
                  l.unitPrice,
                ]),
              ])
            }
          >
            Export lines CSV
          </Button>
          <label>
            Import lines · CSV / XLSX
            <input
              type="file"
              accept=".csv,.xlsx"
              disabled={pending}
              onChange={async (e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (!file) return;
                try {
                  const imported = await readLines(file, items);
                  if (
                    window.confirm(
                      'Replace draft lines with ' + imported.length + ' imported lines for review?',
                    )
                  ) {
                    setLines(imported);
                    setFormError(undefined);
                  }
                } catch (error) {
                  setFormError(error instanceof Error ? error.message : 'Import failed');
                }
              }}
            />
          </label>
        </Group>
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
        <Button loading={pending} onClick={() => void submit()}>
          Create sales order
        </Button>
        <Text size="sm" c="dimmed">
          Totals are rounded to 6 decimals and stored as decimal strings.
        </Text>
      </div>
    </Stack>
  );
}
