import { useState } from 'react';
import {
  Alert,
  Button,
  FileInput,
  Group,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { type BankCommand, type BankWorkspace } from '@erp/contracts';
import { errorMessage } from '../../api/client';
import { display } from '../taxes/preview';
import { readStatement, firstStatementDate, type Rows } from './statement';
import { type Line, type Dialog, label } from './treasuryModel';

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
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

export function TreasuryAction({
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
