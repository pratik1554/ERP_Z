import { useState } from 'react';
import { Alert, Badge, Button, Card, Code, Group, Modal, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput, Title } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Member, Session, TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { useOptions } from './Login';

const roles = {
  tenant_admin: ['Administrator', 'Manage users and periods, post journals, view audit records and sign checkpoints.'],
  accountant: ['Accountant', 'View ledger, reports and periods. Post and reverse journals.'],
  auditor: ['Auditor', 'Read ledger, reports, periods and audit history. Verify and export evidence.'],
} as const;

type Action = { kind: 'create' } | { kind: 'edit' | 'reset'; member: Member };

export function UsersTab({ session }: { session: Session }) {
  const [action, setAction] = useState<Action>();
  const [code, setCode] = useState('');
  const cache = useQueryClient();
  const options = useOptions().data;
  const users = useQuery({ queryKey: ['users', session.tenantId], queryFn: async () => {
    const result = await api.GET('/users');
    if (!result.data) throw result.error;
    return result.data;
  } });

  return <Stack>
    <Card withBorder>
      <Group justify="space-between" mb="md">
        <div><Title order={3}>Users & permissions</Title>
          <Text c="dimmed" size="sm">{session.tenantName} · SSO {options?.sso ? 'configured' : 'not configured'}</Text>
        </div>
        <Button onClick={() => setAction({ kind: 'create' })}>Add user</Button>
      </Group>
      {users.error && <Alert color="red">{errorMessage(users.error)}</Alert>}
      {users.isLoading && <Text>Loading users…</Text>}
      <Table.ScrollContainer minWidth={720}>
        <Table highlightOnHover>
          <Table.Thead><Table.Tr>{['User','Role','Sign-in','Status','Actions'].map((label) =>
            <Table.Th key={label}>{label}</Table.Th>)}</Table.Tr></Table.Thead>
          <Table.Tbody>{users.data?.map((member) => <Table.Tr key={member.id}>
            <Table.Td><Text fw={600} size="sm">{member.name}</Text><Text size="xs" c="dimmed">{member.email}</Text></Table.Td>
            <Table.Td>{roles[member.role][0]}</Table.Td>
            <Table.Td>{member.method === 'sso' ? 'SSO' : member.method === 'pending' ? 'Awaiting activation' : 'Password'}</Table.Td>
            <Table.Td><Badge color={member.enabled ? 'green' : 'gray'}>{member.enabled ? 'Enabled' : 'Disabled'}</Badge></Table.Td>
            <Table.Td>{member.id === session.userId ? <Text size="sm" c="dimmed">Your account</Text> : <Group gap="xs">
              <Button size="compact-sm" variant="subtle" onClick={() => setAction({ kind: 'edit', member })}>Edit access</Button>
              {member.enabled && member.method !== 'sso' && options?.password &&
                <Button size="compact-sm" variant="subtle" onClick={() => setAction({ kind: 'reset', member })}>
                  {member.method === 'pending' ? 'Issue code' : 'Reset password'}
                </Button>}
            </Group>}</Table.Td>
          </Table.Tr>)}</Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Card>
    <SimpleGrid cols={{ base: 1, md: 3 }}>
      {Object.values(roles).map(([name, rights]) => <Card key={name} withBorder>
        <Text fw={600}>{name}</Text><Text size="sm" c="dimmed">{rights}</Text>
      </Card>)}
    </SimpleGrid>
    {action && <UserDialog action={action} sso={!!options?.sso} password={!!options?.password}
      close={() => setAction(undefined)} done={(value) => {
        setAction(undefined);
        setCode(value ?? '');
        for (const key of ['users','audit-events','audit-integrity']) void cache.invalidateQueries({ queryKey: [key] });
      }} />}
    <Modal opened={!!code} onClose={() => setCode('')} title="One-time activation code" centered>
      <Stack>
        <Text size="sm">Share this code privately with the user. It expires in 24 hours and is shown only once.</Text>
        <Code block>{code}</Code>
        <Button onClick={() => setCode('')}>Done</Button>
      </Stack>
    </Modal>
  </Stack>;
}

function UserDialog({ action, sso, password, close, done }: {
  action: Action; sso: boolean; password: boolean; close: () => void; done: (value: string | null) => void;
}) {
  const member = 'member' in action ? action.member : undefined;
  const [role, setRole] = useState<TenantRole>(member?.role ?? 'auditor');
  const [enabled, setEnabled] = useState(member?.enabled ?? true);
  const [external, setExternal] = useState(!password);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  return <Modal centered opened onClose={() => { if (!busy) close(); }}
    title={action.kind === 'create' ? 'Add user' : action.kind === 'edit' ? 'Edit access' : 'Issue activation code'}>
    <form onSubmit={async (e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const reason = String(form.get('reason'));
      setBusy(true);
      try {
        const result = action.kind === 'create'
          ? await api.POST('/users', { body: { name: String(form.get('name')), email: String(form.get('email')), role, reason,
            ...(external ? { ssoSubject: String(form.get('subject')) } : {}) } })
          : action.kind === 'edit'
            ? await api.PATCH('/users/{id}', { params: { path: { id: action.member.id } }, body: { role, enabled, reason } })
            : await api.POST('/users/{id}/reset', { params: { path: { id: action.member.id } }, body: { reason } });
        if (!result.data) throw result.error;
        done(result.data.activationCode);
      } catch (e) { setFailure(errorMessage(e)); } finally { setBusy(false); }
    }}>
      <Stack>
        {member && <Text fw={600}>{member.email}</Text>}
        {action.kind === 'create' && <>
          <TextInput name="name" label="Full name" required maxLength={100} />
          <TextInput name="email" label="Email" type="email" required maxLength={254} />
          {sso && password && <Switch checked={external} onChange={(e) => setExternal(e.currentTarget.checked)} label="Use SSO only" />}
          {external && <TextInput name="subject" label="Identity provider subject (sub)" required maxLength={255}
            description="Use the exact subject for this client, not the user's email or role." />}
        </>}
        {action.kind !== 'reset' && <Select label="Role" allowDeselect={false} value={role}
          data={Object.entries(roles).map(([value,[label]]) => ({ value,label }))}
          onChange={(value) => { if (value) setRole(value as TenantRole); }} />}
        {action.kind === 'edit' && <Switch label="Enabled" checked={enabled} onChange={(e) => setEnabled(e.currentTarget.checked)} />}
        {member && <Alert color="orange">{action.kind === 'reset' ? 'This revokes the current password and any previous code. ' : ''}
          Active sessions will end.</Alert>}
        <TextInput label="Reason" description="Recorded in the audit trail" name="reason" required minLength={3} maxLength={300} />
        {failure && <Alert color="red">{failure}</Alert>}
        <Button type="submit" loading={busy}>{action.kind === 'reset' ? 'Issue new code' : 'Save user'}</Button>
      </Stack>
    </form>
  </Modal>;
}
