import { useState } from 'react';
import { Alert, Button, Stack, TextInput } from '@mantine/core';
import { createCustomerRequestSchema, type CreateCustomerRequest } from '@erp/contracts';

export function CreateCustomerForm({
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
        <Button size="xs" loading={pending} onClick={() => void submit()}>
          Add customer
        </Button>
      </div>
    </Stack>
  );
}
