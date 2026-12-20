import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Modal,
  NumberInput,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm, type DefaultValues } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  createFiscalPeriodRequestSchema,
  type CreateFiscalPeriodRequest,
  type FiscalPeriod,
  type TenantRole,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { today, yearEnd, yearStart } from '../../utils/dates';

type PeriodAction = 'close' | 'reopen';

export function PeriodsTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const queryClient = useQueryClient();
  const [actionTarget, setActionTarget] = useState<{ period: FiscalPeriod; action: PeriodAction }>();
  const [reason, setReason] = useState('');
  const createKey = usePostingKey();
  const actionKey = usePostingKey();

  const periodsQuery = useQuery({
    queryKey: ['periods', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/periods');
      if (error) throw error;
      return data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (input: CreateFiscalPeriodRequest) => {
      const { data, error } = await api.POST('/periods', {
        params: { header: { 'Idempotency-Key': createKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      createKey.rotate();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['periods'] }),
        queryClient.invalidateQueries({ queryKey: ['year-end'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
      ]);
      notifications.show({
        color: 'green',
        title: 'Fiscal period created',
        message: `${created.fiscalYear}: ${created.startDate} to ${created.endDate}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Period creation failed', message: errorMessage(error) });
    },
  });

  const actionMutation = useMutation({
    mutationFn: async ({ period, action, note }: { period: FiscalPeriod; action: PeriodAction; note: string }) => {
      const { data, error } = action === 'close'
        ? await api.POST('/periods/{id}/close', {
            params: { path: { id: period.id }, header: { 'Idempotency-Key': actionKey.current() } },
            body: { reason: note },
          })
        : await api.POST('/periods/{id}/reopen', {
            params: { path: { id: period.id }, header: { 'Idempotency-Key': actionKey.current() } },
            body: { reason: note },
          });
      if (error) throw error;
      return data;
    },
    onSuccess: async (updated) => {
      actionKey.rotate();
      setActionTarget(undefined);
      setReason('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['periods'] }),
        queryClient.invalidateQueries({ queryKey: ['year-end'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
      ]);
      notifications.show({
        color: 'green',
        title: updated.status === 'hard_closed' ? 'Period closed' : 'Period reopened',
        message: `Fiscal year ${updated.fiscalYear} is now ${updated.status.replace('_', ' ')}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Period update failed', message: errorMessage(error) });
    },
  });

  const periods = periodsQuery.data ?? [];
  const isAdmin = role === 'tenant_admin';

  return (
    <Stack>
      {isAdmin ? (
        <Card withBorder shadow="xs">
          <Title order={3}>Create fiscal period</Title>
          <Text size="sm" c="dimmed">Periods cannot overlap. Hard-close earlier periods in order. Leave the final period open for Year-end closing.</Text>
          <Divider my="sm" />
          <CreatePeriodForm
            pending={createMutation.isPending}
            onSubmit={(input) => createMutation.mutateAsync(input)}
          />
        </Card>
      ) : null}

      <Card withBorder shadow="xs">
        <Group justify="space-between">
          <div>
            <Title order={3}>Fiscal periods</Title>
            <Text size="sm" c="dimmed">
              Posting is rejected unless a period containing the business date is open.
            </Text>
          </div>
          <Button
            variant="light"
            loading={periodsQuery.isFetching}
            onClick={() => void periodsQuery.refetch()}
          >
            Refresh
          </Button>
        </Group>
        <Divider my="sm" />
        {periodsQuery.error ? <Alert color="red">{errorMessage(periodsQuery.error)}</Alert> : null}
        {periods.length === 0 && !periodsQuery.isLoading ? <Text c="dimmed">No fiscal periods defined.</Text> : null}
        {periods.length > 0 ? (
          <Table withTableBorder striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Fiscal year</Table.Th>
                <Table.Th>Start</Table.Th>
                <Table.Th>End</Table.Th>
                <Table.Th>Status</Table.Th>
                {isAdmin ? <Table.Th>Actions</Table.Th> : null}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {periods.map((period) => (
                <Table.Tr key={period.id}>
                  <Table.Td>{period.fiscalYear}</Table.Td>
                  <Table.Td>{period.startDate}</Table.Td>
                  <Table.Td>{period.endDate}</Table.Td>
                  <Table.Td><PeriodBadge status={period.status} /></Table.Td>
                  {isAdmin ? (
                    <Table.Td>
                      {period.status === 'open' ? (
                        <Button
                          size="compact-xs"
                          variant="light"
                          color="orange"
                          onClick={() => {
                            setReason('');
                            actionKey.rotate();
                            setActionTarget({ period, action: 'close' });
                          }}
                        >
                          Hard close
                        </Button>
                      ) : (
                        <Button
                          size="compact-xs"
                          variant="light"
                          onClick={() => {
                            setReason('');
                            actionKey.rotate();
                            setActionTarget({ period, action: 'reopen' });
                          }}
                        >
                          Reopen
                        </Button>
                      )}
                    </Table.Td>
                  ) : null}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        ) : null}
        {periodsQuery.isLoading ? <Text>Loading periods…</Text> : null}
      </Card>

      <Modal
        opened={actionTarget !== undefined}
        onClose={() => setActionTarget(undefined)}
        title={actionTarget?.action === 'close' ? 'Hard close fiscal period' : 'Reopen fiscal period'}
        centered
      >
        {actionTarget ? (
          <Stack>
            <Text size="sm">
              {actionTarget.action === 'close'
                ? `Close ${actionTarget.period.startDate} to ${actionTarget.period.endDate}? Posting into this period will be blocked.`
                : `Reopen ${actionTarget.period.startDate} to ${actionTarget.period.endDate}? Earlier periods must already be open.`}
            </Text>
            <TextInput
              label="Reason"
              description="Stored in the append-only audit chain."
              value={reason}
              onChange={(event) => setReason(event.currentTarget.value)}
            />
            <Group justify="flex-end">
              <Button variant="subtle" onClick={() => setActionTarget(undefined)}>Cancel</Button>
              <Button
                color={actionTarget.action === 'close' ? 'orange' : 'green'}
                loading={actionMutation.isPending}
                disabled={reason.trim().length < 3}
                onClick={() => actionMutation.mutate({ ...actionTarget, note: reason.trim() })}
              >
                {actionTarget.action === 'close' ? 'Hard close period' : 'Reopen period'}
              </Button>
            </Group>
          </Stack>
        ) : null}
      </Modal>
    </Stack>
  );
}

function CreatePeriodForm({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (input: CreateFiscalPeriodRequest) => Promise<unknown>;
}) {
  const { control, register, handleSubmit, reset, formState } = useForm<CreateFiscalPeriodRequest>({
    resolver: zodResolver(createFiscalPeriodRequestSchema),
    defaultValues: {
      fiscalYear: Number(today().slice(0, 4)),
      startDate: yearStart(),
      endDate: yearEnd(),
    } as DefaultValues<CreateFiscalPeriodRequest>,
  });

  return (
    <form
      onSubmit={handleSubmit(async (input) => {
        await onSubmit(input);
        reset(input);
      })}
    >
      <div className="form-grid">
        <Controller
          control={control}
          name="fiscalYear"
          render={({ field }) => (
            <NumberInput
              label="Fiscal year"
              min={2000}
              max={2200}
              value={field.value}
              onChange={(value) => field.onChange(typeof value === 'number' ? value : Number(value))}
              error={formState.errors.fiscalYear?.message}
            />
          )}
        />
        <div />
        <TextInput label="Start date" type="date" {...register('startDate')} error={formState.errors.startDate?.message} />
        <TextInput label="End date" type="date" {...register('endDate')} error={formState.errors.endDate?.message} />
      </div>
      <div className="button-row">
        <Button type="submit" loading={pending}>Create period</Button>
      </div>
    </form>
  );
}

function PeriodBadge({ status }: { status: FiscalPeriod['status'] }) {
  const color = status === 'open' ? 'green' : 'red';
  return <Badge color={color} variant="light">{status.replace('_', ' ')}</Badge>;
}
