import { InvoicePrint } from './InvoicePrint';
import { RegisterControls } from './RegisterControls';
import { Alert, Badge, Button, Card, Divider, Group, Table, Text, Title } from '@mantine/core';

import { CreateInvoiceForm, CreateCustomerReceiptForm } from './BillingForms';
import { errorMessage } from '../../api/client';
import { formatDecimal, isPositiveDecimal } from '../../utils/decimal';
import { type useSalesWorkspace } from './useSalesWorkspace';

export function BillingRegister({
  canWrite,
  setCancelInvoiceTarget,
  receiptInvoiceId,
  setReceiptInvoiceId,
  invoicesRegister,
  invoicesQuery,
  receiptsRegister,
  receiptsQuery,
  createInvoiceMutation,
  createReceiptMutation,
  shipments,
  invoices,
  receipts,
  accounts,
  invoiceById,
  customerById,
  tenantId,
}: ReturnType<typeof useSalesWorkspace>['billing']) {
  return (
    <Card withBorder shadow="xs">
      <Group justify="space-between">
        <div>
          <Title order={3}>Invoices and customer receipts</Title>
          <Text size="sm" c="dimmed">
            Invoicing a shipment posts debit receivables / credit revenue. Receipts post debit cash or bank /
            credit receivables.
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
      <RegisterControls
        label="Invoice number or customer"
        register={invoicesRegister}
        count={invoices.length}
        openLabel="Outstanding only"
      />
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
                    <Text size="sm" fw={600}>
                      {invoice.fiscalYear}-{invoice.invoiceNumber}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {invoice.businessDate}
                    </Text>
                    {customer && <InvoicePrint invoice={invoice} customer={customer} tenantId={tenantId} />}
                  </Table.Td>
                  <Table.Td>
                    {customer ? `${customer.code} — ${customer.name}` : invoice.customerId.slice(0, 8)}
                  </Table.Td>
                  <Table.Td>{invoice.dueDate}</Table.Td>
                  <Table.Td>
                    <Badge color={invoice.status === 'posted' ? 'green' : 'red'} variant="light">
                      {invoice.status}
                    </Badge>
                  </Table.Td>
                  <Table.Td className="numeric-cell">
                    {formatDecimal(invoice.totalAmount)} {invoice.currency}
                    {invoice.taxCode && (
                      <Text size="xs" c="dimmed">
                        {invoice.taxCode} {invoice.taxRate}% · Tax {formatDecimal(invoice.taxAmount)}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td className="numeric-cell">{formatDecimal(invoice.amountPaid)}</Table.Td>
                  <Table.Td className="numeric-cell">
                    {formatDecimal(invoice.amountOutstanding)}
                    {isPositiveDecimal(invoice.amountAdjusted) && (
                      <Text size="xs">Credited {formatDecimal(invoice.amountAdjusted)}</Text>
                    )}
                    {isPositiveDecimal(invoice.refundDue) && (
                      <Text size="xs" c="orange">
                        Refund due {formatDecimal(invoice.refundDue)}
                      </Text>
                    )}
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
                        {invoice.status === 'posted' &&
                        !isPositiveDecimal(invoice.amountPaid) &&
                        !isPositiveDecimal(invoice.amountAdjusted) ? (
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
        <Text c="dimmed">No invoices on this page. Check the search and filters.</Text>
      )}
      <Divider my="sm" />
      <Title order={4}>Customer receipts</Title>
      <RegisterControls
        label="Receipt number"
        register={receiptsRegister}
        count={receipts.length}
        openLabel=""
      />
      {receiptsQuery.error && <Alert color="red">{errorMessage(receiptsQuery.error)}</Alert>}
      {receipts.length > 0 ? (
        <>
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
                    <Table.Td>
                      {receipt.fiscalYear}-{receipt.receiptNumber}
                    </Table.Td>
                    <Table.Td>{receipt.businessDate}</Table.Td>
                    <Table.Td>
                      {invoice
                        ? `${invoice.fiscalYear}-${invoice.invoiceNumber}`
                        : receipt.invoiceId.slice(0, 8)}
                    </Table.Td>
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
            <CreateInvoiceForm
              tenantId={tenantId}
              key={tenantId}
              shipments={shipments.filter(
                (shipment) => !shipment.billed && isPositiveDecimal(shipment.billableTotal ?? '0'),
              )}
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
              accounts={accounts.filter(
                (account) =>
                  account.isActive &&
                  account.type === 'asset' &&
                  !['1150', '1200', '1300'].includes(account.code),
              )}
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
  );
}
