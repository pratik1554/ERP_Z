import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { rateInputSchema, type TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { today } from '../../utils/dates';
import { usePostingKey } from '../../utils/idempotency';
import { formatDecimal } from '../../utils/decimal';

export function RatePanel({
  tenantId,
  role,
  currency,
  onChange,
}: {
  tenantId: string;
  role: TenantRole;
  currency: string;
  onChange: (value: string) => void;
}) {
  const cache = useQueryClient();
  const key = usePostingKey();
  const [target, setTarget] = useState('');
  const [date, setDate] = useState(today);
  const [rate, setRate] = useState('');
  const [source, setSource] = useState('');
  const [show, setShow] = useState(false);
  const book = useQuery({
    queryKey: ['report-rates', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/reports/rates');
      if (error) throw error;
      return data;
    },
  });
  const base = book.data?.baseCurrency;
  const rates = book.data?.rates ?? [];
  const currencies = Array.from(new Set(rates.map((r) => r.currency))).sort();
  const save = useMutation({
    mutationFn: async () => {
      const body = rateInputSchema.parse({ currency: target, effectiveFrom: date, rate, source });
      const { data, error } = await api.POST('/reports/rates', {
        params: { header: { 'Idempotency-Key': key.current() } },
        body,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      key.rotate();
      setRate('');
      await Promise.all(
        ['report-rates', 'profit-and-loss', 'balance-sheet', 'audit-events'].map((name) =>
          cache.invalidateQueries({ queryKey: [name, tenantId] }),
        ),
      );
      onChange(data.currency);
    },
  });
  const valid = rateInputSchema.safeParse({ currency: target, effectiveFrom: date, rate, source }).success;
  const revision = rates.some((r) => r.currency === target && r.effectiveFrom === date);
  return (
    <Card withBorder>
      <Stack gap="sm">
        <Group justify="space-between" align="end">
          <div>
            <Title order={3}>Reporting currency</Title>
            <Text size="sm" c="dimmed">
              Income uses posting dates. Balances use the closing date. Journals stay in{' '}
              {base ?? 'the base currency'}.
            </Text>
          </div>
          {base && (
            <Select
              aria-label="Reporting currency"
              allowDeselect={false}
              value={currency || base}
              data={[base, ...currencies]}
              onChange={(v) => onChange(v === base ? '' : (v ?? ''))}
            />
          )}
          <Button variant="light" onClick={() => setShow(!show)}>
            {show ? 'Hide rates' : 'Exchange rates'}
          </Button>
        </Group>
        {book.error && <Alert color="red">{errorMessage(book.error)}</Alert>}
        {show && base && (
          <>
            {role === 'tenant_admin' && (
              <>
                <Group align="end">
                  <Select
                    searchable
                    label="Target currency"
                    placeholder="Choose currency"
                    value={target || null}
                    data={Intl.supportedValuesOf('currency').filter((c) => c !== base)}
                    onChange={(v) => setTarget(v ?? '')}
                  />
                  <TextInput
                    label="Effective from"
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.currentTarget.value)}
                  />
                  <TextInput
                    label={(target || 'Target units') + ' per 1 ' + base}
                    inputMode="decimal"
                    value={rate}
                    onChange={(e) => setRate(e.currentTarget.value)}
                    placeholder="Up to 8 decimals"
                  />
                  <TextInput
                    label="Rate source"
                    maxLength={160}
                    value={source}
                    onChange={(e) => setSource(e.currentTarget.value)}
                  />
                  <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate()}>
                    {revision ? 'Save revision' : 'Save rate'}
                  </Button>
                </Group>
                {revision && (
                  <Alert color="yellow">
                    This revision will replace the rate for that date in future report runs. Earlier versions
                    remain in history.
                  </Alert>
                )}
                {save.error && <Alert color="red">{errorMessage(save.error)}</Alert>}
              </>
            )}
            {!rates.length ? (
              <Text size="sm">No exchange rates recorded.</Text>
            ) : (
              <Table.ScrollContainer minWidth={600} maxHeight={260}>
                <Table stickyHeader>
                  <Table.Thead>
                    <Table.Tr>
                      {['Effective', 'Pair', 'Rate', 'Source', 'Recorded (UTC)'].map((h) => (
                        <Table.Th key={h}>{h}</Table.Th>
                      ))}
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rates.map((r) => (
                      <Table.Tr key={r.id}>
                        <Table.Td>{r.effectiveFrom}</Table.Td>
                        <Table.Td>
                          <Badge variant="light">
                            {r.baseCurrency} → {r.currency}
                          </Badge>
                        </Table.Td>
                        <Table.Td>{formatDecimal(r.rate)}</Table.Td>
                        <Table.Td>{r.source}</Table.Td>
                        <Table.Td>{r.recordedAt.slice(0, 19).replace('T', ' ')}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </>
        )}
      </Stack>
    </Card>
  );
}
