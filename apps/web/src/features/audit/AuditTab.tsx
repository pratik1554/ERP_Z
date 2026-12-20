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
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCopy, IconShieldCheck, IconShieldX } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AuditCheckpointDetail,
  AuditEvent,
  AuditIntegrity,
  TenantRole,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';

function download(name: string, text: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function AuditTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const queryClient = useQueryClient();
  const [actionDraft, setActionDraft] = useState('');
  const [action, setAction] = useState('');
  const [limit, setLimit] = useState('50');
  const [checkpointReason, setCheckpointReason] = useState('');
  const [checkpointModalOpen, setCheckpointModalOpen] = useState(false);
  const [selectedCheckpointId, setSelectedCheckpointId] = useState<string>();
  const [selectedEvent, setSelectedEvent] = useState<AuditEvent>();

  const integrityQuery = useQuery({
    queryKey: ['audit-integrity', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/audit/integrity');
      if (error) throw error;
      return data;
    },
  });

  const checkpointsQuery = useQuery({
    queryKey: ['audit-checkpoints', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/audit/checkpoints', {
        params: { query: { limit: 50 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const eventsQuery = useQuery({
    queryKey: ['audit-events', tenantId, action, limit],
    queryFn: async () => {
      const { data, error } = await api.GET('/audit-events', {
        params: {
          query: {
            limit: Number(limit),
            ...(action ? { action } : {}),
          },
        },
      });
      if (error) throw error;
      return data;
    },
  });

  const checkpointDetailQuery = useQuery({
    queryKey: ['audit-checkpoint', tenantId, selectedCheckpointId],
    enabled: selectedCheckpointId !== undefined,
    queryFn: async () => {
      const { data, error } = await api.GET('/audit/checkpoints/{id}', {
        params: { path: { id: selectedCheckpointId! } },
      });
      if (error) throw error;
      return data;
    },
  });

  const createCheckpoint = useMutation({
    mutationFn: async (reason: string) => {
      const { data, error } = await api.POST('/audit/checkpoints', { body: { reason } });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      setCheckpointModalOpen(false);
      setCheckpointReason('');
      setSelectedCheckpointId(created.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['audit-checkpoints'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-integrity'] }),
        queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
      ]);
      notifications.show({
        color: 'green',
        title: `Checkpoint ${created.checkpointNo} signed`,
        message: `${created.eventCount} events across ${created.streamCount} streams`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Checkpoint failed', message: errorMessage(error) });
    },
  });

  const integrity = integrityQuery.data;
  const evidence = useMutation({
    mutationFn: async (id: string) => {
      if (id === 'key') {
        const result = await api.GET('/audit/public-key');
        if (!result.data) throw result.error;
        download('erp-evidence.pem', result.data.pem);
      } else if (id === 'archive') {
        const result = await api.POST('/audit/archive');
        if (!result.response.ok) throw result.error;
      } else {
        const result = await api.POST('/audit/checkpoints/{id}/export', { params: { path: { id } } });
        if (!result.data) throw result.error;
        download(`evidence-${id}.json`, JSON.stringify(result.data));
      }
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ['audit-events'] });
      await integrityQuery.refetch();
    },
  });

  return (
    <Stack>
      <SimpleGrid cols={{ base: 1, lg: 2 }} spacing="md">
        <Card withBorder shadow="xs">
          <Group justify="space-between">
            <Title order={3}>Integrity</Title>
            <Button
              size="xs"
              variant="light"
              loading={integrityQuery.isFetching}
              onClick={() => void integrityQuery.refetch()}
            >
              Re-verify
            </Button>
          </Group>
          <Text size="sm" c="dimmed">
            Checks cover event chains, checkpoint hashes, and signatures.
          </Text>
          <Divider my="sm" />
          {integrityQuery.error ? <Alert color="red">{errorMessage(integrityQuery.error)}</Alert> : null}
          {integrity ? <IntegritySummary integrity={integrity} /> : <Text>Verifying integrity…</Text>}
          {integrity && <Group mt="md">
            <Text size="sm">External KMS / Object Lock: {integrity.archive}</Text>
            {role === 'tenant_admin' && ['pending','failed'].includes(integrity.archive) && integrity.checkpoints.checked > 0 &&
              <Button size="xs" variant="light" loading={evidence.isPending} onClick={() => evidence.mutate('archive')}>Sync archive</Button>}
          </Group>}
          {integrityQuery.dataUpdatedAt ? (
            <Text size="xs" c="dimmed" mt="sm">
              Checked {new Date(integrityQuery.dataUpdatedAt).toLocaleString()}
            </Text>
          ) : null}
        </Card>

        <Card withBorder shadow="xs">
          <Group justify="space-between">
            <Title order={3}>Signed checkpoints</Title>
            {role === 'tenant_admin' ? (
              <Button size="xs" onClick={() => setCheckpointModalOpen(true)}>Create checkpoint</Button>
            ) : null}
          </Group>
          <Text size="sm" c="dimmed">
            Export the events covered by a checkpoint. Save the public key separately for offline verification.
          </Text>
          <Button variant="subtle" size="xs" onClick={() => evidence.mutate('key')}>Download verification key</Button>
          {evidence.error && <Alert color="red">{errorMessage(evidence.error)}</Alert>}
          <Divider my="sm" />
          {checkpointsQuery.error ? <Alert color="red">{errorMessage(checkpointsQuery.error)}</Alert> : null}
          {(checkpointsQuery.data ?? []).length === 0 && !checkpointsQuery.isLoading ? (
            <Text c="dimmed" size="sm">No checkpoints captured yet.</Text>
          ) : null}
          {(checkpointsQuery.data ?? []).length > 0 ? (
            <Table withTableBorder striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>No.</Table.Th>
                  <Table.Th>Captured</Table.Th>
                  <Table.Th>Events</Table.Th>
                  <Table.Th>Hash</Table.Th>
                    <Table.Th>Actions</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(checkpointsQuery.data ?? []).map((checkpoint) => (
                  <Table.Tr key={checkpoint.id}>
                    <Table.Td>{checkpoint.checkpointNo}</Table.Td>
                    <Table.Td>{new Date(checkpoint.capturedAt).toLocaleString()}</Table.Td>
                    <Table.Td>{checkpoint.eventCount}</Table.Td>
                    <Table.Td><Code>{checkpoint.checkpointHash.slice(0, 12)}…</Code></Table.Td>
                    <Table.Td>
                      <Button size="compact-xs" variant="subtle" onClick={() => setSelectedCheckpointId(checkpoint.id)}>
                        Inspect
                      </Button>
                      <Button size="compact-xs" variant="subtle" disabled={evidence.isPending}
                        onClick={() => evidence.mutate(checkpoint.id)}>Export</Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          ) : null}
          {checkpointsQuery.isLoading ? <Text>Loading checkpoints…</Text> : null}
        </Card>
      </SimpleGrid>

      <Card withBorder shadow="xs">
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={3}>Audit events</Title>
            <Text size="sm" c="dimmed">Append-only, hash-chained records ordered by occurrence.</Text>
          </div>
          <Group gap="xs" align="flex-end">
            <TextInput
              label="Action prefix"
              placeholder="finance.period"
              value={actionDraft}
              onChange={(event) => setActionDraft(event.currentTarget.value)}
              w={200}
            />
            <Select
              label="Limit"
              data={['25', '50', '100', '200']}
              value={limit}
              onChange={(value) => setLimit(value ?? '50')}
              w={100}
              allowDeselect={false}
            />
            <Button variant="light" onClick={() => setAction(actionDraft.trim())}>Filter</Button>
          </Group>
        </Group>
        <Divider my="sm" />
        {eventsQuery.error ? <Alert color="red">{errorMessage(eventsQuery.error)}</Alert> : null}
        {eventsQuery.data ? <AuditEventTable events={eventsQuery.data} onSelect={setSelectedEvent} /> : <Text>Loading audit events…</Text>}
      </Card>

      <Modal
        opened={checkpointModalOpen}
        onClose={() => setCheckpointModalOpen(false)}
        title="Create signed audit checkpoint"
        centered
      >
        <Stack>
          <Text size="sm">
            The checkpoint is signed with the server HMAC key and chained to the previous checkpoint. It cannot be updated or deleted.
          </Text>
          <TextInput
            label="Reason"
            value={checkpointReason}
            onChange={(event) => setCheckpointReason(event.currentTarget.value)}
          />
          <Group justify="flex-end">
            <Button variant="subtle" onClick={() => setCheckpointModalOpen(false)}>Cancel</Button>
            <Button
              loading={createCheckpoint.isPending}
              disabled={checkpointReason.trim().length < 3}
              onClick={() => createCheckpoint.mutate(checkpointReason.trim())}
            >
              Sign checkpoint
            </Button>
          </Group>
        </Stack>
      </Modal>

      <CheckpointModal
        opened={selectedCheckpointId !== undefined}
        checkpoint={checkpointDetailQuery.data}
        loading={checkpointDetailQuery.isLoading}
        error={checkpointDetailQuery.error}
        onClose={() => setSelectedCheckpointId(undefined)}
      />

      <AuditEventModal event={selectedEvent} onClose={() => setSelectedEvent(undefined)} />
    </Stack>
  );
}

function IntegritySummary({ integrity }: { integrity: AuditIntegrity }) {
  const eventBadge = (
    <Badge
      color={integrity.events.valid ? 'green' : 'red'}
      leftSection={integrity.events.valid ? <IconShieldCheck size={14} /> : <IconShieldX size={14} />}
    >
      {integrity.events.valid ? 'Chain valid' : 'Chain broken'}
    </Badge>
  );
  const checkpointBadge = (
    <Badge
      color={!integrity.checkpoints.valid ? 'red' : integrity.checkpoints.checked ? 'green' : 'gray'}
      leftSection={integrity.checkpoints.valid ? <IconShieldCheck size={14} /> : <IconShieldX size={14} />}
    >
      {!integrity.checkpoints.valid ? 'Checkpoint problem' : integrity.checkpoints.checked ? 'Checkpoints valid' : 'No checkpoints'}
    </Badge>
  );

  return (
    <Stack gap="sm">
      <Group>
        <Badge color={integrity.valid ? 'green' : 'red'} size="lg">
          {integrity.valid ? (integrity.archive === 'verified' ? 'Archive verified' : 'Local checks passed')
            : integrity.archive === 'pending' ? 'Archive pending' : 'Integrity failure'}
        </Badge>
        {eventBadge}
        {checkpointBadge}
      </Group>
      <SimpleGrid cols={2}>
        <Metric label="Events checked" value={String(integrity.events.checkedEvents)} />
        <Metric label="Streams checked" value={String(integrity.events.checkedStreams)} />
        <Metric label="Checkpoints checked" value={String(integrity.checkpoints.checked)} />
        <Metric label="Signatures" value={!integrity.checkpoints.signatureValid ? 'Invalid' : integrity.checkpoints.checked ? 'Valid' : 'None'} />
      </SimpleGrid>
      {integrity.events.reason ? <Alert color="red">Event chain: {integrity.events.reason}</Alert> : null}
      {integrity.checkpoints.reason ? <Alert color="red">Checkpoints: {integrity.checkpoints.reason}</Alert> : null}
    </Stack>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>{label}</Text>
      <Text fw={600}>{value}</Text>
    </div>
  );
}

function AuditEventTable({
  events,
  onSelect,
}: {
  events: AuditEvent[];
  onSelect: (event: AuditEvent) => void;
}) {
  if (events.length === 0) {
    return <Text c="dimmed" size="sm">No audit events match the filter.</Text>;
  }

  return (
    <Table withTableBorder striped highlightOnHover>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Occurred</Table.Th>
          <Table.Th>Action</Table.Th>
          <Table.Th>Entity</Table.Th>
          <Table.Th>Actor</Table.Th>
          <Table.Th className="numeric-cell">Record</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {events.map((event) => (
          <Table.Tr
            key={event.id}
            tabIndex={0}
            role="button"
            style={{ cursor: 'pointer' }}
            onClick={() => onSelect(event)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelect(event);
              }
            }}
          >
            <Table.Td>{new Date(event.occurredAt).toLocaleString()}</Table.Td>
            <Table.Td><Code>{event.action}</Code></Table.Td>
            <Table.Td>{event.entityType}</Table.Td>
            <Table.Td><Code>{event.actorId.slice(0, 8)}</Code></Table.Td>
            <Table.Td className="numeric-cell">{event.streamDate} #{event.recordNumber}</Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function CheckpointModal({
  opened,
  checkpoint,
  loading,
  error,
  onClose,
}: {
  opened: boolean;
  checkpoint: AuditCheckpointDetail | undefined;
  loading: boolean;
  error: unknown;
  onClose: () => void;
}) {
  return (
    <Modal opened={opened} onClose={onClose} title="Checkpoint detail" size="xl" centered>
      {error ? <Alert color="red">{errorMessage(error)}</Alert> : null}
      {loading ? <Text>Loading checkpoint…</Text> : null}
      {checkpoint ? (
        <Stack>
          <Group>
            <Badge>#{checkpoint.checkpointNo}</Badge>
            <Badge variant="light">{checkpoint.algorithm}</Badge>
            <Text size="sm">{new Date(checkpoint.capturedAt).toLocaleString()}</Text>
          </Group>
          <SimpleGrid cols={2}>
            <Metric label="Events" value={String(checkpoint.eventCount)} />
            <Metric label="Streams" value={String(checkpoint.streamCount)} />
            <Metric label="Signed by" value={checkpoint.signedBy} />
            <Metric label="Reason" value={checkpoint.reason ?? '—'} />
          </SimpleGrid>
          <div>
            <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Checkpoint hash</Text>
            <Code block>{checkpoint.checkpointHash}</Code>
          </div>
          <div>
            <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Previous checkpoint hash</Text>
            <Code block>{checkpoint.previousCheckpointHash || '(genesis)'}</Code>
          </div>
          <div>
            <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Signature (HMAC-SHA256)</Text>
            <Code block>{checkpoint.signature}</Code>
          </div>
          <div>
            <Group justify="space-between">
              <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Canonical document</Text>
              <Button
                size="compact-xs"
                variant="subtle"
                leftSection={<IconCopy size={14} />}
                onClick={() => {
                  void navigator.clipboard.writeText(checkpoint.canonicalText);
                  notifications.show({ color: 'green', title: 'Copied', message: 'Canonical checkpoint document copied' });
                }}
              >
                Copy
              </Button>
            </Group>
            <Code block className="checkpoint-document">{checkpoint.canonicalText}</Code>
          </div>
          <div>
            <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Covered streams</Text>
            <Table withTableBorder mt="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Stream date</Table.Th>
                  <Table.Th className="numeric-cell">Records</Table.Th>
                  <Table.Th>Last hash</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {checkpoint.streams.map((stream) => (
                  <Table.Tr key={stream.streamDate}>
                    <Table.Td>{stream.streamDate}</Table.Td>
                    <Table.Td className="numeric-cell">{stream.recordCount}</Table.Td>
                    <Table.Td><Code>{stream.lastHash.slice(0, 16)}…</Code></Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </div>
        </Stack>
      ) : null}
    </Modal>
  );
}

function AuditEventModal({ event, onClose }: { event: AuditEvent | undefined; onClose: () => void }) {
  return (
    <Modal opened={event !== undefined} onClose={onClose} title="Audit event" size="lg" centered>
      {event ? (
        <Stack>
          <Group>
            <Code>{event.action}</Code>
            <Badge variant="light">{event.streamDate} #{event.recordNumber}</Badge>
          </Group>
          <SimpleGrid cols={2}>
            <Metric label="Event" value={event.id} />
            <Metric label="Entity" value={`${event.entityType} · ${event.entityId}`} />
            <Metric label="Actor" value={event.actorId} />
            <Metric label="Occurred" value={new Date(event.occurredAt).toLocaleString()} />
          </SimpleGrid>
          {event.reason ? <Text size="sm">Reason: {event.reason}</Text> : null}
          <div>
            <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Previous hash</Text>
            <Code block>{event.previousHash || '(genesis)'}</Code>
          </div>
          <div>
            <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Entry hash</Text>
            <Code block>{event.entryHash}</Code>
          </div>
          {event.beforeState ? (
            <div>
              <Text size="xs" c="dimmed" tt="uppercase" fw={600}>Before</Text>
              <Code block>{JSON.stringify(event.beforeState, null, 2)}</Code>
            </div>
          ) : null}
          {event.afterState ? (
            <div>
              <Text size="xs" c="dimmed" tt="uppercase" fw={600}>After</Text>
              <Code block>{JSON.stringify(event.afterState, null, 2)}</Code>
            </div>
          ) : null}
        </Stack>
      ) : null}
    </Modal>
  );
}
