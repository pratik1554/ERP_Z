import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import {
  IconBook2,
  IconCalendarStats,
  IconChartHistogram,
  IconLogout,
  IconShieldLock,
} from '@tabler/icons-react';
import type { TenantRole } from '@erp/contracts';
import { api, errorMessage, setAccessToken } from '../api/client';
import { LedgerTab } from '../features/ledger/LedgerTab';
import { ReportsTab } from '../features/reports/ReportsTab';
import { PeriodsTab } from '../features/periods/PeriodsTab';
import { AuditTab } from '../features/audit/AuditTab';

interface Session {
  accessToken: string;
  tenantId: string;
  role: TenantRole;
}

export function WorkspacePage() {
  const [session, setSession] = useState<Session>();
  const [email, setEmail] = useState('dev-accountant@example.test');
  const [loginError, setLoginError] = useState<string>();
  const [loginPending, setLoginPending] = useState(false);

  async function login() {
    setLoginPending(true);
    setLoginError(undefined);
    const { data, error } = await api.POST('/auth/dev-token', { body: { email } });
    setLoginPending(false);
    if (error) {
      setLoginError(errorMessage(error));
      return;
    }
    setAccessToken(data.accessToken);
    setSession({ accessToken: data.accessToken, tenantId: data.tenantId, role: data.role });
  }

  if (!session) {
    return (
      <main className="workspace" style={{ maxWidth: 560, paddingTop: 80 }}>
        <Card withBorder shadow="sm" padding="xl">
          <Stack>
            <IconShieldLock size={36} />
            <Title order={2}>ERP financial control plane</Title>
            <Text c="dimmed">
              Development sign-in uses seeded memberships. Production mode disables this endpoint and uses JWKS.
            </Text>
            <TextInput
              label="Development email"
              value={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void login(); }}
            />
            <Group>
              <Button size="xs" variant="light" onClick={() => setEmail('dev-accountant@example.test')}>Accountant</Button>
              <Button size="xs" variant="light" onClick={() => setEmail('dev-admin@example.test')}>Admin</Button>
              <Button size="xs" variant="light" onClick={() => setEmail('dev-auditor@example.test')}>Auditor</Button>
            </Group>
            {loginError ? <Alert color="red">{loginError}</Alert> : null}
            <Button loading={loginPending} onClick={() => void login()}>Sign in</Button>
          </Stack>
        </Card>
      </main>
    );
  }

  return (
    <Workspace
      session={session}
      onLogout={() => {
        setAccessToken(undefined);
        setSession(undefined);
      }}
    />
  );
}

function Workspace({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const canAudit = session.role === 'tenant_admin' || session.role === 'auditor';

  return (
    <main className="workspace">
      <header className="workspace-header">
        <div>
          <Title order={1}>Financial control plane</Title>
          <Text c="dimmed">
            PostgreSQL RLS · immutable journals · period control · signed audit checkpoints · outbox
          </Text>
        </div>
        <Group>
          <Badge variant="light">{session.role.replace('_', ' ')}</Badge>
          <Button variant="subtle" leftSection={<IconLogout size={16} />} onClick={onLogout}>Sign out</Button>
        </Group>
      </header>

      <Tabs defaultValue="ledger" variant="outline">
        <Tabs.List>
          <Tabs.Tab value="ledger" leftSection={<IconBook2 size={16} />}>Ledger</Tabs.Tab>
          <Tabs.Tab value="reports" leftSection={<IconChartHistogram size={16} />}>Reports</Tabs.Tab>
          <Tabs.Tab value="periods" leftSection={<IconCalendarStats size={16} />}>Periods</Tabs.Tab>
          {canAudit ? (
            <Tabs.Tab value="audit" leftSection={<IconShieldLock size={16} />}>Audit</Tabs.Tab>
          ) : null}
        </Tabs.List>

        <Tabs.Panel value="ledger" pt="md">
          <LedgerTab tenantId={session.tenantId} role={session.role} />
        </Tabs.Panel>
        <Tabs.Panel value="reports" pt="md">
          <ReportsTab tenantId={session.tenantId} role={session.role} />
        </Tabs.Panel>
        <Tabs.Panel value="periods" pt="md">
          <PeriodsTab tenantId={session.tenantId} role={session.role} />
        </Tabs.Panel>
        {canAudit ? (
          <Tabs.Panel value="audit" pt="md">
            <AuditTab tenantId={session.tenantId} role={session.role} />
          </Tabs.Panel>
        ) : null}
      </Tabs>
    </main>
  );
}
