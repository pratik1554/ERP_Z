import { downloadCsv } from '../../utils/csv';
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { display } from './preview';
import { useTaxRates } from './TaxPicker';

function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
const sourceLabels = {
  purchase_invoice: 'Supplier invoice',
  sales_invoice: 'Sales invoice',
  supplier_debit: 'Supplier debit',
  customer_credit: 'Customer credit',
};
const limit = 25;

export function TaxesTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const cache = useQueryClient();
  const rates = useTaxRates(tenantId);
  const [from, setFrom] = useState(() => today().slice(0, 7) + '-01');
  const [to, setTo] = useState(today);
  const [page, setPage] = useState(0);
  const [opened, setOpened] = useState(false);
  const [codeId, setCodeId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState('');
  const [replace, setReplace] = useState(false);
  const [key, setKey] = useState('');
  const valid = Boolean(from && to && from <= to);
  const report = useQuery({
    queryKey: ['tax-report', tenantId, from, to, page],
    enabled: valid,
    queryFn: async () => {
      const { data, error } = await api.GET('/taxes/report', {
        params: { query: { from, to, limit, offset: page * limit } },
      });
      if (error) throw error;
      return data;
    },
  });
  const exporter=useMutation({
    mutationFn:async()=>{
      const rows:Parameters<typeof downloadCsv>[1]=[['Date','Direction','Type','Reference','Party','Code','Rate','Base','Tax','Supplier state','Place of supply','CGST','SGST','IGST','Reversal of','Ledger ID']];
      const seen=new Set<string>();
      let count:number|undefined;
      do {
        const {data:batch,error}=await api.GET('/taxes/report',{params:{query:{from,to,limit:100,offset:seen.size}}});
        if(error) throw error;
        count??=batch.count;
        if(count!==batch.count || (!batch.entries.length && count>seen.size)) throw Error('Register changed. Retry export.');
        for(const e of batch.entries){
          if(seen.has(e.id)) throw Error('Register changed. Retry export.');
          seen.add(e.id);
          rows.push([e.businessDate,e.direction,e.sourceType,e.sourceLabel,e.party,e.taxCode,e.taxRate,e.taxableAmount,e.taxAmount,e.supplierState,e.placeOfSupply,e.cgst,e.sgst,e.igst,e.reversalOf,e.id]);
        }
      } while(seen.size<count);
      downloadCsv('tax-register-'+from+'-'+to,rows);
    },
  });
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/taxes/rates', {
        params: { header: { 'Idempotency-Key': key } },
        body: {
          taxCodeId: codeId,
          code: codeId ? null : code.trim(),
          name: codeId ? null : name.trim(),
          rate: rate.trim(),
          effectiveFrom: start,
          effectiveTo: end || null,
          supersede: replace,
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (row) => {
      setOpened(false);
      notifications.show({
        color: 'green',
        message: row.code + ' · ' + display(row.rate) + '% effective ' + row.effectiveFrom,
      });
      await Promise.all(['tax-rates', 'audit-events'].map((k) => cache.invalidateQueries({ queryKey: [k] })));
    },
  });
  function open() {
    save.reset();
    setKey(crypto.randomUUID());
    setCodeId(null);
    setCode('');
    setName('');
    setRate('');
    setStart(today());
    setEnd('');
    setReplace(false);
    setOpened(true);
  }
  const data = report.data;
  const list = rates.data ?? [];
  const codes = [
    ...new Map(
      list.map((r) => [r.taxCodeId, { value: r.taxCodeId, label: r.code + ' · ' + r.name }]),
    ).values(),
  ];
  const openRate = list.find((r) => r.taxCodeId === codeId && !r.effectiveTo);
  const matches =
    data &&
    display(data.inputTax) === display(data.inputLedger) &&
    display(data.outputTax) === display(data.outputLedger);
  return (
    <Stack>
      <Card withBorder shadow="xs">
        <Group justify="space-between" mb="md">
          <div>
            <Title order={3}>Tax register</Title>
            <Text size="sm" c="dimmed">
              By posting date, including notes and reversals
            </Text>
          </div>
          <Group align="end">
            <TextInput
              label="From"
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.currentTarget.value);
                setPage(0);
              }}
            />
            <TextInput
              label="Through"
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.currentTarget.value);
                setPage(0);
              }}
            />
            <Button
              variant="light"
              disabled={!valid}
              loading={report.isFetching}
              onClick={() => void report.refetch()}
            >
              Refresh
            </Button>
          </Group>
        </Group>
        <Button variant="light" my="sm" disabled={!valid} loading={exporter.isPending}
          onClick={()=>exporter.mutate()}>Export tax register CSV</Button>
        {exporter.error && <Alert color="red">{errorMessage(exporter.error)}</Alert>}
        {!valid && <Alert color="yellow">Choose a valid date range.</Alert>}
        {report.error && <Alert color="red">{errorMessage(report.error)}</Alert>}
        {report.isLoading && <Text>Loading tax register…</Text>}
        {data && (
          <>
            <SimpleGrid cols={{ base: 1, sm: 3 }} mb="md">
              {[
                ['Input tax · 1300', data.inputTax],
                ['Output tax · 2300', data.outputTax],
                ['Net tax · output less input', data.netTax],
              ].map(([label, n]) => (
                <Card key={label} withBorder>
                  <Text c="dimmed" size="sm">
                    {label}
                  </Text>
                  <Text fw={700} size="xl">
                    {data.currency} {display(n!)}
                  </Text>
                </Card>
              ))}
            </SimpleGrid>
            <Group mb="sm">
              <Badge variant="light" color={matches ? 'teal' : 'orange'}>
                {matches ? 'Matches general ledger' : 'Review differences'}
              </Badge>
              <Text size="sm" c="dimmed">
                Ledger movement · 1300 debit {display(data.inputLedger)} · 2300 credit{' '}
                {display(data.outputLedger)}
              </Text>
            </Group>
            <Table.ScrollContainer minWidth={820}>
              <Table striped highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    {['Date', 'Source', 'Party', 'Direction', 'Code / rate', 'Taxable', 'Tax'].map((h) => (
                      <Table.Th key={h}>{h}</Table.Th>
                    ))}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.entries.map((e) => (
                    <Table.Tr key={e.id}>
                      <Table.Td>{e.businessDate}</Table.Td>
                      <Table.Td title={'Journal ' + e.journalEntryId}>
                        {sourceLabels[e.sourceType]} {e.sourceLabel}
                        {e.reversalOf && (
                          <Badge ml="xs" color="gray">
                            Reversal
                          </Badge>
                        )}
                      </Table.Td>
                      <Table.Td>{e.party}</Table.Td>
                      <Table.Td>
                        <Badge variant="light" color={e.direction === 'input' ? 'teal' : 'blue'}>
                          {e.direction}
                        </Badge>
                      </Table.Td>
                      <Table.Td>
                        {e.taxCode} · {display(e.taxRate)}%
                        {e.placeOfSupply && <Text size="xs">{e.supplierState} → {e.placeOfSupply} · {e.supplierState===e.placeOfSupply
                          ? 'CGST '+e.cgst+' · SGST '+e.sgst : 'IGST '+e.igst}</Text>}
                      </Table.Td>
                      <Table.Td className="numeric-cell">{display(e.taxableAmount)}</Table.Td>
                      <Table.Td className="numeric-cell">{display(e.taxAmount)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {data.count === 0 ? (
              <Text c="dimmed" mt="sm">
                No tax postings in this period.
              </Text>
            ) : (
              <Group justify="flex-end" mt="sm">
                <Text size="sm">
                  {page * limit + 1}–{page * limit + data.entries.length} of {data.count}
                </Text>
                <Button size="xs" variant="subtle" disabled={!page} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <Button
                  size="xs"
                  variant="subtle"
                  disabled={(page + 1) * limit >= data.count}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </Button>
              </Group>
            )}
          </>
        )}
      </Card>
      <Card withBorder shadow="xs">
        <Group justify="space-between" mb="sm">
          <div>
            <Title order={3}>Tax codes and rates</Title>
            <Text size="sm" c="dimmed">
              Rates apply to purchases and sales. Start and end dates are inclusive.
            </Text>
          </div>
          {role === 'tenant_admin' && <Button onClick={open}>Add code or rate</Button>}
        </Group>
        {rates.error && <Alert color="red">{errorMessage(rates.error)}</Alert>}
        {rates.isLoading ? (
          <Text>Loading rates…</Text>
        ) : list.length === 0 ? (
          <Text c="dimmed">No rates configured. An administrator can add the first tax code.</Text>
        ) : (
          <Table.ScrollContainer minWidth={560}>
            <Table striped>
              <Table.Thead>
                <Table.Tr>
                  {['Code', 'Name', 'Rate', 'Effective from', 'Through'].map((h) => (
                    <Table.Th key={h}>{h}</Table.Th>
                  ))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {list.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td>{r.code}</Table.Td>
                    <Table.Td>{r.name}</Table.Td>
                    <Table.Td>{display(r.rate)}%</Table.Td>
                    <Table.Td>{r.effectiveFrom}</Table.Td>
                    <Table.Td>{r.effectiveTo ?? 'Open'}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Card>
      <Modal
        opened={opened}
        onClose={() => {
          if (!save.isPending) setOpened(false);
        }}
        title="Add code or rate"
        centered
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Stack>
            <Select
              label="Tax code"
              value={codeId ?? 'new'}
              data={[{ value: 'new', label: 'Create a new code' }, ...codes]}
              onChange={(v) => {
                setCodeId(v === 'new' ? null : v);
                setReplace(false);
              }}
              allowDeselect={false}
            />
            {!codeId && (
              <>
                <TextInput
                  required
                  label="Code"
                  maxLength={20}
                  pattern="[A-Za-z0-9_\-]+"
                  value={code}
                  onChange={(e) => setCode(e.currentTarget.value)}
                />
                <TextInput
                  required
                  label="Name"
                  maxLength={160}
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
              </>
            )}
            <TextInput
              label="Rate (%)"
              required
              inputMode="decimal"
              description="0 to 100, up to four decimal places"
              value={rate}
              onChange={(e) => setRate(e.currentTarget.value)}
            />
            <TextInput
              label="Effective from"
              type="date"
              required
              value={start}
              onChange={(e) => setStart(e.currentTarget.value)}
            />
            <TextInput
              label="Through (optional)"
              type="date"
              min={start}
              value={end}
              onChange={(e) => setEnd(e.currentTarget.value)}
            />
            {openRate && (
              <Checkbox
                checked={replace}
                onChange={(e) => setReplace(e.currentTarget.checked)}
                label={
                  'End the current ' + display(openRate.rate) + '% rate on the day before this rate starts'
                }
              />
            )}
            {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
            <Button type="submit" loading={save.isPending}>
              Save rate
            </Button>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}
