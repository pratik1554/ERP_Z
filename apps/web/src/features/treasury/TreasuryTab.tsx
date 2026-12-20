import { useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  FileInput,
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
import { IconArrowsExchange, IconFileImport, IconPlus } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { bankRequest, type BankCommand, type BankWorkspace, type TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { display } from '../taxes/preview';
import { readStatement, firstStatementDate, type Rows } from './statement';

type Report = NonNullable<BankWorkspace['report']>;
type Line = Report['rows'][number];
type Dialog = 'account' | 'transfer' | 'import' | 'match' | 'fee' | 'interest' | 'discard' | 'finalize';
const titles = {
  account: 'Add account',
  transfer: 'Record transfer',
  import: 'Import statement',
  match: 'Match ledger line',
  fee: 'Post bank charge',
  interest: 'Post interest income',
  discard: 'Discard draft',
  finalize: 'Finalize reconciliation',
};
const label = (a: BankWorkspace['accounts'][number]) => a.code + ' · ' + a.name;
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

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
      if (!checked.success) throw Error(checked.error.issues.map((issue) => issue.message).join('; ') || 'Check the form.');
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
        <Action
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

function Action({
  name,
  data,
  account,
  statementId,
  item,
  failure,
  busy,
  close,
  submit,
}: {
  name: Dialog;
  data: BankWorkspace;
  account: BankWorkspace['accounts'][number];
  statementId: string;
  item: Line | undefined;
  failure: string;
  busy: boolean;
  close: () => void;
  submit: (cmd: BankCommand) => void;
}) {
  const [rows, setRows] = useState<Rows>();
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState<string | null>(null);
  const last = data.statements[0];
  const accountId = account.id;
  const scope = { accountId, statementId };
  const candidates = data.report?.openLines.filter((l) => l.amount === item?.amount) ?? [];
  function send(form: HTMLFormElement) {
    const fields = new FormData(form);
    const field = (key: string) => String(fields.get(key) ?? '').trim();
    switch (name) {
      case 'account':
        return submit({ kind: name, code: field('code'), name: field('name') });
      case 'transfer':
        return submit({
          kind: name,
          accountId,
          toAccountId: choice ?? '',
          amount: field('amount'),
          reference: field('reference'),
          date: field('date'),
        });
      case 'import':
        if (rows)
          submit({
            kind: name,
            accountId,
            from: field('from'),
            to: field('to'),
            opening: field('opening'),
            closing: field('closing'),
            rows,
          });
        return;
      case 'finalize':
      case 'discard':
        return submit({ kind: name, ...scope });
      case 'match':
        if (item && choice) submit({ kind: name, ...scope, itemId: item.id, lineId: choice });
        return;
      case 'fee':
      case 'interest':
        if (item) submit({ kind: name, ...scope, itemId: item.id });
        return;
    }
  }
  return (
    <Modal opened onClose={close} title={titles[name]} size="lg" centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(e.currentTarget);
        }}
      >
        <Stack>
          {name !== 'account' && (
            <Text fw={600}>
              {label(account)} · {data.currency}
            </Text>
          )}
          {name === 'account' && (
            <>
              <TextInput
                required
                name="code"
                label="Ledger code"
                pattern="10[0-9]{2}"
                placeholder="1020"
                description="Choose an unused code from 1000 to 1099."
              />
              <TextInput
                required
                name="name"
                label="Account name"
                maxLength={100}
                placeholder="Payroll bank"
              />
            </>
          )}
          {name === 'transfer' && (
            <>
              <Alert>Records a journal only. No money will be sent to a bank.</Alert>
              <Select
                label="Transfer to"
                required
                value={choice}
                onChange={setChoice}
                data={data.accounts
                  .filter((a) => a.id !== accountId)
                  .map((a) => ({ value: a.id, label: label(a) }))}
              />
              <Group grow>
                <TextInput required label="Business date" type="date" name="date" defaultValue={today()} />
                <TextInput required label="Amount" name="amount" inputMode="decimal" />
              </Group>
              <TextInput required label="Unique reference" name="reference" maxLength={100} />
            </>
          )}
          {name === 'import' && (
            <>
              <Text size="sm">
                {last
                  ? 'Continue from the previous closing balance.'
                  : 'Opening must equal the ledger balance before the start date. Include earlier periods if cheques are still outstanding.'}
              </Text>
              <SimpleGrid cols={2}>
                <TextInput
                  required
                  type="date"
                  name="from"
                  label="From"
                  readOnly={!!last}
                  defaultValue={firstStatementDate(today(), last?.to)}
                />
                <TextInput
                  required
                  type="date"
                  name="to"
                  label="Through"
                  defaultValue={last && last.to >= today() ? firstStatementDate(today(), last.to) : today()}
                />
                <TextInput
                  required
                  label="Opening balance"
                  name="opening"
                  defaultValue={last?.closing ?? '0'}
                  readOnly={!!last}
                />
                <TextInput required label="Closing balance" name="closing" />
              </SimpleGrid>
              <FileInput
                label="Statement file"
                required
                disabled={parsing}
                accept=".csv,.xlsx"
                placeholder="Choose CSV or XLSX"
                description="First sheet, up to 1,000 rows. Use Date, Reference, Amount. Dates in YYYY-MM-DD. Deposits positive, withdrawals negative."
                onChange={async (f) => {
                  setRows(undefined);
                  setError('');
                  if (!f) return;
                  setParsing(true);
                  try {
                    setRows(await readStatement(f));
                  } catch (e) {
                    setError(errorMessage(e));
                  } finally {
                    setParsing(false);
                  }
                }}
              />
              {rows && (
                <>
                  <Text size="sm">
                    {rows.length} transactions · Only unique date and amount matches with compatible
                    references will be linked.
                  </Text>
                  <Table.ScrollContainer minWidth={320} maxHeight={160}>
                    <Table>
                      <Table.Tbody>
                        {rows.map((r, i) => (
                          <Table.Tr key={i}>
                            <Table.Td>{r.date}</Table.Td>
                            <Table.Td>{r.reference}</Table.Td>
                            <Table.Td ta="right">{r.amount}</Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </Table.ScrollContainer>
                </>
              )}
            </>
          )}
          {item && (
            <Text>
              {item.date} · {item.reference} · {display(item.amount)} {data.currency}
            </Text>
          )}
          {name === 'match' &&
            (candidates.length ? (
              <Select
                label="Unused ledger line"
                searchable
                data={candidates.map((l) => ({
                  value: l.id,
                  label:
                    l.date +
                    ' · ' +
                    l.journal +
                    ' · ' +
                    (l.reference ?? l.description) +
                    ' · ' +
                    l.id.slice(-6),
                }))}
                value={choice}
                onChange={setChoice}
              />
            ) : (
              <Alert>No unused line has this signed amount. Record the underlying transaction first.</Alert>
            ))}
          {(name === 'fee' || name === 'interest') && (
            <Alert color="orange">
              {name === 'fee'
                ? 'Debit 5300 Bank charges and credit ' + account.code + '.'
                : 'Debit ' + account.code + ' and credit 4100 Bank interest income.'}{' '}
              This creates a new journal and links it to the statement row.{' '}
              {candidates.length > 0 ? 'An existing entry has the same amount. Check it before posting.' : ''}
            </Alert>
          )}
          {name === 'discard' && (
            <Text>Remove this unmatched draft and its statement rows? Ledger entries will stay intact.</Text>
          )}
          {name === 'finalize' && (
            <Text>
              Save this reconciliation as a permanent statement snapshot? Its matches will be locked.
              Uncleared entries carry forward.
            </Text>
          )}
          {(failure || error) && <Alert color="red">{error || failure}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              Cancel
            </Button>
            <Button
              type="submit"
              loading={busy || parsing}
              disabled={name === 'import' ? !rows : ['match', 'transfer'].includes(name) && !choice}
            >
              {titles[name]}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
