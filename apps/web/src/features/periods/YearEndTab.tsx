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
  Textarea,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TenantRole, YearCommand, YearReport } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';

function Balances({ title, rows, empty }: { title: string; rows: YearReport['opening']; empty: string }) {
  return (
    <Card withBorder>
      <Title order={3} mb="sm">
        {title}
      </Title>
      {rows.length === 0 ? (
        <Text size="sm" c="dimmed">
          {empty}
        </Text>
      ) : (
        <Table.ScrollContainer minWidth={380}>
          <Table highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Account</Table.Th>
                <Table.Th ta="right">Debit</Table.Th>
                <Table.Th ta="right">Credit</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((row) => (
                <Table.Tr key={row.code}>
                  <Table.Td>
                    {row.code} · {row.name}
                  </Table.Td>
                  {[row.debit, row.credit].map((value, i) => (
                    <Table.Td key={i} ta="right" className="numeric-cell">
                      {/^0(\.0+)?$/.test(value) ? '—' : value}
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Card>
  );
}

export function YearEndTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const cache = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const periods = useQuery({
    queryKey: ['periods', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/periods');
      if (error) throw error;
      return data;
    },
  });
  const years = [...new Set(periods.data?.map((p) => p.fiscalYear))].sort((a, b) => b - a);
  const year = selected ? Number(selected) : (years.find((y) => y <= new Date().getFullYear()) ?? years[0]);
  const report = useQuery({
    queryKey: ['year-end', tenantId, year],
    enabled: year !== undefined,
    queryFn: async () => {
      const { data, error } = await api.GET('/year-end', { params: { query: { year: year! } } });
      if (error) throw error;
      return data;
    },
  });
  const [review, setReview] = useState<{ doc: YearReport; key: string }>();
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const submit = useMutation({
    mutationFn: async ({ body, key }: { body: YearCommand; key: string }) => {
      const { data, error } = await api.POST('/year-end', {
        params: { header: { 'Idempotency-Key': key } },
        body,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data, { body }) => {
      setReview(undefined);
      notifications.show({
        color: 'green',
        title: body.action === 'close' ? 'Year closed' : 'Year reopened',
        message: data.journalId
          ? 'Journal posted and period updated.'
          : 'Period updated. No journal was needed.',
      });
      await cache.invalidateQueries();
    },
  });
  const doc = report.data;
  const action = review?.doc.closeId ? 'reopen' : 'close';
  const stale = review?.doc.version !== doc?.version;
  return (
    <Stack>
      <Group align="end" justify="space-between">
        <Select
          label="Fiscal year"
          allowDeselect={false}
          value={year?.toString() ?? null}
          data={years.map(String)}
          onChange={setSelected}
        />
        <Button
          variant="light"
          loading={report.isFetching || periods.isFetching}
          onClick={() => {
            void periods.refetch();
            if (year) void report.refetch();
          }}
        >
          Refresh
        </Button>
      </Group>
      {periods.error || report.error ? (
        <Alert color="red">{errorMessage(periods.error ?? report.error)}</Alert>
      ) : null}
      {periods.data?.length === 0 && <Text>Create a fiscal year under Finance → Periods.</Text>}
      {report.isLoading && <Text>Checking balances…</Text>}
      {doc && (
        <>
          <Card withBorder>
            <Group justify="space-between">
              <div>
                <Group gap="sm">
                  <Title order={3}>FY {doc.year}</Title>
                  <Badge color={doc.closeId ? 'blue' : doc.issues.length ? 'orange' : 'teal'}>
                    {doc.closeId ? 'Closed' : doc.issues.length ? 'Review needed' : 'Ready to close'}
                  </Badge>
                </Group>
                <Text size="sm" c="dimmed">
                  {doc.start} – {doc.end}
                </Text>
              </div>
              <div>
                <Text size="xs" c="dimmed">
                  Net income · {doc.currency}
                </Text>
                <Title order={3} className="numeric-cell">
                  {doc.net}
                </Title>
              </div>
              {role === 'tenant_admin' && (
                <Button
                  color={doc.closeId ? 'orange' : 'blue'}
                  disabled={!!doc.issues.length || report.isFetching || !!report.error || submit.isPending}
                  onClick={() => {
                    submit.reset();
                    setReason('');
                    setChecked(false);
                    setReview({ doc, key: crypto.randomUUID() });
                  }}
                >
                  {doc.closeId ? 'Reopen year' : 'Review and close'}
                </Button>
              )}
            </Group>
          </Card>
          {doc.issues.length > 0 && (
            <Alert color="orange" title={doc.closeId ? 'Before reopening' : 'Before closing'}>
              {doc.issues.map((issue) => (
                <div key={issue}>{issue}</div>
              ))}
            </Alert>
          )}
          <Text size="sm">
            {doc.closeId ? 'At close' : 'At cutoff'} · {doc.unmatched} unmatched cash or bank lines.{' '}
            {doc.closeId ? '' : 'Review timing differences in Banking & Treasury. '}Balances carry forward
            through the ledger without a second posting.
          </Text>
          <SimpleGrid cols={{ base: 1, lg: 2 }}>
            <Balances
              title={doc.closeId ? 'Closing journal' : 'Proposed closing journal'}
              rows={doc.lines}
              empty="No revenue or expense balances to close."
            />
            <Balances
              title={'Opening balances · ' + doc.next}
              rows={doc.opening}
              empty="No nonzero balances to carry forward."
            />
          </SimpleGrid>
          {doc.history.length > 0 && (
            <Card withBorder>
              <Title order={3} mb="sm">
                Closing history
              </Title>
              {doc.history.map((h) => (
                <Stack key={h.closedAt} gap={4} mb="sm">
                  <Text size="sm" fw={600}>
                    Closed {new Date(h.closedAt).toLocaleString()} · {doc.currency} {h.net}
                  </Text>
                  <Text size="sm">{h.reason}</Text>
                  {h.journalId && (
                    <Text size="xs" c="dimmed">
                      Journal {h.journalId}
                    </Text>
                  )}
                  {h.reopenedAt && (
                    <>
                      <Text size="sm">
                        Reopened {new Date(h.reopenedAt).toLocaleString()} · {h.reopenReason}
                      </Text>
                      {h.reversalId && (
                        <Text size="xs" c="dimmed">
                          Reversal {h.reversalId}
                        </Text>
                      )}
                    </>
                  )}
                </Stack>
              ))}
            </Card>
          )}
        </>
      )}
      <Modal
        opened={!!review}
        onClose={() => {
          if (!submit.isPending) setReview(undefined);
        }}
        title={action === 'close' ? 'Confirm year-end closing' : 'Confirm reopening'}
      >
        {review && (
          <Stack>
            <Text fw={600}>
              FY {review.doc.year} · Net income {review.doc.currency} {review.doc.net}
            </Text>
            <Text size="sm">
              {action === 'close'
                ? 'This locks the final period and transfers net income or loss to retained earnings (3000).'
                : 'This reopens the final period and reverses any closing journal. Review the revised opening balances before closing again.'}
            </Text>
            <Textarea
              label="Reason"
              required
              minLength={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.currentTarget.value)}
            />
            <Checkbox
              checked={checked}
              onChange={(e) => setChecked(e.currentTarget.checked)}
              label="I reviewed the balances and outstanding items."
            />
            {submit.error || stale ? (
              <Alert color="red">
                {stale ? 'Balances changed. Review the latest preview.' : errorMessage(submit.error)}
              </Alert>
            ) : null}
            <Button
              loading={submit.isPending}
              disabled={!checked || stale || reason.trim().length < 3 || !!report.error}
              onClick={() =>
                submit.mutate({
                  body: { year: review.doc.year, action, reason: reason.trim(), version: review.doc.version },
                  key: review.key,
                })
              }
            >
              {action === 'close' ? 'Close' : 'Reopen'} FY {review.doc.year}
            </Button>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
