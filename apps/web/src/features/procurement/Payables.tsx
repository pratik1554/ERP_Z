import { useState } from 'react';
import { Checkbox, Alert, Badge, Button, Card, Group, Modal, Select, Stack, Table, Tabs, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GoodsReceipt, Supplier, SupplierInvoice } from '@erp/contracts';
import { TaxPicker, useTaxDetail } from '../taxes/TaxPicker';
import { api, errorMessage } from '../../api/client';

type Action = { kind: 'bill'; receipt: GoodsReceipt } | { kind: 'pay' | 'cancel'; invoice: SupplierInvoice };
const limit = 20;
const money = (s: string) => s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function Payables({ tenantId, suppliers, canWrite }: {
  tenantId: string; suppliers: Supplier[]; canWrite: boolean;
}) {
  const cache = useQueryClient();
  const [asOf, setAsOf] = useState(today);
  const [page, setPage] = useState(0);
  const [search,setSearch]=useState('');
  const [openOnly,setOpenOnly]=useState(false);
  const [tab, setTab] = useState('invoices');
  const [action, setAction] = useState<Action>();
  const [key, setKey] = useState('');
  const [date, setDate] = useState(today);
  const [reference, setReference] = useState('');
  const detail = useTaxDetail();
  const [taxCodeId,setTaxCodeId] = useState<string|null>(null);
  const [due, setDue] = useState('');
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState('');
  const supplier = (id?: string) => suppliers.find((s) => s.id === id)?.name ?? id ?? '—';
  const offset = page * limit;
  const receipts = useQuery({
    queryKey: ['ap-unbilled', tenantId, offset], enabled: tab === 'unbilled',
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/goods-receipts', { params: { query: { limit, offset, unbilled: 'yes' } } });
      if (error) throw error;
      return data;
    },
  });
  const invoices = useQuery({
    queryKey: ['ap-invoices', tenantId, offset,search,openOnly], enabled: tab === 'invoices',
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/invoices', { params: { query: { limit, offset, search, outstanding:openOnly?'yes':'no' } } });
      if (error) throw error;
      return data;
    },
  });
  const payments = useQuery({
    queryKey: ['ap-payments', tenantId, offset], enabled: tab === 'payments',
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/supplier-payments', { params: { query: { limit, offset } } });
      if (error) throw error;
      return data;
    },
  });
  const aging = useQuery({
    queryKey: ['ap-aging', tenantId, asOf], enabled: Boolean(asOf),
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/ap-aging', { params: { query: { asOf } } });
      if (error) throw error;
      return data;
    },
  });
  const accounts = useQuery({
    queryKey: ['accounts', tenantId], enabled: canWrite,
    queryFn: async () => {
      const { data, error } = await api.GET('/accounts');
      if (error) throw error;
      return data;
    },
  });
  const active = tab === 'invoices' ? invoices : tab === 'payments' ? payments : receipts;
  const post = useMutation({
    mutationFn: async (target: Action) => {
      const params = { header: { 'Idempotency-Key': key } };
      if (target.kind === 'bill') {
        const { error } = await api.POST('/procurement/invoices', { params, body: {
          receiptId: target.receipt.id, supplierReference: reference.trim(), businessDate: date, dueDate: due || null, taxCodeId, ...detail.fields(),
        } });
        if (error) throw error;
      } else if (target.kind === 'pay') {
        const { error } = await api.POST('/procurement/supplier-payments', { params, body: {
          invoiceId: target.invoice.id, businessDate: date, accountId: account, amount: amount.trim(), reference: reference.trim() || null,
        } });
        if (error) throw error;
      } else {
        const { error } = await api.POST('/procurement/invoices/{id}/cancel', {
          params: { path: { id: target.invoice.id } }, body: { businessDate: date, reason: reference.trim() },
        });
        if (error) throw error;
      }
    },
    onSuccess: async (_, target) => {
      setAction(undefined);
      setTab('invoices');
      setPage(0);
      notifications.show({ color: 'green', message: target.kind === 'bill' ? 'Supplier invoice posted' :
        target.kind === 'pay' ? 'Payment recorded' : 'Invoice reversed' });
      await Promise.all(['tax-report','adjustment-sources','ap-unbilled','ap-invoices','ap-payments','ap-aging','journals','trial-balance',
        'profit-and-loss','balance-sheet','audit-events'].map((name) => cache.invalidateQueries({ queryKey: [name] })));
    },
  });
  const open = (target: Action) => {
    post.reset();
    setAction(target);
    setKey(crypto.randomUUID());
    setReference('');
    setDue('');
    detail.reset(); setTaxCodeId(null);
    setAccount('');
    const source = target.kind === 'bill' ? target.receipt : target.invoice;
    setDate(today() < source.businessDate ? source.businessDate : today());
    setAmount(target.kind === 'pay' ? target.invoice.amountOutstanding : '');
  };
  const title = action?.kind === 'bill' ? 'Post supplier invoice' : action?.kind === 'pay' ? 'Record payment' : 'Reverse invoice';
  const headings = tab === 'unbilled' ? ['Receipt','Date','Supplier','Amount'] :
    tab === 'payments' ? ['Payment','Date','Supplier','Invoice','Reference','Amount'] :
    ['Invoice','Supplier','Due','Status','Total','Paid','Outstanding'];
  return <Stack>
    <Card withBorder shadow="xs">
      <Group justify="space-between">
        <Title order={3}>Accounts payable</Title>
        <Button variant="subtle" loading={active.isFetching} onClick={() => void active.refetch()}>Refresh</Button>
      </Group>
      <Tabs value={tab} onChange={(value) => { setTab(value ?? 'invoices'); setPage(0); }}>
        <Tabs.List>
          <Tabs.Tab value="unbilled">Unbilled receipts</Tabs.Tab>
          <Tabs.Tab value="invoices">Supplier invoices</Tabs.Tab>
          <Tabs.Tab value="payments">Payments</Tabs.Tab>
        </Tabs.List>
      </Tabs>
      {tab==='invoices' && <Group align="end" my="sm">
        <TextInput label="Invoice, reference or supplier" type="search" maxLength={100}
          value={search} onChange={e=>{setSearch(e.currentTarget.value);setPage(0);}}/>
        <Checkbox label="Outstanding supplier invoices" checked={openOnly}
          onChange={e=>{setOpenOnly(e.currentTarget.checked);setPage(0);}}/>
      </Group>}
      {active.error && <Alert color="red">{errorMessage(active.error)}</Alert>}
      <Table.ScrollContainer minWidth={760}>
        <Table striped highlightOnHover>
          <Table.Thead><Table.Tr>{headings.map((h) => <Table.Th key={h}>{h}</Table.Th>)}
            {canWrite && tab !== 'payments' && <Table.Th>Actions</Table.Th>}
          </Table.Tr></Table.Thead>
          <Table.Tbody>
            {tab === 'unbilled' && receipts.data?.map((r) => <Table.Tr key={r.id}>
              <Table.Td>{r.fiscalYear}-{r.receiptNumber}</Table.Td><Table.Td>{r.businessDate}</Table.Td>
              <Table.Td>{supplier(r.supplierId)}</Table.Td><Table.Td>{money(r.receiptTotal ?? '0')}</Table.Td>
              {canWrite && <Table.Td><Button size="xs" disabled={!/[1-9]/.test(r.receiptTotal ?? '')}
                onClick={() => open({ kind: 'bill', receipt: r })}>Invoice</Button></Table.Td>}
            </Table.Tr>)}
            {tab === 'invoices' && invoices.data?.map((i) => {
              const unpaid = i.status === 'posted' && /[1-9]/.test(i.amountOutstanding);
              return <Table.Tr key={i.id}>
                <Table.Td><Text fw={600} size="sm">{i.supplierReference}</Text>
                  <Text size="xs" c="dimmed">{i.fiscalYear}-{i.invoiceNumber} · {i.businessDate}</Text></Table.Td>
                <Table.Td>{supplier(i.supplierId)}</Table.Td><Table.Td>{i.dueDate}</Table.Td>
                <Table.Td><Badge variant="light" color={i.status === 'cancelled' ? 'gray' : unpaid ? 'orange' : 'green'}>
                  {i.status === 'cancelled' ? 'Cancelled' : unpaid ? 'Open' : /[1-9]/.test(i.amountAdjusted) ? 'Settled' : 'Paid'}</Badge></Table.Td>
                <Table.Td>{money(i.totalAmount)} {i.currency}
                  {i.taxCode && <Text size="xs" c="dimmed">{i.taxCode} {i.taxRate}% · Tax {money(i.taxAmount)}</Text>}
                </Table.Td>
                <Table.Td>{money(i.amountPaid)}</Table.Td><Table.Td>{money(i.amountOutstanding)}
                  {/[1-9]/.test(i.amountAdjusted) && <Text size="xs">Debited {money(i.amountAdjusted)}</Text>}
                  {/[1-9]/.test(i.refundDue) && <Text size="xs" c="orange">Refund due {money(i.refundDue)}</Text>}
                </Table.Td>
                {canWrite && <Table.Td>{unpaid && <Group gap="xs">
                  <Button size="xs" onClick={() => open({ kind: 'pay', invoice: i })}>Pay</Button>
                  {!/[1-9]/.test(i.amountPaid) && !/[1-9]/.test(i.amountAdjusted) && <Button variant="subtle" color="red" size="xs"
                    onClick={() => open({ kind: 'cancel', invoice: i })}>Reverse</Button>}
                </Group>}</Table.Td>}
              </Table.Tr>;
            })}
            {tab === 'payments' && payments.data?.map((p) => <Table.Tr key={p.id}>
              <Table.Td>{p.fiscalYear}-{p.paymentNumber}</Table.Td><Table.Td>{p.businessDate}</Table.Td>
              <Table.Td>{supplier(p.supplierId)}</Table.Td><Table.Td title={p.invoiceId}>{p.supplierReference}</Table.Td>
              <Table.Td>{p.reference ?? '—'}</Table.Td><Table.Td>{money(p.amount)}</Table.Td>
            </Table.Tr>)}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {active.isLoading ? <Text>Loading…</Text> : active.data?.length === 0 && <Text c="dimmed">No records on this page.</Text>}
      <Group justify="flex-end" mt="xs">
        <Button variant="subtle" size="xs" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button>
        <Text size="sm">Page {page + 1}</Text>
        <Button variant="subtle" size="xs" disabled={active.data?.length !== limit} onClick={() => setPage(page + 1)}>Next</Button>
      </Group>
    </Card>
    <Card withBorder shadow="xs">
      <Group justify="space-between">
        <Title order={3}>Payables aging</Title>
        <TextInput type="date" label="As of" value={asOf} onChange={(e) => setAsOf(e.currentTarget.value)} />
      </Group>
      {aging.error && <Alert color="red">{errorMessage(aging.error)}</Alert>}
      <Table.ScrollContainer minWidth={700}>
        <Table striped>
          <Table.Thead><Table.Tr>{['Supplier','Current','1–30 days','31–60','61–90','Over 90','Total due'].map((h) =>
            <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>{aging.data?.map((a) => <Table.Tr key={a.supplierId}>
            <Table.Td>{a.supplierCode} · {a.supplierName}</Table.Td>
            {[a.currentAmount,a.days1to30Amount,a.days31to60Amount,a.days61to90Amount,a.over90Amount,a.totalOutstanding]
              .map((n, i) => <Table.Td key={i} className="numeric-cell">{money(n)}</Table.Td>)}
          </Table.Tr>)}</Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {!asOf ? <Text>Select a reporting date.</Text> : aging.isLoading ? <Text>Loading…</Text> :
        aging.data?.length === 0 && <Text c="dimmed">No outstanding payables on this date.</Text>}
    </Card>
    <Modal opened={!!action} onClose={() => { if (!post.isPending) setAction(undefined); }} title={title} centered>
      {action && <form onSubmit={(event) => { event.preventDefault(); post.mutate(action); }}>
        <Stack>
          {action.kind === 'bill' ? <>
            <Text fw={600}>{supplier(action.receipt.supplierId)} · Receipt {action.receipt.fiscalYear}-{action.receipt.receiptNumber}</Text>
            {action.receipt.lines.map((l) => <Text size="sm" key={l.id}>{l.description} · {money(l.quantity)} × {money(l.unitCost)}
              {l.warehouseId ? ' · 2100' : ' · 5100'}</Text>)}
            <TaxPicker detail={detail} tenantId={tenantId} date={date} value={taxCodeId} onChange={setTaxCodeId}
              lines={action.receipt.lines.map(line => ({id:line.id,description:line.description,quantity:line.quantity,price:line.unitCost}))} />
            <Text size="sm" c="dimmed">Warehouse items clear 2100. Other purchases post to 5100.</Text>
          </> : <Text fw={600}>{supplier(action.invoice.supplierId)} · {action.invoice.supplierReference} ·
            {' '}{money(action.invoice.amountOutstanding)} {action.invoice.currency} outstanding</Text>}
          <TextInput required type="date" label="Posting date" value={date}
            min={action.kind === 'bill' ? action.receipt.businessDate : action.invoice.businessDate}
            onChange={(e) => setDate(e.currentTarget.value)} />
          {action.kind === 'bill' && <TextInput label="Due date" description="Leave blank to use supplier terms"
            type="date" min={date} value={due} onChange={(e) => setDue(e.currentTarget.value)} />}
          {action.kind === 'pay' && <>
            {accounts.error && <Alert color="red">{errorMessage(accounts.error)}</Alert>}
            <Select required label="Cash or bank" value={account || null} onChange={(v) => setAccount(v ?? '')}
              data={(accounts.data ?? []).filter((a) => a.isActive && a.type === 'asset' && /^10\d{2}$/.test(a.code))
                .map((a) => ({ value: a.id, label: a.code + ' · ' + a.name }))} />
            <TextInput required inputMode="decimal" label="Amount paid" value={amount} onChange={(e) => setAmount(e.currentTarget.value)} />
            <Text size="xs" c="dimmed">Records a payment in the ledger. No bank transfer will be sent.</Text>
          </>}
          <TextInput required={action.kind !== 'pay'} minLength={action.kind === 'cancel' ? 3 : 1}
            maxLength={action.kind === 'cancel' ? 500 : 100} value={reference} onChange={(e) => setReference(e.currentTarget.value)}
            label={action.kind === 'bill' ? 'Supplier invoice number' : action.kind === 'pay' ? 'Payment reference' : 'Reason for reversal'} />
          {post.error && <Alert color="red">{errorMessage(post.error)}</Alert>}
          <Button type="submit" loading={post.isPending} disabled={action.kind === 'pay' && !account}
            color={action.kind === 'cancel' ? 'red' : 'blue'}>{title}</Button>
        </Stack>
      </form>}
    </Modal>
  </Stack>;
}
