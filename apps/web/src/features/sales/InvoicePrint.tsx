import { useState } from 'react';
import { Button, Alert, Modal } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type { Invoice, Customer } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { formatDecimal as money } from '../../utils/decimal';
import './invoice.css';

export function InvoicePrint({
  invoice: i,
  customer: c,
  tenantId,
}: {
  invoice: Invoice;
  customer: Customer;
  tenantId: string;
}) {
  const [open, setOpen] = useState(false);
  const seller = useQuery({
    queryKey: ['tenant-profile', tenantId],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await api.GET('/tenant');
      if (error) throw error;
      return data;
    },
  });
  const p = seller.data;
  return (
    <>
      <Button variant="subtle" size="compact-xs" onClick={() => setOpen(true)}>
        Print / PDF
      </Button>
      <Modal
        opened={open}
        onClose={() => setOpen(false)}
        size="xl"
        title="Invoice copy · current contact details"
      >
        {seller.error && <Alert color="red">{errorMessage(seller.error)}</Alert>}
        {p && (
          <>
            <article className="invoice-copy">
              <header>
                <div>
                  <h2>{p.legalName || p.name}</h2>
                  {[p.addressLine1, p.addressLine2, p.city, p.state, p.postalCode].filter(Boolean).join(', ')}
                  <div>{p.taxId}</div>
                </div>
                <div>
                  <h2>
                    Invoice {i.fiscalYear}-{i.invoiceNumber}
                  </h2>
                  {i.businessDate} · Due {i.dueDate}
                  <div>{i.status.toUpperCase()}</div>
                </div>
              </header>
              <p>
                Bill to <strong>{c.name}</strong>
                <br />
                {[c.addressLine1, c.addressLine2, c.city, c.state, c.postalCode].filter(Boolean).join(', ')}
                <br />
                {c.taxId}
              </p>
              <table>
                <thead>
                  <tr>
                    {['Description', 'Qty', 'Unit price', 'Rate', 'Tax', 'Net'].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {i.lines.map((l) => (
                    <tr key={l.id}>
                      <td>{l.description}</td>
                      <td>{money(l.quantity)}</td>
                      <td>{money(l.unitPrice)}</td>
                      <td>{l.taxRate ? money(l.taxRate) + '%' : '—'}</td>
                      <td>{money(l.taxAmount)}</td>
                      <td>{money(l.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <footer>
                <p>
                  Subtotal {money(i.subtotalAmount ?? i.totalAmount)} · Tax {money(i.taxAmount)}
                </p>
                <h3>
                  Total {i.currency} {money(i.totalAmount)}
                </h3>
                <p>
                  Paid {money(i.amountPaid)} · Credited {money(i.amountAdjusted)} · Outstanding{' '}
                  {money(i.amountOutstanding)}
                </p>
              </footer>
              <small>Account copy · {i.id}</small>
            </article>
            <Button onClick={() => window.print()}>Print or save PDF</Button>
          </>
        )}
      </Modal>
    </>
  );
}
