import { Alert, Button, Select, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { Controller, useForm, type DefaultValues } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { postJournalRequestSchema, type Account, type PostJournalRequest } from '@erp/contracts';
import { today } from '../../utils/dates';

export function JournalForm({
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
        <TextInput
          label="Business date"
          type="date"
          {...register('businessDate')}
          error={formState.errors.businessDate?.message}
        />
        <TextInput
          label="Currency"
          readOnly
          {...register('currency')}
          error={formState.errors.currency?.message}
        />
        <TextInput
          className="span-2"
          label="Description"
          {...register('description')}
          error={formState.errors.description?.message}
        />
        <Controller
          control={control}
          name="lines.0.accountId"
          render={({ field }) => <Select label="Debit account" data={accountOptions} {...field} />}
        />
        <TextInput
          label="Debit amount"
          inputMode="decimal"
          {...register('lines.0.debit')}
          error={formState.errors.lines?.[0]?.debit?.message}
        />
        <Controller
          control={control}
          name="lines.1.accountId"
          render={({ field }) => <Select label="Credit account" data={accountOptions} {...field} />}
        />
        <TextInput
          label="Credit amount"
          inputMode="decimal"
          {...register('lines.1.credit')}
          error={formState.errors.lines?.[1]?.credit?.message}
        />
      </div>
      <input type="hidden" {...register('lines.0.credit')} />
      <input type="hidden" {...register('lines.1.debit')} />
      {formState.errors.lines?.root?.message ? (
        <Alert color="red" mt="sm">
          {formState.errors.lines.root.message}
        </Alert>
      ) : null}
      <div className="button-row">
        <Button leftSection={<IconPlus size={16} />} type="submit" loading={pending}>
          Post journal
        </Button>
      </div>
    </form>
  );
}
