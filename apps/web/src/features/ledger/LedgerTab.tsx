import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Divider,
  Group,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowDownLeft, IconArrowUpRight, IconScale, IconPlus } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createColumnHelper,
  tableFeatures,
  useTable,
} from '@tanstack/react-table';
import { Controller, useForm, type DefaultValues } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  postJournalRequestSchema,
  type Account,
  type JournalEntry,
  type PostJournalRequest,
  type PostJournalResponse,
  type TenantRole,
  type TrialBalance,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { today, yearEnd } from '../../utils/dates';
import { formatMoney } from '../../utils/money';

export function LedgerTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const queryClient = useQueryClient();
  const [proof, setProof] = useState<PostJournalResponse>();
  const [inspectTarget, setInspectTarget] = useState<JournalEntry>();
  const [reverseTarget, setReverseTarget] = useState<JournalEntry>();
  const [asOfDraft, setAsOfDraft] = useState(yearEnd);
  const [asOf, setAsOf] = useState(yearEnd);
  const postKey = usePostingKey();
  const reverseKey = usePostingKey();

  const invalidateFinance = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-integrity'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
    ]);
  };

  const accountsQuery = useQuery({
    queryKey: ['accounts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/accounts');
      if (error) throw error;
      return data;
    },
  });

  const trialBalanceQuery = useQuery({
    queryKey: ['trial-balance', tenantId, asOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/trial-balance', {
        params: { query: { asOf } },
      });
      if (error) throw error;
      return data;
    },
  });

  const journalsQuery = useQuery({
    queryKey: ['journals', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/journals', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const postMutation = useMutation({
    mutationFn: async (input: PostJournalRequest) => {
      const { data, error } = await api.POST('/journals', {
        params: { header: { 'Idempotency-Key': postKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      postKey.rotate();
      setProof(data);
      await invalidateFinance();
      notifications.show({
        color: 'green',
        title: 'Journal posted',
        message: `Entry ${data.journal.entryNumber} is balanced`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Posting failed', message: errorMessage(error) });
    },
  });

  const reverseMutation = useMutation({
    mutationFn: async (input: { journal: JournalEntry; businessDate: string; reason: string }) => {
      const { data, error } = await api.POST('/journals/{id}/reverse', {
        params: {
          path: { id: input.journal.id },
          header: { 'Idempotency-Key': reverseKey.current() },
        },
        body: { businessDate: input.businessDate, reason: input.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      reverseKey.rotate();
      setReverseTarget(undefined);
      setProof(data);
      await invalidateFinance();
      notifications.show({
        color: 'green',
        title: 'Journal reversed',
        message: `Reversal entry ${data.journal.entryNumber} was created`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Reversal failed', message: errorMessage(error) });
    },
  });

  const accounts = accountsQuery.data ?? [];
  const trialBalance = trialBalanceQuery.data;
  const journals = journalsQuery.data ?? [];
  const reversedEntryIds = new Set(
    journals.flatMap((journal) => (journal.reversesEntryId ? [journal.reversesEntryId] : [])),
  );

  return (
    <>
      <div className="ledger-summary">
        <div><IconArrowDownLeft /><span>Total debits<small>As of {asOf}</small></span>
          <strong>{trialBalance ? formatMoney(trialBalance.totals.debit) : '—'}<small>{trialBalance?.currency}</small></strong></div>
        <div><IconArrowUpRight /><span>Total credits<small>As of {asOf}</small></span>
          <strong>{trialBalance ? formatMoney(trialBalance.totals.credit) : '—'}<small>{trialBalance?.currency}</small></strong></div>
        <div><IconScale /><span>Trial balance<small>As of {asOf}</small></span>
          <strong className={trialBalance?.balanced ? 'positive' : ''}>
            {trialBalance ? trialBalance.balanced ? 'Balanced' : 'Out of balance' : '—'}
          </strong></div>
      </div>
    <div className="workspace-grid">
      <Stack>
        <Card withBorder shadow="xs">
          <Title order={3}>New journal entry</Title>
          <Divider my="sm" />
          {role === 'auditor' ? (
            <Alert color="blue">Auditor access is read-only. Posting and reversal are denied by the server.</Alert>
          ) : accounts.length >= 2 ? (
            <JournalForm
              accounts={accounts}
              pending={postMutation.isPending}
              onSubmit={(input) => postMutation.mutateAsync(input)}
            />
          ) : accountsQuery.error ? (
            <Alert color="red">{errorMessage(accountsQuery.error)}</Alert>
          ) : (
            <Text>Loading accounts…</Text>
          )}
        </Card>

        {proof ? (
          <Card withBorder shadow="xs">
            <Group justify="space-between">
              <Title order={4}>Posted entry {proof.journal.entryNumber}</Title>
              <Badge color={proof.idempotentReplay ? 'yellow' : 'green'}>
                {proof.idempotentReplay ? 'Replayed' : 'Committed'}
              </Badge>
            </Group>
            <Stack gap="xs" mt="sm" className="audit-proof">
              <Text>Journal: <Code>{proof.journal.id}</Code></Text>
              <Text>Audit: <Code>{proof.auditEventId}</Code></Text>
              <Text>Outbox: <Code>{proof.outboxEventId}</Code></Text>
            </Stack>
            {!proof.journal.reversesEntryId && !reversedEntryIds.has(proof.journal.id) ? (
              <Button
                mt="md"
                variant="light"
                color="red"
                onClick={() => setReverseTarget(proof.journal)}
              >
                Reverse this journal
              </Button>
            ) : null}
            {reversedEntryIds.has(proof.journal.id) ? (
              <Badge mt="md" color="orange" variant="light">Already reversed</Badge>
            ) : null}
          </Card>
        ) : null}
      </Stack>

      <Stack>
        <Card withBorder shadow="xs">
          <Group justify="space-between" align="flex-end">
            <Title order={3}>Trial balance</Title>
            <Group gap="xs" align="flex-end">
              <TextInput
                label="As of"
                type="date"
                value={asOfDraft}
                onChange={(event) => setAsOfDraft(event.currentTarget.value)}
                w={160}
              />
              <Button variant="light" onClick={() => setAsOf(asOfDraft)}>Apply</Button>
            </Group>
          </Group>
          <Divider my="sm" />
          {trialBalanceQuery.error ? <Alert color="red">{errorMessage(trialBalanceQuery.error)}</Alert> : null}
          {trialBalance ? <TrialBalanceTable trialBalance={trialBalance} /> : <Text>Loading trial balance…</Text>}
        </Card>

        <Card withBorder shadow="xs">
          <Group justify="space-between">
            <div>
              <Title order={3}>Journal register</Title>
              <Text size="sm" c="dimmed">Latest 25 entries. Reverse an entry to correct it.</Text>
            </div>
            <Button variant="light" size="xs" loading={journalsQuery.isFetching} onClick={() => void journalsQuery.refetch()}>
              Refresh
            </Button>
          </Group>
          <Divider my="sm" />
          {journalsQuery.error ? <Alert color="red">{errorMessage(journalsQuery.error)}</Alert> : null}
          {journals.length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Entry</Table.Th>
                  <Table.Th>Date</Table.Th>
                  <Table.Th>Description</Table.Th>
                  <Table.Th>State</Table.Th>
                  <Table.Th>Actions</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {journals.map((journal) => {
                  const isReversal = journal.reversesEntryId !== null;
                  const isReversed = reversedEntryIds.has(journal.id);
                  return (
                    <Table.Tr key={journal.id}>
                      <Table.Td>#{journal.entryNumber}</Table.Td>
                      <Table.Td>{journal.businessDate}</Table.Td>
                      <Table.Td>{journal.description}</Table.Td>
                      <Table.Td>
                        {isReversal ? (
                          <Badge color="blue" variant="light">Reversal</Badge>
                        ) : isReversed ? (
                          <Badge color="orange" variant="light">Reversed</Badge>
                        ) : (
                          <Badge color="green" variant="light">Posted</Badge>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <Group gap="xs">
                          <Button size="compact-xs" variant="subtle" onClick={() => setInspectTarget(journal)}>
                            View
                          </Button>
                          {role !== 'auditor' && !isReversal && !isReversed ? (
                            <Button size="compact-xs" variant="subtle" color="red" onClick={() => setReverseTarget(journal)}>
                              Reverse
                            </Button>
                          ) : null}
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          ) : journalsQuery.isLoading ? (
            <Text>Loading journal register…</Text>
          ) : (
            <Text c="dimmed">No journals posted yet.</Text>
          )}
        </Card>
      </Stack>

      <JournalDetailModal
        journal={inspectTarget}
        accounts={accounts}
        onClose={() => setInspectTarget(undefined)}
      />

      <ReverseJournalModal
        key={reverseTarget?.id ?? 'closed'}
        journal={reverseTarget}
        pending={reverseMutation.isPending}
        onSubmit={(input) => reverseMutation.mutate(input)}
        onClose={() => setReverseTarget(undefined)}
      />
    </div>
    </>
  );
}

function JournalDetailModal({
  journal,
  accounts,
  onClose,
}: {
  journal: JournalEntry | undefined;
  accounts: Account[];
  onClose: () => void;
}) {
  const accountById = new Map(accounts.map((account) => [account.id, account]));

  return (
    <Modal
      opened={journal !== undefined}
      onClose={onClose}
      title={journal ? `Journal entry ${journal.entryNumber}` : 'Journal entry'}
      size="lg"
      centered
    >
      {journal ? (
        <Stack>
          <Group justify="space-between" align="flex-start">
            <div>
              <Text fw={600}>{journal.description}</Text>
              <Text size="sm" c="dimmed">
                {journal.businessDate} · FY {journal.fiscalYear} · {journal.currency}
              </Text>
            </div>
            <Stack gap={4} align="flex-end">
              {journal.reversesEntryId ? (
                <Badge color="blue" variant="light">Reversal</Badge>
              ) : (
                <Badge color="green" variant="light">Posted</Badge>
              )}
              <Badge color="green" variant="outline">Balanced</Badge>
            </Stack>
          </Group>
          <Divider />
          <Table withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Account</Table.Th>
                <Table.Th>Description</Table.Th>
                <Table.Th className="numeric-cell">Debit</Table.Th>
                <Table.Th className="numeric-cell">Credit</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {journal.lines.map((line) => {
                const account = accountById.get(line.accountId);
                return (
                  <Table.Tr key={line.id}>
                    <Table.Td>{account ? `${account.code} · ${account.name}` : line.accountId}</Table.Td>
                    <Table.Td>{line.description ?? ''}</Table.Td>
                    <Table.Td className="numeric-cell">{line.debit === '0.000000' ? '' : formatMoney(line.debit)}</Table.Td>
                    <Table.Td className="numeric-cell">{line.credit === '0.000000' ? '' : formatMoney(line.credit)}</Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed">
            Immutable record. Corrections are posted as linked reversals, never edits.
          </Text>
        </Stack>
      ) : null}
    </Modal>
  );
}

function ReverseJournalModal({
  journal,
  pending,
  onSubmit,
  onClose,
}: {
  journal: JournalEntry | undefined;
  pending: boolean;
  onSubmit: (input: { journal: JournalEntry; businessDate: string; reason: string }) => void;
  onClose: () => void;
}) {
  const [businessDate, setBusinessDate] = useState(today);
  const [reason, setReason] = useState(journal ? `Reversal of entry ${journal.entryNumber}` : '');

  return (
    <Modal
      opened={journal !== undefined}
      onClose={onClose}
      title={journal ? `Reverse entry ${journal.entryNumber}` : 'Reverse journal'}
      centered
    >
      {journal ? (
        <Stack>
          <Text size="sm">
            A new linked entry will mirror every line. The original entry remains unchanged.
          </Text>
          <TextInput
            label="Reversal business date"
            type="date"
            value={businessDate}
            onChange={(event) => setBusinessDate(event.currentTarget.value)}
          />
          <TextInput
            label="Reason"
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="subtle" onClick={onClose}>Cancel</Button>
            <Button
              color="red"
              loading={pending}
              disabled={reason.trim().length < 3}
              onClick={() => onSubmit({ journal, businessDate, reason: reason.trim() })}
            >
              Post reversal
            </Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}

function JournalForm({
  accounts,
  pending,
  onSubmit,
}: {
  accounts: Account[];
  pending: boolean;
  onSubmit: (input: PostJournalRequest) => Promise<unknown>;
}) {
  const cash = accounts.find((account) => account.code === '1000') ?? accounts[0]!;
  const revenue = accounts.find((account) => account.code === '4000') ?? accounts[1]!;
  const accountOptions = accounts.map((account) => ({
    value: account.id,
    label: `${account.code} · ${account.name}`,
  }));
  const defaultValues: PostJournalRequest = {
    businessDate: today(),
    description: 'Cash sale',
    currency: 'INR',
    lines: [
      { accountId: cash.id, debit: '100.00', credit: '0', description: 'Cash receipt' },
      { accountId: revenue.id, debit: '0', credit: '100.00', description: 'Revenue recognition' },
    ],
  };
  const { control, register, handleSubmit, formState } = useForm<PostJournalRequest>({
    resolver: zodResolver(postJournalRequestSchema),
    defaultValues: defaultValues as DefaultValues<PostJournalRequest>,
  });

  return (
    <form onSubmit={handleSubmit((input) => onSubmit(input))}>
      <div className="form-grid">
        <TextInput label="Business date" type="date" {...register('businessDate')} error={formState.errors.businessDate?.message} />
        <TextInput label="Currency" readOnly {...register('currency')} error={formState.errors.currency?.message} />
        <TextInput className="span-2" label="Description" {...register('description')} error={formState.errors.description?.message} />
        <Controller
          control={control}
          name="lines.0.accountId"
          render={({ field }) => <Select label="Debit account" data={accountOptions} {...field} />}
        />
        <TextInput label="Debit amount" inputMode="decimal" {...register('lines.0.debit')} error={formState.errors.lines?.[0]?.debit?.message} />
        <Controller
          control={control}
          name="lines.1.accountId"
          render={({ field }) => <Select label="Credit account" data={accountOptions} {...field} />}
        />
        <TextInput label="Credit amount" inputMode="decimal" {...register('lines.1.credit')} error={formState.errors.lines?.[1]?.credit?.message} />
      </div>
      <input type="hidden" {...register('lines.0.credit')} />
      <input type="hidden" {...register('lines.1.debit')} />
      {formState.errors.lines?.root?.message ? <Alert color="red" mt="sm">{formState.errors.lines.root.message}</Alert> : null}
      <div className="button-row">
        <Button leftSection={<IconPlus size={16} />} type="submit" loading={pending}>Post journal</Button>
      </div>
    </form>
  );
}

const features = tableFeatures({});
const columnHelper = createColumnHelper<typeof features, TrialBalance['rows'][number]>();
const columns = columnHelper.columns([
  columnHelper.accessor('code', { header: 'Code' }),
  columnHelper.accessor('name', { header: 'Account' }),
  columnHelper.accessor('debit', { header: 'Debit', cell: (cell) => <span className="numeric-cell">{formatMoney(cell.getValue())}</span> }),
  columnHelper.accessor('credit', { header: 'Credit', cell: (cell) => <span className="numeric-cell">{formatMoney(cell.getValue())}</span> }),
  columnHelper.accessor('balance', { header: 'Balance', cell: (cell) => <span className="numeric-cell">{formatMoney(cell.getValue())}</span> }),
]);

function TrialBalanceTable({ trialBalance }: { trialBalance: TrialBalance }) {
  const table = useTable({ features, columns, data: trialBalance.rows });

  return (
    <>
      <Table striped highlightOnHover withTableBorder>
        <Table.Thead>
          {table.getHeaderGroups().map((group) => (
            <Table.Tr key={group.id}>
              {group.headers.map((header) => (
                <Table.Th key={header.id} className={['debit', 'credit', 'balance'].includes(header.column.id) ? 'numeric-cell' : undefined}>
                  {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                </Table.Th>
              ))}
            </Table.Tr>
          ))}
        </Table.Thead>
        <Table.Tbody>
          {table.getRowModel().rows.map((row) => (
            <Table.Tr key={row.id}>
              {row.getAllCells().map((cell) => (
                <Table.Td key={cell.id}><table.FlexRender cell={cell} /></Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
        <Table.Tfoot>
          <Table.Tr>
            <Table.Th colSpan={2}>Totals</Table.Th>
            <Table.Th className="numeric-cell">{trialBalance.totals.debit}</Table.Th>
            <Table.Th className="numeric-cell">{trialBalance.totals.credit}</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Tfoot>
      </Table>
      <Text size="xs" c="dimmed" mt="xs">Currency {trialBalance.currency} · as of {trialBalance.asOf}</Text>
    </>
  );
}
