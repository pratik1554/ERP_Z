import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Divider,
  Group,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconArrowDownLeft, IconArrowUpRight, IconScale } from '@tabler/icons-react';
import { type TenantRole } from '@erp/contracts';
import { errorMessage } from '../../api/client';
import { formatMoney } from '../../utils/money';
import { JournalDetailModal, ReverseJournalModal } from './JournalDialogs';
import { JournalForm } from './JournalForm';
import { TrialBalanceTable } from './TrialBalanceTable';
import { useLedgerWorkspace } from './useLedgerWorkspace';

export function LedgerTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const {
    proof,
    inspectTarget,
    setInspectTarget,
    reverseTarget,
    setReverseTarget,
    asOfDraft,
    setAsOfDraft,
    asOf,
    setAsOf,
    accountsQuery,
    trialBalanceQuery,
    journalsQuery,
    postMutation,
    reverseMutation,
    accounts,
    trialBalance,
    journals,
    reversedEntryIds,
  } = useLedgerWorkspace(tenantId);

  return (
    <>
      <div className="ledger-summary">
        <div>
          <IconArrowDownLeft />
          <span>
            Total debits<small>As of {asOf}</small>
          </span>
          <strong>
            {trialBalance ? formatMoney(trialBalance.totals.debit) : '—'}
            <small>{trialBalance?.currency}</small>
          </strong>
        </div>
        <div>
          <IconArrowUpRight />
          <span>
            Total credits<small>As of {asOf}</small>
          </span>
          <strong>
            {trialBalance ? formatMoney(trialBalance.totals.credit) : '—'}
            <small>{trialBalance?.currency}</small>
          </strong>
        </div>
        <div>
          <IconScale />
          <span>
            Trial balance<small>As of {asOf}</small>
          </span>
          <strong className={trialBalance?.balanced ? 'positive' : ''}>
            {trialBalance ? (trialBalance.balanced ? 'Balanced' : 'Out of balance') : '—'}
          </strong>
        </div>
      </div>
      <div className="workspace-grid">
        <Stack>
          <Card withBorder shadow="xs">
            <Title order={3}>New journal entry</Title>
            <Divider my="sm" />
            {role === 'auditor' ? (
              <Alert color="blue">
                Auditor access is read-only. Posting and reversal are denied by the server.
              </Alert>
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
                <Text>
                  Journal: <Code>{proof.journal.id}</Code>
                </Text>
                <Text>
                  Audit: <Code>{proof.auditEventId}</Code>
                </Text>
                <Text>
                  Outbox: <Code>{proof.outboxEventId}</Code>
                </Text>
              </Stack>
              {!proof.journal.reversesEntryId && !reversedEntryIds.has(proof.journal.id) ? (
                <Button mt="md" variant="light" color="red" onClick={() => setReverseTarget(proof.journal)}>
                  Reverse this journal
                </Button>
              ) : null}
              {reversedEntryIds.has(proof.journal.id) ? (
                <Badge mt="md" color="orange" variant="light">
                  Already reversed
                </Badge>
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
                <Button variant="light" onClick={() => setAsOf(asOfDraft)}>
                  Apply
                </Button>
              </Group>
            </Group>
            <Divider my="sm" />
            {trialBalanceQuery.error ? (
              <Alert color="red">{errorMessage(trialBalanceQuery.error)}</Alert>
            ) : null}
            {trialBalance ? (
              <TrialBalanceTable trialBalance={trialBalance} />
            ) : (
              <Text>Loading trial balance…</Text>
            )}
          </Card>

          <Card withBorder shadow="xs">
            <Group justify="space-between">
              <div>
                <Title order={3}>Journal register</Title>
                <Text size="sm" c="dimmed">
                  Latest 25 entries. Reverse an entry to correct it.
                </Text>
              </div>
              <Button
                variant="light"
                size="xs"
                loading={journalsQuery.isFetching}
                onClick={() => void journalsQuery.refetch()}
              >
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
                            <Badge color="blue" variant="light">
                              Reversal
                            </Badge>
                          ) : isReversed ? (
                            <Badge color="orange" variant="light">
                              Reversed
                            </Badge>
                          ) : (
                            <Badge color="green" variant="light">
                              Posted
                            </Badge>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <Group gap="xs">
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              onClick={() => setInspectTarget(journal)}
                            >
                              View
                            </Button>
                            {role !== 'auditor' && !isReversal && !isReversed ? (
                              <Button
                                size="compact-xs"
                                variant="subtle"
                                color="red"
                                onClick={() => setReverseTarget(journal)}
                              >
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
