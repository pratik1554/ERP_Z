import { useEffect, useState } from 'react';
import { Alert, Button, Card, Divider, Group, Modal, PasswordInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconArrowRight, IconMail, IconLock } from '@tabler/icons-react';
import { Brand, Skyline } from '../../components/Brand';
import { useQuery } from '@tanstack/react-query';
import type { Session } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';

type Props = { onSuccess: (session: Session) => void };

export function useOptions() {
  return useQuery({ queryKey: ['login-options'], queryFn: async () => {
    const { data, error } = await api.GET('/auth/options');
    if (!data) throw error;
    return data;
  } });
}

export function Login({ onSuccess }: Props) {
  const { data: options, error } = useOptions();
  const [activate, setActivate] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setFailure('');
    try { await work(); } catch (e) { setFailure(errorMessage(e)); } finally { setBusy(false); }
  }

  useEffect(() => {
    const query = new URLSearchParams(location.search);
    if (!query.has('state') && !query.has('error') && !query.has('code')) return;
    history.replaceState(history.state, '', location.pathname);
    const state = query.get('state') ?? '';
    const binding = sessionStorage.getItem(`erp.sso.${state}`);
    sessionStorage.removeItem(`erp.sso.${state}`);
    const authorization = query.get('code');
    const iss = query.get('iss');
    if (!binding || !authorization || query.has('error')) {
      setFailure('Single sign-on was cancelled or the request expired.');
      return;
    }
    void run(async () => {
      const result = await api.POST('/auth/sso/callback', {
        body: { state, binding, code: authorization, ...(iss ? { iss } : {}) },
      });
      if (!result.data) throw result.error;
      onSuccess(result.data);
    });
  }, [onSuccess]);

  function startSso() {
    void run(async () => {
      const { data, error } = await api.POST('/auth/sso/start');
      if (!data) throw error;
      sessionStorage.setItem(`erp.sso.${data.state}`, data.binding);
      location.assign(data.url);
    });
  }

  return (
    <main className="login-shell">
      <aside className="login-art">
        <Brand />
        <div className="login-copy">
          <h2>Financial control<span>.</span></h2>
          <p>Manage accounting, inventory and operations in one workspace.</p>
        </div>
        <Skyline />
      </aside>
      <Card className="login-form" padding={0}>
        <Stack>
          <Brand />
          <div className="login-intro">
            <Title order={1}>{activate ? 'Activate your account' : 'Sign in'}</Title>
            <Text c="dimmed">{activate ? 'Use your one-time code to set a new password.' : 'Access your ERP workspace.'}</Text>
          </div>
          {!options && !error && <Text>Loading sign-in methods…</Text>}
          {(failure || error) && <Alert color="red">{failure || errorMessage(error)}</Alert>}
          {options?.password && <form onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const result = activate
                ? await api.POST('/auth/activate', { body: { email, password, code } })
                : await api.POST('/auth/login', { body: { email, password } });
              if (!result.data) throw result.error;
              onSuccess(result.data);
            });
          }}>
            <Stack>
              <TextInput leftSection={<IconMail size={18} />} placeholder="you@company.com" required type="email" autoComplete="username" label="Email" value={email}
                onChange={(e) => setEmail(e.currentTarget.value)} />
              {activate && <PasswordInput required label="One-time activation code" autoComplete="one-time-code"
                description="Use the code issued by your administrator or the local setup file."
                value={code} onChange={(e) => setCode(e.currentTarget.value)} />}
              <PasswordInput leftSection={<IconLock size={18} />} placeholder={activate ? "Create a password" : "Enter your password"} required label={activate ? 'New password' : 'Password'}
                description={activate ? 'At least 12 characters' : undefined} minLength={activate ? 12 : 1}
                autoComplete={activate ? 'new-password' : 'current-password'} maxLength={256}
                value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
              <Button rightSection={<IconArrowRight size={18}/>} type="submit" loading={busy}>{activate ? 'Set password and sign in' : 'Sign in'}</Button>
              <Button type="button" variant="subtle" disabled={busy} onClick={() => {
                setActivate(!activate); setCode(''); setPassword(''); setFailure('');
              }}>{activate ? 'Back to sign in' : 'Activate account or reset password'}</Button>
            </Stack>
          </form>}
          {options?.sso && <Button variant="outline" loading={busy} onClick={startSso}>Sign in with SSO</Button>}
          {options && !options.sso && !options.password && <Alert>Ask your administrator to configure OpenID Connect.</Alert>}
          {options?.development && <>
            <Divider label="Development only" />
            <Group gap="xs">{['Accountant','Admin','Auditor'].map((label) =>
              <Button key={label} size="xs" variant="light" disabled={busy} onClick={() => void run(async () => {
                const result = await api.POST('/auth/dev-token', { body: { email: `dev-${label.toLowerCase()}@example.test` } });
                if (!result.data) throw result.error;
                onSuccess(result.data);
              })}>{label}</Button>)}</Group>
          </>}
        </Stack>
      </Card>
    </main>
  );
}

export function ChangePassword({ onSuccess }: Props) {
  const [opened, setOpened] = useState(false);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  return <>
    <Button variant="subtle" onClick={() => { setOpened(true); setFailure(''); }}>Change password</Button>
    <Modal opened={opened} onClose={() => setOpened(false)} title="Change password" centered>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        setBusy(true);
        try {
          const result = await api.POST('/auth/password', { body: {
            current: String(values.get('current')), password: String(values.get('password')),
          } });
          if (!result.data) throw result.error;
          onSuccess(result.data);
          setOpened(false);
        } catch (e) { setFailure(errorMessage(e)); } finally { setBusy(false); }
      }}>
        <Stack>
          <PasswordInput required label="Current password" name="current" autoComplete="current-password" />
          <PasswordInput required label="New password" name="password" autoComplete="new-password" minLength={12} maxLength={256}
            description="At least 12 characters. Other sessions will be signed out." />
          {failure && <Alert color="red">{failure}</Alert>}
          <Button type="submit" loading={busy}>Save password</Button>
        </Stack>
      </form>
    </Modal>
  </>;
}
