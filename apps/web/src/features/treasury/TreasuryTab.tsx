import { useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconArrowsExchange, IconFileImport, IconPlus } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { bankRequest, type BankCommand, type BankWorkspace, type TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { display } from '../taxes/preview';
import { type Report, type Line, type Dialog, label } from './treasuryModel';
import { TreasuryAction } from './TreasuryAction';

function Amount({ value }: { value: string }) {
  return <span className="numeric-cell">{display(value)}</span>;
}

export function TreasuryTab({
  tenantId,
  role,
  active,
}: {
  tenantId: string;
  role: TenantRole;
  active: boolean;
}) {
  const cache = useQueryClient();
  const [account, setAccount] = useState('');
  const [statement, setStatement] = useState('');
  const [offset, setOffset] = useState(0);
  const [dialog, setDialog] = useState<Dialog>();
  const [item, setItem] = useState<Line>();
  const [failure, setFailure] = useState('');
  const [filter, setFilter] = useState('');
  const request = useRef({ key: '', body: '' });
  const editable = role !== 'auditor';
  const query = useQuery({
    queryKey: ['treasury', tenantId, account, statement, offset],
    enabled: active,
    queryFn: async () => {
      const { data, error } = await api.GET('/treasury', {
        params: {
          query: {
            ...(account ? { accountId: account } : {}),
            ...(statement ? { statementId: statement } : {}),
            offset,
          },
        },
      });
      if (error) throw error;
      return data;
    },
  });
  const save = useMutation({
    mutationFn: async (command: BankCommand) => {
      const checked = bankRequest.safeParse({ command });
      if (!checked.success)
        throw Error(checked.error.issues.map((issue) => issue.message).join('; ') || 'Check the form.');
      const body = JSON.stringify(checked.data);
      if (request.current.body !== body) request.current = { key: crypto.randomUUID(), body };
      const { data, error } = await api.POST('/treasury', {
        params: { header: { 'Idempotency-Key': request.current.key } },
        body: checked.data,
      });
      if (error) throw error;
      return data;
    },
    onError: (e) => setFailure(errorMessage(e)),
    onSuccess: async (result, cmd) => {
      request.current = { key: '', body: '' };
      setDialog(undefined);
      setFailure('');
      if (cmd.kind === 'account' || cmd.kind === 'discard' || cmd.kind === 'import') {
        setAccount(result.accountId);
        setStatement(cmd.kind === 'import' ? (result.statementId ?? '') : '');
        setOffset(0);
        setFilter('');
      }
      notifications.show({
        color: 'teal',
        message:
          cmd.kind === 'import' || cmd.kind === 'auto'
            ? result.autoMatched + ' automatic matches'
            : result.journalId
              ? 'Journal posted'
              : 'Treasury updated',
      });
      await cache.invalidateQueries({
        predicate: (q) =>
          [
            'treasury',
            'accounts',
            'trial-balance',
            'journals',
            'profit-and-loss',
            'balance-sheet',
            'audit-events',
            'audit-integrity',
          ].includes(String(q.queryKey[0])),
      });
    },
  });
  const open = (name: Dialog, row?: Line) => {
    setDialog(name);
    setItem(row);
    setFailure('');
  };
  const data: BankWorkspace | undefined = query.data;
  if (query.error)
    return (
      <Alert color="red">
        {errorMessage(query.error)}
        <Button
          variant="subtle"
          onClick={() => {
            setAccount('');
            setStatement('');
            void query.refetch();
          }}
        >
          Reload accounts
        </Button>
      </Alert>
    );
  if (!data) return <Text>Loading accounts…</Text>;
  const selected = data.accounts.find((a) => a.id === account) ?? data.accounts[0];
  if (!selected) return <Alert>No active cash or bank account found.</Alert>;
  const accountId = selected.id;
  const current = data.statements.find((s) => s.id === statement) ?? data.statements[0];
  const report = data.report;
  const draft = current && !current.finalizedAt && editable;
  const scope = { accountId, statementId: current?.id ?? '' };
  const unmatched = report?.rows.filter((r) => !r.lineId).length ?? 0;
  const busy = save.isPending || query.isFetching;
  const lines = report?.openLines.filter((l) =>
    ((l.reference ?? '') + ' ' + l.description + ' ' + l.journal)
      .toLowerCase()
      .includes(filter.toLowerCase()),
  );
  return (
    <Stack gap="lg">
      <Card>
        <Group justify="space-between" align="flex-end">
          <Select
            searchable
            label="Cash or bank account"
            value={accountId}
            data={data.accounts.map((a) => ({ value: a.id, label: label(a) }))}
            allowDeselect={false}
            onChange={(v) => {
              setAccount(v ?? '');
              setStatement('');
              setOffset(0);
              setFilter('');
              setFailure('');
            }}
          />
          <div>
            <Text size="xs" c="dimmed">
              Ledger balance · {data.currency}
            </Text>
            <Title order={3}>
              <Amount value={selected.balance} />
            </Title>
          </div>
          <Group gap="xs">
            {role === 'tenant_admin' && (
              <Button variant="default" leftSection={<IconPlus size={16} />} onClick={() => open('account')}>
                Add account
              </Button>
            )}
            {editable && (
              <Button
                variant="light"
                leftSection={<IconArrowsExchange size={18} />}
                onClick={() => open('transfer')}
              >
                Record transfer
              </Button>
            )}
            {editable && !data.statements.some((s) => !s.finalizedAt) && (
              <Button leftSection={<IconFileImport size={17} />} onClick={() => open('import')}>
                Import statement
              </Button>
            )}
          </Group>
        </Group>
      </Card>
      {!dialog && failure && <Alert color="red">{failure}</Alert>}
      <Card>
        <Stack>
          <Group justify="space-between">
            <Title order={3}>Bank reconciliation</Title>
            {current && (
              <Group>
                <Badge color={current.finalizedAt ? 'teal' : 'orange'}>
                  {current.finalizedAt ? 'Finalized' : 'Draft'}
                </Badge>
                <Select
                  aria-label="Statement history"
                  w={260}
                  allowDeselect={false}
                  value={current.id}
                  onChange={(v) => {
                    setStatement(v ?? '');
                    setFilter('');
                    setFailure('');
                  }}
                  data={data.statements.map((s) => ({ value: s.id, label: s.from + ' – ' + s.to }))}
                />
              </Group>
            )}
          </Group>
          {!current || !report ? (
            <Text c="dimmed" size="sm">
              No statement yet. Import a bank statement to compare its transactions with the ledger.
            </Text>
          ) : (
            <>
              <Text c="dimmed" size="sm">
                Opening balance {display(current.opening)} {data.currency} · {unmatched} unmatched
                {current.finalizedAt ? ' · Finalized ' + new Date(current.finalizedAt).toLocaleString() : ''}
              </Text>
              <SimpleGrid cols={{ base: 2, lg: 5 }}>
                {Object.entries({
                  'Closing statement': current.closing,
                  'Uncleared (net)': report.outstanding,
                  'Adjusted bank': report.adjustedBalance,
                  'Book at cutoff': report.bookBalance,
                  Difference: report.difference,
                }).map(([key, value]) => (
                  <div key={key}>
                    <Text size="xs" c="dimmed">
                      {key}
                    </Text>
                    <Text
                      fw={650}
                      c={key === 'Difference' ? (Number(value) === 0 ? 'teal' : 'orange') : 'inherit'}
                    >
                      <Amount value={value} />
                    </Text>
                  </div>
                ))}
              </SimpleGrid>
              {draft && (
                <Group gap="xs">
                  <Button
                    size="xs"
                    variant="light"
                    disabled={busy || !unmatched}
                    onClick={() => save.mutate({ kind: 'auto', ...scope })}
                  >
                    Auto-match
                  </Button>
                  <Button
                    size="xs"
                    disabled={busy || !!unmatched || Number(report.difference) !== 0}
                    onClick={() => open('finalize')}
                  >
                    Finalize
                  </Button>
                  <Button
                    size="xs"
                    color="red"
                    variant="subtle"
                    disabled={busy || report.rows.some((r) => r.lineId)}
                    onClick={() => open('discard')}
                  >
                    Discard unmatched draft
                  </Button>
                </Group>
              )}
              <Table.ScrollContainer minWidth={720} maxHeight={430}>
                <Table stickyHeader highlightOnHover>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Date</Table.Th>
                      <Table.Th>Reference</Table.Th>
                      <Table.Th ta="right">Amount</Table.Th>
                      <Table.Th>Journal</Table.Th>
                      <Table.Th>Status</Table.Th>
                      {draft && <Table.Th>Action</Table.Th>}
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {report.rows.map((r) => (
                      <Table.Tr key={r.id}>
                        <Table.Td>{r.date}</Table.Td>
                        <Table.Td>{r.reference}</Table.Td>
                        <Table.Td ta="right">
                          <Amount value={r.amount} />
                        </Table.Td>
                        <Table.Td>{r.journal ?? '—'}</Table.Td>
                        <Table.Td>
                          <Badge color={r.method ? 'teal' : 'orange'}>{r.method ?? 'Open'}</Badge>
                        </Table.Td>
                        {draft && (
                          <Table.Td>
                            {!r.lineId ? (
                              <Group gap={4}>
                                <Button
                                  size="compact-xs"
                                  variant="light"
                                  disabled={busy}
                                  onClick={() => open('match', r)}
                                >
                                  Match
                                </Button>
                                <Button
                                  size="compact-xs"
                                  variant="subtle"
                                  disabled={busy}
                                  onClick={() => open(r.amount.startsWith('-') ? 'fee' : 'interest', r)}
                                >
                                  {r.amount.startsWith('-') ? 'Post fee' : 'Post interest'}
                                </Button>
                              </Group>
                            ) : ['manual', 'auto'].includes(r.method ?? '') ? (
                              <Button
                                variant="subtle"
                                size="compact-xs"
                                disabled={busy}
                                onClick={() => save.mutate({ kind: 'unmatch', ...scope, itemId: r.id })}
                              >
                                Undo match
                              </Button>
                            ) : (
                              'Posted'
                            )}
                          </Table.Td>
                        )}
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
              <Group justify="space-between">
                <Title order={4}>Outstanding ledger lines ({report.openLines.length})</Title>
                <TextInput
                  aria-label="Search outstanding entries"
                  placeholder="Search cheque or reference"
                  value={filter}
                  onChange={(e) => setFilter(e.currentTarget.value)}
                />
              </Group>
              {lines && lines.length ? (
                <Ledger rows={lines} />
              ) : (
                <Text size="sm" c="dimmed">
                  No outstanding entries for this view.
                </Text>
              )}
            </>
          )}
        </Stack>
      </Card>
      <Card>
        <Stack>
          <Group justify="space-between">
            <Title order={3}>Cash and bank ledger</Title>
            <Button size="xs" variant="light" loading={query.isFetching} onClick={() => void query.refetch()}>
              Refresh
            </Button>
          </Group>
          {data.count ? (
            <Ledger rows={data.ledger} />
          ) : (
            <Text c="dimmed" size="sm">
              No journals for this account yet.
            </Text>
          )}
          {data.count > 50 && (
            <Group justify="flex-end">
              <Button size="xs" variant="default" disabled={!offset} onClick={() => setOffset(offset - 50)}>
                Previous
              </Button>
              <Text size="sm">
                {offset + 1}–{offset + data.ledger.length} of {data.count}
              </Text>
              <Button
                size="xs"
                variant="default"
                disabled={offset + 50 >= data.count}
                onClick={() => setOffset(offset + 50)}
              >
                Next
              </Button>
            </Group>
          )}
        </Stack>
      </Card>
      {dialog && (
        <TreasuryAction
          key={dialog}
          name={dialog}
          data={data}
          account={selected}
          statementId={scope.statementId}
          item={item}
          failure={failure}
          busy={busy}
          close={() => {
            if (!busy) {
              setDialog(undefined);
              setFailure('');
            }
          }}
          submit={(cmd) => save.mutate(cmd)}
        />
      )}
    </Stack>
  );
}

function Ledger({ rows }: { rows: Report['openLines'] }) {
  return (
    <Table.ScrollContainer minWidth={680} maxHeight={390}>
      <Table highlightOnHover stickyHeader>
        <Table.Thead>
          <Table.Tr>
            {['Date', 'Journal', 'Reference', 'Description', 'Movement', 'Matched'].map((h) => (
              <Table.Th key={h} ta={h === 'Movement' ? 'right' : 'left'}>
                {h}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r) => (
            <Table.Tr key={r.id}>
              <Table.Td>{r.date}</Table.Td>
              <Table.Td>{r.journal}</Table.Td>
              <Table.Td>{r.reference ?? '—'}</Table.Td>
              <Table.Td>{r.description}</Table.Td>
              <Table.Td ta="right">
                <Amount value={r.amount} />
              </Table.Td>
              <Table.Td>{'matched' in r && r.matched ? 'Yes' : 'No'}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
