import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Textarea,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Employee, TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { today } from '../../utils/dates';
import { formatMoney } from '../../utils/money';

const statusColor: Record<string, string> = { active: 'teal', on_leave: 'yellow', terminated: 'gray' };
const leaveColor: Record<string, string> = { pending: 'yellow', approved: 'teal', rejected: 'red' };

export function HrTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const canWrite = role === 'tenant_admin' || role === 'accountant';
  return (
    <Stack>
      <EmployeesCard tenantId={tenantId} canWrite={canWrite} />
      <LeaveCard tenantId={tenantId} canWrite={canWrite} />
      <PayrollCard tenantId={tenantId} canWrite={canWrite} />
    </Stack>
  );
}

function EmployeesCard({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const cache = useQueryClient();
  const createKey = usePostingKey();
  const editKey = usePostingKey();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Employee>();
  const [draft, setDraft] = useState({ name: '', monthlyGross: '', status: 'active', isActive: true });
  const employees = useQuery({
    queryKey: ['hr-employees', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/hrms/employees');
      if (error) throw error;
      return data;
    },
  });
  const invalidate = () => cache.invalidateQueries({ queryKey: ['hr-employees'] });
  const create = useMutation({
    mutationFn: async (values: Record<string, string>) => {
      const { data, error } = await api.POST('/hrms/employees', {
        params: { header: { 'Idempotency-Key': createKey.current() } },
        body: {
          code: values.code ?? '', name: values.name ?? '', email: values.email || null,
          phone: values.phone || null, department: values.department || null,
          designation: values.designation || null, joinedDate: values.joinedDate ?? today(),
          monthlyGross: values.monthlyGross ?? '0',
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      createKey.rotate();
      setCreating(false);
      await invalidate();
      notifications.show({ color: 'green', message: 'Employee created' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not create employee', message: errorMessage(e) }),
  });
  const update = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PATCH('/hrms/employees/{id}', {
        params: { path: { id: editing!.id }, header: { 'Idempotency-Key': editKey.current() } },
        body: {
          expectedVersion: editing!.version,
          ...(draft.name ? { name: draft.name } : {}),
          ...(draft.monthlyGross ? { monthlyGross: draft.monthlyGross } : {}),
          status: draft.status as 'active' | 'on_leave' | 'terminated', isActive: draft.isActive,
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      editKey.rotate();
      setEditing(undefined);
      await invalidate();
      notifications.show({ color: 'green', message: 'Employee updated' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not update employee', message: errorMessage(e) }),
  });
  const list = employees.data ?? [];
  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={3}>Employees</Title>
          <Text size="sm" c="dimmed">Active employees are included in payroll generation.</Text>
        </div>
        {canWrite && <Button onClick={() => { createKey.rotate(); setCreating(true); }}>Add employee</Button>}
      </Group>
      {employees.error && <Alert color="red">{errorMessage(employees.error)}</Alert>}
      {employees.isLoading ? <Text>Loading employees…</Text> : list.length === 0 ? (
        <Text c="dimmed" size="sm">No employees yet. Add the first employee to run payroll.</Text>
      ) : (
        <Table.ScrollContainer minWidth={720}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>{['Code', 'Name', 'Department', 'Monthly gross', 'Status', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.map((e) => (
                <Table.Tr key={e.id}>
                  <Table.Td>{e.code}</Table.Td>
                  <Table.Td>{e.name}<Text size="xs" c="dimmed">{e.designation ?? ''}</Text></Table.Td>
                  <Table.Td>{e.department ?? '—'}</Table.Td>
                  <Table.Td className="numeric-cell">{formatMoney(e.monthlyGross)}</Table.Td>
                  <Table.Td><Badge color={statusColor[e.status] ?? 'gray'}>{e.status.replace('_', ' ')}</Badge></Table.Td>
                  <Table.Td>
                    {canWrite && (
                      <Button size="compact-xs" variant="subtle" onClick={() => {
                        editKey.rotate();
                        setDraft({ name: e.name, monthlyGross: e.monthlyGross, status: e.status, isActive: e.isActive });
                        setEditing(e);
                      }}>Edit</Button>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal opened={creating} onClose={() => !create.isPending && setCreating(false)} title="Add employee" centered>
        <form onSubmit={(ev) => {
          ev.preventDefault();
          const values = Object.fromEntries(new FormData(ev.currentTarget).entries()) as Record<string, string>;
          create.mutate(values);
        }}>
          <Stack>
            <TextInput required name="code" label="Employee code" maxLength={20} />
            <TextInput required name="name" label="Full name" maxLength={160} />
            <Group grow>
              <TextInput name="email" label="Email" type="email" />
              <TextInput name="phone" label="Phone" />
            </Group>
            <Group grow>
              <TextInput name="department" label="Department" />
              <TextInput name="designation" label="Designation" />
            </Group>
            <Group grow>
              <TextInput required name="joinedDate" label="Joined date" type="date" defaultValue={today()} />
              <TextInput required name="monthlyGross" label="Monthly gross (INR)" inputMode="decimal" placeholder="50000" />
            </Group>
            {create.error && <Alert color="red">{errorMessage(create.error)}</Alert>}
            <Button type="submit" loading={create.isPending}>Create employee</Button>
          </Stack>
        </form>
      </Modal>
      <Modal opened={editing !== undefined} onClose={() => !update.isPending && setEditing(undefined)} title="Edit employee" centered>
        <Stack>
          <TextInput label="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })} />
          <TextInput label="Monthly gross (INR)" inputMode="decimal" value={draft.monthlyGross}
            onChange={(e) => setDraft({ ...draft, monthlyGross: e.currentTarget.value })} />
          <Select label="Status" data={['active', 'on_leave', 'terminated']} value={draft.status}
            onChange={(v) => setDraft({ ...draft, status: v ?? 'active' })} allowDeselect={false} />
          <Checkbox label="Active (included in payroll)" checked={draft.isActive}
            onChange={(e) => setDraft({ ...draft, isActive: e.currentTarget.checked })} />
          {update.error && <Alert color="red">{errorMessage(update.error)}</Alert>}
          <Button loading={update.isPending} onClick={() => update.mutate()}>Save changes</Button>
        </Stack>
      </Modal>
    </Card>
  );
}

function LeaveCard({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const cache = useQueryClient();
  const createKey = usePostingKey();
  const decideKey = usePostingKey();
  const [creating, setCreating] = useState(false);
  const employees = useQuery({
    queryKey: ['hr-employees', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/hrms/employees');
      if (error) throw error;
      return data;
    },
  });
  const requests = useQuery({
    queryKey: ['hr-leave', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/hrms/leave-requests', { params: { query: { limit: 50 } } });
      if (error) throw error;
      return data;
    },
  });
  const invalidate = () => cache.invalidateQueries({ queryKey: ['hr-leave'] });
  const create = useMutation({
    mutationFn: async (values: Record<string, string>) => {
      const { data, error } = await api.POST('/hrms/leave-requests', {
        params: { header: { 'Idempotency-Key': createKey.current() } },
        body: {
          employeeId: values.employeeId ?? '', leaveType: values.leaveType as 'annual' | 'sick' | 'casual' | 'other',
          fromDate: values.fromDate ?? today(), toDate: values.toDate ?? today(), reason: values.reason ?? '',
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      createKey.rotate();
      setCreating(false);
      await invalidate();
      notifications.show({ color: 'green', message: 'Leave requested' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not request leave', message: errorMessage(e) }),
  });
  const decide = useMutation({
    mutationFn: async (input: { id: string; decision: 'approve' | 'reject' }) => {
      const { data, error } = await api.POST('/hrms/leave-requests/{id}/decide', {
        params: { path: { id: input.id }, header: { 'Idempotency-Key': decideKey.current() } },
        body: { decision: input.decision, reason: null },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      decideKey.rotate();
      await invalidate();
      notifications.show({ color: 'green', message: 'Leave decision recorded' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not decide leave', message: errorMessage(e) }),
  });
  const list = requests.data ?? [];
  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={3}>Leave requests</Title>
          <Text size="sm" c="dimmed">Working days are counted Monday–Friday. Approvals are audited.</Text>
        </div>
        {canWrite && <Button onClick={() => { createKey.rotate(); setCreating(true); }}>Request leave</Button>}
      </Group>
      {requests.error && <Alert color="red">{errorMessage(requests.error)}</Alert>}
      {requests.isLoading ? <Text>Loading leave requests…</Text> : list.length === 0 ? (
        <Text c="dimmed" size="sm">No leave requests yet.</Text>
      ) : (
        <Table.ScrollContainer minWidth={720}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>{['Employee', 'Type', 'Dates', 'Workdays', 'Status', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.map((r) => (
                <Table.Tr key={r.id}>
                  <Table.Td>{r.employeeName}</Table.Td>
                  <Table.Td><Badge variant="light">{r.leaveType}</Badge></Table.Td>
                  <Table.Td>{r.fromDate} → {r.toDate}</Table.Td>
                  <Table.Td className="numeric-cell">{r.workdays}</Table.Td>
                  <Table.Td><Badge color={leaveColor[r.status] ?? 'gray'}>{r.status}</Badge></Table.Td>
                  <Table.Td>
                    {canWrite && r.status === 'pending' && (
                      <Group gap="xs">
                        <Button size="compact-xs" variant="light" color="teal" loading={decide.isPending}
                          onClick={() => decide.mutate({ id: r.id, decision: 'approve' })}>Approve</Button>
                        <Button size="compact-xs" variant="light" color="red" loading={decide.isPending}
                          onClick={() => decide.mutate({ id: r.id, decision: 'reject' })}>Reject</Button>
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal opened={creating} onClose={() => !create.isPending && setCreating(false)} title="Request leave" centered>
        <form onSubmit={(ev) => {
          ev.preventDefault();
          const values = Object.fromEntries(new FormData(ev.currentTarget).entries()) as Record<string, string>;
          const employee = (employees.data ?? []).find((e) => e.id === values.employeeId);
          create.mutate({ ...values, employeeId: employee?.id ?? values.employeeId ?? '' });
        }}>
          <Stack>
            <Select required name="employeeId" label="Employee" placeholder="Select employee"
              data={(employees.data ?? []).map((e) => ({ value: e.id, label: `${e.code} · ${e.name}` }))} />
            <Select required name="leaveType" label="Leave type" defaultValue="annual"
              data={['annual', 'sick', 'casual', 'other']} allowDeselect={false} />
            <Group grow>
              <TextInput required name="fromDate" label="From" type="date" defaultValue={today()} />
              <TextInput required name="toDate" label="To" type="date" defaultValue={today()} />
            </Group>
            <Textarea required name="reason" label="Reason" minRows={2} />
            {create.error && <Alert color="red">{errorMessage(create.error)}</Alert>}
            <Button type="submit" loading={create.isPending}>Submit request</Button>
          </Stack>
        </form>
      </Modal>
    </Card>
  );
}

function PayrollCard({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const cache = useQueryClient();
  const generateKey = usePostingKey();
  const postKey = usePostingKey();
  const [month, setMonth] = useState(today().slice(0, 7));
  const [payDate, setPayDate] = useState(today());
  const [selected, setSelected] = useState<string>();
  const runs = useQuery({
    queryKey: ['hr-payroll', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/hrms/payroll-runs');
      if (error) throw error;
      return data;
    },
  });
  const invalidate = () => Promise.all([
    cache.invalidateQueries({ queryKey: ['hr-payroll'] }),
    cache.invalidateQueries({ queryKey: ['trial-balance'] }),
    cache.invalidateQueries({ queryKey: ['journals'] }),
  ]);
  const generate = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/hrms/payroll-runs', {
        params: { header: { 'Idempotency-Key': generateKey.current() } },
        body: { month },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (run) => {
      generateKey.rotate();
      setSelected(run.id);
      await invalidate();
      notifications.show({ color: 'green', message: `Payroll for ${run.month} generated` });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not generate payroll', message: errorMessage(e) }),
  });
  const post = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await api.POST('/hrms/payroll-runs/{id}/post', {
        params: { path: { id }, header: { 'Idempotency-Key': postKey.current() } },
        body: { payDate },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      postKey.rotate();
      await invalidate();
      notifications.show({ color: 'green', message: 'Payroll posted to the ledger' });
    },
    onError: (e) => notifications.show({ color: 'red', title: 'Could not post payroll', message: errorMessage(e) }),
  });
  const list = runs.data ?? [];
  const active = list.find((r) => r.id === selected) ?? list[0];
  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={3}>Payroll</Title>
          <Text size="sm" c="dimmed">Draft payslips use simplified PF, ESI, professional tax and TDS. Posting debits salaries and credits statutory payables and net bank pay.</Text>
        </div>
        {canWrite && (
          <Group align="end">
            <TextInput label="Month" type="month" value={month} onChange={(e) => setMonth(e.currentTarget.value)} w={150} />
            <Button variant="light" loading={generate.isPending} disabled={!month} onClick={() => generate.mutate()}>Generate</Button>
          </Group>
        )}
      </Group>
      {runs.error && <Alert color="red">{errorMessage(runs.error)}</Alert>}
      {generate.error && <Alert color="red" mt="sm">{errorMessage(generate.error)}</Alert>}
      {runs.isLoading ? <Text>Loading payroll runs…</Text> : list.length === 0 ? (
        <Text c="dimmed" size="sm">No payroll runs yet. Active employees with a joined date in the month are included.</Text>
      ) : (
        <>
          <Table.ScrollContainer minWidth={760}>
            <Table striped highlightOnHover>
              <Table.Thead>
                <Table.Tr>{['Month', 'Gross', 'Deductions', 'Net pay', 'Status', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {list.map((r) => (
                  <Table.Tr key={r.id}>
                    <Table.Td>{r.month}</Table.Td>
                    <Table.Td className="numeric-cell">{formatMoney(r.grossTotal)}</Table.Td>
                    <Table.Td className="numeric-cell">{formatMoney(String(Number(r.pfTotal) + Number(r.esiTotal) + Number(r.ptTotal) + Number(r.tdsTotal)))}</Table.Td>
                    <Table.Td className="numeric-cell">{formatMoney(r.netTotal)}</Table.Td>
                    <Table.Td><Badge color={r.status === 'posted' ? 'teal' : 'yellow'}>{r.status}</Badge></Table.Td>
                    <Table.Td>
                      <Group gap="xs">
                        <Button size="compact-xs" variant="subtle" onClick={() => setSelected(r.id)}>Payslips</Button>
                        {canWrite && r.status === 'draft' && (
                          <Button size="compact-xs" variant="light" color="teal" loading={post.isPending}
                            onClick={() => { postKey.rotate(); post.mutate(r.id); }}>Post</Button>
                        )}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {canWrite && active?.status === 'draft' && (
            <Group mt="sm">
              <TextInput label="Pay date" type="date" value={payDate} onChange={(e) => setPayDate(e.currentTarget.value)} w={170} />
              <Text size="sm" c="dimmed">Used when posting the draft run above.</Text>
            </Group>
          )}
          {active && (
            <>
              <Title order={4} mt="md" mb="sm">Payslips · {active.month}</Title>
              <Table.ScrollContainer minWidth={760}>
                <Table striped>
                  <Table.Thead>
                    <Table.Tr>{['Employee', 'Gross', 'PF', 'ESI', 'PT', 'TDS', 'Net'].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {active.payslips.map((p) => (
                      <Table.Tr key={p.id}>
                        <Table.Td>{p.employeeCode} · {p.employeeName}</Table.Td>
                        <Table.Td className="numeric-cell">{formatMoney(p.gross)}</Table.Td>
                        <Table.Td className="numeric-cell">{formatMoney(p.pf)}</Table.Td>
                        <Table.Td className="numeric-cell">{formatMoney(p.esi)}</Table.Td>
                        <Table.Td className="numeric-cell">{formatMoney(p.professionalTax)}</Table.Td>
                        <Table.Td className="numeric-cell">{formatMoney(p.tds)}</Table.Td>
                        <Table.Td className="numeric-cell" fw={600}>{formatMoney(p.net)}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </>
          )}
        </>
      )}
      {post.error && <Alert color="red" mt="sm">{errorMessage(post.error)}</Alert>}
    </Card>
  );
}