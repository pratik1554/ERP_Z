import { useState } from 'react';
import { Badge, Button, Divider, Group, Modal, Stack, Table, Text, TextInput } from '@mantine/core';
import { type Account, type JournalEntry } from '@erp/contracts';
import { today } from '../../utils/dates';
import { formatMoney } from '../../utils/money';

export function JournalDetailModal({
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
                <Badge color="blue" variant="light">
                  Reversal
                </Badge>
              ) : (
                <Badge color="green" variant="light">
                  Posted
                </Badge>
              )}
              <Badge color="green" variant="outline">
                Balanced
              </Badge>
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
                    <Table.Td className="numeric-cell">
                      {line.debit === '0.000000' ? '' : formatMoney(line.debit)}
                    </Table.Td>
                    <Table.Td className="numeric-cell">
                      {line.credit === '0.000000' ? '' : formatMoney(line.credit)}
                    </Table.Td>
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

export function ReverseJournalModal({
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
            <Button variant="subtle" onClick={onClose}>
              Cancel
            </Button>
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
