import { useState } from 'react';
import { Alert, Button, Group, Modal, Select, Stack, Text, TextInput, Title } from '@mantine/core';
import {
  cancelInvoiceRequestSchema,
  createCustomerReceiptRequestSchema,
  createInvoiceRequestSchema,
  type Account,
  type Invoice,
  type Shipment,
  type CreateInvoiceRequest,
  type CreateCustomerReceiptRequest,
} from '@erp/contracts';
import { TaxPicker, useTaxDetail } from '../taxes/TaxPicker';
import { today } from '../../utils/dates';
import { formatDecimal } from '../../utils/decimal';
export function CreateInvoiceForm({
  tenantId,
  shipments,
  pending,
  onSubmit,
}: {
  tenantId: string;
  shipments: Shipment[];
  pending: boolean;
  onSubmit: (input: CreateInvoiceRequest) => Promise<void>;
}) {
  const detail = useTaxDetail();
  const [taxCodeId, setTaxCodeId] = useState<string | null>(null);
  const [shipmentId, setShipmentId] = useState('');
  const [businessDate, setBusinessDate] = useState(today);
  const [dueDate, setDueDate] = useState('');
  const [formError, setFormError] = useState<string>();

  const shipmentOptions = shipments.map((shipment) => ({
    value: shipment.id,
    label: `${shipment.fiscalYear}-${shipment.shipmentNumber} — ${shipment.businessDate} · ${formatDecimal(shipment.billableTotal ?? '0')} net`,
  }));

  const submit = async () => {
    setFormError(undefined);
    if (!shipments.some((s) => s.id === shipmentId)) {
      setFormError('Choose a shipment to invoice');
      return;
    }
    let taxFields;
    try {
      taxFields = detail.fields();
    } catch {
      setFormError('Enter valid GST state codes.');
      return;
    }
    const parsed = createInvoiceRequestSchema.safeParse({
      shipmentId,
      businessDate,
      dueDate: dueDate.trim() ? dueDate : null,
      taxCodeId,
      ...taxFields,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.map((issue) => issue.message).join('; ') || 'Invoice is invalid');
      return;
    }
    try {
      await onSubmit(parsed.data);
      setShipmentId('');
      detail.reset();
      setTaxCodeId(null);
      setDueDate('');
    } catch {
      // Notification already shown by the mutation.
    }
  };

  return (
    <Stack gap="xs">
      <Title order={4}>Invoice a shipment</Title>
      <Text size="xs" c="dimmed">
        Due date defaults to the customer payment terms. Revenue uses account 4000.
      </Text>
      <div className="form-grid">
        <Select
          label="Shipment"
          placeholder="Select shipment"
          data={shipmentOptions}
          value={shipmentId || null}
          onChange={(value) => {
            detail.reset();
            setShipmentId(value ?? '');
          }}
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
      <TaxPicker
        detail={detail}
        tenantId={tenantId}
        date={businessDate}
        value={taxCodeId}
        onChange={setTaxCodeId}
        lines={(shipments.find((s) => s.id === shipmentId)?.lines ?? []).map((l) => ({
          id: l.id,
          description: l.description,
          quantity: l.billableQuantity ?? l.quantity,
          price: l.unitPrice,
        }))}
      />
      {shipments.length === 0 ? (
        <Alert color="yellow">No billable shipments on this page. Check shipment filters and pages.</Alert>
      ) : null}
      {formError ? <Alert color="red">{formError}</Alert> : null}
      <div className="button-row">
        <Button size="xs" loading={pending} onClick={() => void submit()}>
          Post invoice
        </Button>
      </div>
    </Stack>
  );
}

export function CreateCustomerReceiptForm({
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
    if (!invoices.some((i) => i.id === invoiceId)) {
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
      setFormError(
        parsed.error.issues.map((issue) => issue.message).join('; ') || 'Customer receipt is invalid',
      );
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
      <Text size="xs" c="dimmed">
        Partial payments are allowed; overpayment is rejected by the server.
      </Text>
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
        <Button size="xs" loading={pending} onClick={() => void submit()}>
          Post receipt
        </Button>
      </div>
    </Stack>
  );
}

export function CancelInvoiceModal({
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
            Cancelling posts a reversing journal and marks the invoice cancelled. Invoices with customer
            receipts cannot be cancelled.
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
            <Button variant="subtle" onClick={onClose}>
              Keep invoice
            </Button>
            <Button color="red" loading={pending} onClick={() => void submit()}>
              Cancel invoice
            </Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}
