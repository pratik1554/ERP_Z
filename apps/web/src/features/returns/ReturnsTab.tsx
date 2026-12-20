import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Modal,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdjustmentSource, CreateAdjustment, TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';

const labels = {
  purchase_return: 'Purchase return',
  sales_return: 'Sales return',
  supplier_debit: 'Supplier debit note',
  customer_credit: 'Customer credit note',
};
const format = (n: string) => (n.includes('.') ? n.replace(/0+$/, '').replace(/\.$/, '') : n);
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const limit = 15;
function Pager({ page, count, change }: { page: number; count: number; change: (page: number) => void }) {
  if (page === 0 && count < limit) return null;
  return (
    <Group justify="flex-end" mt="sm">
      <Button variant="subtle" size="xs" disabled={!page} onClick={() => change(page - 1)}>
        Previous
      </Button>
      <Text size="sm">Page {page + 1}</Text>
      <Button variant="subtle" size="xs" disabled={count < limit} onClick={() => change(page + 1)}>
        Next
      </Button>
    </Group>
  );
}

export function ReturnsTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const cache = useQueryClient();
  const [side, setSide] = useState<'purchase' | 'sales'>('purchase');
  const [mode, setMode] = useState<'return' | 'note'>('return');
  const [page, setPage] = useState(0);
  const [historyPage, setHistoryPage] = useState(0);
  const [selected, setSelected] = useState<AdjustmentSource>();
  const [key, setKey] = useState('');
  const [date, setDate] = useState(today);
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const sales = side === 'sales';
  const physical = mode === 'return';
  const kind = physical
    ? sales
      ? 'sales_return'
      : 'purchase_return'
    : sales
      ? 'customer_credit'
      : 'supplier_debit';
  const write = role === 'tenant_admin' || role === 'accountant';
  const sources = useQuery({
    queryKey: ['adjustment-sources', tenantId, side, mode, page],
    queryFn: async () => {
      const { data, error } = await api.GET('/adjustments/sources', {
        params: { query: { side, mode, limit, offset: page * limit } },
      });
      if (error) throw error;
      return data;
    },
  });
  const history = useQuery({
    queryKey: ['adjustment-history', tenantId, side, historyPage],
    queryFn: async () => {
      const { data, error } = await api.GET('/adjustments', {
        params: { query: { side, limit, offset: historyPage * limit } },
      });
      if (error) throw error;
      return data;
    },
  });
  const post = useMutation({
    mutationFn: async (body: CreateAdjustment) => {
      const { data, error } = await api.POST('/adjustments', {
        params: { header: { 'Idempotency-Key': key } },
        body,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async ({ document, note }) => {
      setSelected(undefined);
      setHistoryPage(0);
      notifications.show({
        color: 'green',
        title: labels[document.kind] + ' posted',
        message:
          document.fiscalYear +
          '-' +
          document.number +
          (note ? ' · ' + labels[note.kind] + ' ' + format(note.amount) : ''),
      });
      await Promise.all(
        [
          'adjustment-sources',
          'tax-report',
          'adjustment-history',
          'inventory-balances',
          'inventory-entries',
          'ap-unbilled',
          'ap-invoices',
          'ap-aging',
          'sales-shipments',
          'sales-invoices',
          'sales-ar-aging',
          'journals',
          'profit-and-loss',
          'balance-sheet',
          'trial-balance',
          'audit-events',
        ].map((q) => cache.invalidateQueries({ queryKey: [q] })),
      );
    },
  });
  const open = (s: AdjustmentSource) => {
    post.reset();
    setSelected(s);
    setKey(crypto.randomUUID());
    setDate(today() < s.earliest ? s.earliest : today());
    setReason('');
    setValue('');
  };
  return (
    <Stack>
      <Card withBorder shadow="xs">
        <Group justify="space-between">
          <Title order={3}>Returns &amp; notes</Title>
          <SegmentedControl
            data={[
              { label: 'Purchases', value: 'purchase' },
              { label: 'Sales', value: 'sales' },
            ]}
            value={side}
            onChange={(v) => {
              setSide(v === 'sales' ? 'sales' : 'purchase');
              setPage(0);
              setHistoryPage(0);
            }}
          />
        </Group>
        <Group mt="md" justify="space-between">
          <SegmentedControl
            value={mode}
            data={[
              { label: 'Return goods', value: 'return' },
              { label: sales ? 'Customer credit note' : 'Supplier debit note', value: 'note' },
            ]}
            onChange={(v) => {
              setMode(v === 'return' ? 'return' : 'note');
              setPage(0);
            }}
          />
          <Button
            variant="subtle"
            loading={sources.isFetching}
            onClick={() => {
              void sources.refetch();
              void history.refetch();
            }}
          >
            Refresh
          </Button>
        </Group>
        <Text c="dimmed" size="sm" my="sm">
          {physical
            ? 'Choose an item line. A billed return also creates a note for the remaining eligible value. Unbilled returns reduce the next invoice.'
            : 'Choose a billed line for a price adjustment or service allowance. Stock quantities stay unchanged.'}
        </Text>
        {sources.error && <Alert color="red">{errorMessage(sources.error)}</Alert>}
        <Table.ScrollContainer minWidth={760}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                {[
                  sales ? 'Shipment' : 'Receipt',
                  sales ? 'Customer' : 'Supplier',
                  'Line',
                  'Invoice',
                  'Unit price',
                  physical ? 'Returnable qty' : 'Available amount',
                ].map((h) => (
                  <Table.Th key={h}>{h}</Table.Th>
                ))}
                {write && <Table.Th>Action</Table.Th>}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {sources.data?.map((s) => (
                <Table.Tr key={s.sourceLineId}>
                  <Table.Td>
                    {s.fiscalYear}-{s.sourceNumber}
                  </Table.Td>
                  <Table.Td>{s.party}</Table.Td>
                  <Table.Td>
                    {s.lineNumber} · {s.description}
                  </Table.Td>
                  <Table.Td>{s.invoiceLabel ?? 'Unbilled'}</Table.Td>
                  <Table.Td>{format(s.price)}</Table.Td>
                  <Table.Td fw={600}>{format(physical ? s.remaining : (s.adjustable ?? '0'))}</Table.Td>
                  {write && (
                    <Table.Td>
                      <Button size="xs" variant="light" onClick={() => open(s)}>
                        {physical ? 'Return' : 'Issue note'}
                      </Button>
                    </Table.Td>
                  )}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {sources.isLoading ? (
          <Text>Loading…</Text>
        ) : (
          sources.data?.length === 0 && <Text c="dimmed">No eligible lines on this page.</Text>
        )}
        <Pager page={page} count={sources.data?.length ?? 0} change={setPage} />
      </Card>
      <Card withBorder shadow="xs">
        <Title order={3} mb="sm">
          Posted {sales ? 'sales returns and credit notes' : 'purchase returns and debit notes'}
        </Title>
        {history.error && <Alert color="red">{errorMessage(history.error)}</Alert>}
        <Table.ScrollContainer minWidth={860}>
          <Table striped>
            <Table.Thead>
              <Table.Tr>
                {[
                  'Document',
                  'Source / line',
                  'Reason',
                  'Quantity',
                  'Stock value',
                  'Net amount',
                  'Tax',
                  'Applied',
                  'Refund due',
                ].map((h) => (
                  <Table.Th key={h}>{h}</Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {history.data?.map((d) => (
                <Table.Tr key={d.id}>
                  <Table.Td>
                    <Badge variant="light" color={d.quantity ? 'blue' : 'teal'}>
                      {labels[d.kind]}
                    </Badge>
                    <Text size="sm">
                      {d.fiscalYear}-{d.number} · {d.businessDate}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" fw={500}>
                      {d.party}
                    </Text>
                    <Text size="xs">
                      {d.sourceLabel} · {d.description}
                    </Text>
                    {d.invoiceLabel && (
                      <Text size="xs" c="dimmed">
                        Invoice {d.invoiceLabel}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td>{d.reason}</Table.Td>
                  <Table.Td>{d.quantity ? format(d.quantity) : '—'}</Table.Td>
                  <Table.Td>{d.stockEntryId ? format(d.stockValue) : '—'}</Table.Td>
                  <Table.Td>{format(d.amount)}</Table.Td>
                  <Table.Td>{d.quantity ? '—' : format(d.taxAmount)}</Table.Td>
                  <Table.Td>{d.quantity ? '—' : format(d.applied)}</Table.Td>
                  <Table.Td>{d.quantity ? '—' : format(d.refundDue)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {history.data?.length === 0 && <Text c="dimmed">No posted documents on this page.</Text>}
        <Pager page={historyPage} count={history.data?.length ?? 0} change={setHistoryPage} />
      </Card>
      <Modal
        opened={!!selected}
        title={labels[kind]}
        centered
        onClose={() => {
          if (!post.isPending) setSelected(undefined);
        }}
      >
        {selected && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              post.mutate({
                kind,
                sourceLineId: selected.sourceLineId,
                invoiceId: selected.invoiceId,
                businessDate: date,
                quantity: physical ? value.trim() : null,
                amount: physical ? null : value.trim(),
                reason: reason.trim(),
              });
            }}
          >
            <Stack>
              <div>
                <Text fw={600}>{selected.party}</Text>
                <Text size="sm">
                  {selected.fiscalYear}-{selected.sourceNumber} · {selected.description}
                </Text>
              </div>
              <TextInput
                required
                label="Posting date"
                type="date"
                min={selected.earliest}
                value={date}
                onChange={(e) => setDate(e.currentTarget.value)}
              />
              <TextInput
                required
                label={physical ? 'Quantity returned' : 'Note amount before tax'}
                inputMode="decimal"
                description={
                  'Maximum ' + format(physical ? selected.remaining : (selected.adjustable ?? '0'))
                }
                value={value}
                onChange={(e) => setValue(e.currentTarget.value)}
              />
              <Textarea
                required
                minLength={3}
                maxLength={500}
                label="Reason"
                value={reason}
                onChange={(e) => setReason(e.currentTarget.value)}
              />
              {physical && (
                <Text size="sm">
                  {selected.warehouseId
                    ? sales
                      ? 'Stock returns to the original warehouse at shipment cost.'
                      : 'Stock leaves the original warehouse at its current average cost.'
                    : 'This line has no warehouse movement.'}
                </Text>
              )}
              {selected.invoiceId && (
                <Text size="sm">
                  Invoice {selected.invoiceLabel} can be adjusted up to {format(selected.adjustable ?? '0')} before tax.
                  {selected.taxCode && <> The original {selected.taxCode} rate of {selected.taxRate}% applies.</>}
                  Any excess over its balance is recorded as a refund due. No cash moves.
                </Text>
              )}
              {post.error && <Alert color="red">{errorMessage(post.error)}</Alert>}
              <Button type="submit" loading={post.isPending}>
                {physical ? 'Post return' : 'Post note'}
              </Button>
            </Stack>
          </form>
        )}
      </Modal>
    </Stack>
  );
}
