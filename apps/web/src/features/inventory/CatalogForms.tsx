import { useState } from 'react';
import { Alert, Button, Stack, TextInput } from '@mantine/core';
import {
  createItemRequestSchema,
  createWarehouseRequestSchema,
  type CreateItemRequest,
  type CreateWarehouseRequest,
} from '@erp/contracts';

export function CreateWarehouseForm({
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
        <Button size="xs" loading={pending} onClick={() => void submit()}>
          Add warehouse
        </Button>
      </div>
    </Stack>
  );
}

export function CreateItemForm({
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
        <Button size="xs" loading={pending} onClick={() => void submit()}>
          Add item
        </Button>
      </div>
    </Stack>
  );
}
