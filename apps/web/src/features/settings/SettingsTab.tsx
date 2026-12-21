import { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Modal,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TenantRole } from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';

type Kind = 'customers' | 'suppliers' | 'items' | 'warehouses';
const kinds: { value: Kind; label: string }[] = [
  { value: 'customers', label: 'Customers' },
  { value: 'suppliers', label: 'Suppliers' },
  { value: 'items', label: 'Items' },
  { value: 'warehouses', label: 'Warehouses' },
];
interface Row {
  values: Record<string, unknown>;
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  version: number;
  detail: string;
}
interface Field {
  key: string;
  label: string;
  value: string;
  placeholder?: string;
}
const show = (value: unknown) => (value === null || value === undefined ? '' : String(value));

export function SettingsTab({ tenantId, role }: { tenantId: string; role: TenantRole }) {
  const canMaintain = role === 'tenant_admin' || role === 'accountant';
  const isAdmin = role === 'tenant_admin';
  return (
    <Stack>
      <TenantProfileCard tenantId={tenantId} canEdit={isAdmin} />
      <AccountsCard tenantId={tenantId} canEdit={isAdmin} />
      <MasterRecordsCard tenantId={tenantId} canEdit={canMaintain} />
    </Stack>
  );
}

function TenantProfileCard({ tenantId, canEdit }: { tenantId: string; canEdit: boolean }) {
  const cache = useQueryClient();
  const key = usePostingKey();
  const profile = useQuery({
    queryKey: ['tenant-profile', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/tenant');
      if (error) throw error;
      return data;
    },
  });
  const [fields, setFields] = useState<Record<string, string>>({});
  useEffect(() => {
    const p = profile.data;
    if (p) {
      setFields({
        approvalThreshold: show(p.approvalThreshold), name: p.name, legalName: show(p.legalName), taxId: show(p.taxId), email: show(p.email),
        phone: show(p.phone), addressLine1: show(p.addressLine1), addressLine2: show(p.addressLine2),
        city: show(p.city), state: show(p.state), postalCode: show(p.postalCode), country: show(p.country),
      });
    }
  }, [profile.data]);
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PATCH('/tenant', {
        params: { header: { 'Idempotency-Key': key.current() } },
        body: {
          expectedVersion: profile.data!.version,
          ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.trim() === '' ? null : v])),
          name: fields.name?.trim() || profile.data!.name,
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      key.rotate();
      await cache.invalidateQueries({ queryKey: ['tenant-profile'] });
      notifications.show({ color: 'green', message: 'Company profile saved' });
    },
    onError: (error) => notifications.show({ color: 'red', title: 'Could not save profile', message: errorMessage(error) }),
  });
  const inputs: [string, string][] = [
    ['name', 'Company name'], ['legalName', 'Legal name'], ['taxId', 'Tax ID (GSTIN)'],
    ['email', 'Email'], ['phone', 'Phone'], ['addressLine1', 'Address line 1'],
    ['addressLine2', 'Address line 2'], ['city', 'City'], ['state', 'State'],
    ['postalCode', 'Postal code'], ['country', 'Country (2 letters)'],
    ['approvalThreshold', 'Independent order approval from (blank to disable)'],
  ];
  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={3}>Company profile</Title>
          <Text size="sm" c="dimmed">Legal identity printed on documents and used for tax determination.</Text>
        </div>
        {profile.data && <Badge variant="light">Version {profile.data.version}</Badge>}
      </Group>
      {profile.error && <Alert color="red">{errorMessage(profile.error)}</Alert>}
      {profile.isLoading && <Text>Loading company profile…</Text>}
      {profile.data && (
        <>
          <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
            {inputs.map(([name, label]) => (
              <TextInput
                key={name}
                label={label}
                disabled={!canEdit}
                maxLength={name === 'country' ? 2 : 200}
                value={fields[name] ?? ''}
                onChange={(e) => setFields({ ...fields, [name]: e.currentTarget.value })}
              />
            ))}
          </SimpleGrid>
          {save.error && <Alert color="red" mt="sm">{errorMessage(save.error)}</Alert>}
          {canEdit && (
            <Group mt="md">
              <Button loading={save.isPending} onClick={() => save.mutate()}>Save profile</Button>
            </Group>
          )}
        </>
      )}
    </Card>
  );
}

function AccountsCard({ tenantId, canEdit }: { tenantId: string; canEdit: boolean }) {
  const cache = useQueryClient();
  const createKey = usePostingKey();
  const editKey = usePostingKey();
  const accounts = useQuery({
    queryKey: ['accounts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/accounts');
      if (error) throw error;
      return data;
    },
  });
  const [editing, setEditing] = useState<{ id: string; version: number; name: string; isActive: boolean }>();
  const [draft, setDraft] = useState({ code: '', name: '', type: 'asset' as 'asset' | 'liability' | 'equity' | 'revenue' | 'expense', description: '' });
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/accounts', {
        params: { header: { 'Idempotency-Key': createKey.current() } },
        body: { code: draft.code.trim(), name: draft.name.trim(), type: draft.type, description: draft.description.trim() || null },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      createKey.rotate();
      setDraft({ code: '', name: '', type: 'asset', description: '' });
      await cache.invalidateQueries({ queryKey: ['accounts'] });
      notifications.show({ color: 'green', message: 'Account created' });
    },
    onError: (error) => notifications.show({ color: 'red', title: 'Could not create account', message: errorMessage(error) }),
  });
  const update = useMutation({
    mutationFn: async (input: { id: string; version: number; name: string; isActive: boolean }) => {
      const { data, error } = await api.PATCH('/accounts/{id}', {
        params: { path: { id: input.id }, header: { 'Idempotency-Key': editKey.current() } },
        body: { expectedVersion: input.version, name: input.name, isActive: input.isActive },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      editKey.rotate();
      setEditing(undefined);
      await cache.invalidateQueries({ queryKey: ['accounts'] });
      notifications.show({ color: 'green', message: 'Account updated' });
    },
    onError: (error) => notifications.show({ color: 'red', title: 'Could not update account', message: errorMessage(error) }),
  });
  const list = accounts.data ?? [];
  return (
    <Card>
      <Title order={3}>Chart of accounts</Title>
      <Text size="sm" c="dimmed" mb="sm">
        Standard posting codes stay in place. Add or rename accounts for reporting; only administrators can change the chart.
      </Text>
      {accounts.error && <Alert color="red">{errorMessage(accounts.error)}</Alert>}
      <Table.ScrollContainer minWidth={560}>
        <Table striped highlightOnHover>
          <Table.Thead>
            <Table.Tr>{['Code', 'Name', 'Type', 'Status', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {list.map((a) => (
              <Table.Tr key={a.id}>
                <Table.Td>{a.code}</Table.Td>
                <Table.Td>{a.name}</Table.Td>
                <Table.Td><Badge variant="light">{a.type}</Badge></Table.Td>
                <Table.Td><Badge color={a.isActive ? 'teal' : 'gray'}>{a.isActive ? 'Active' : 'Inactive'}</Badge></Table.Td>
                <Table.Td>
                  {canEdit && (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      onClick={() => {
                        editKey.rotate();
                        setEditing({ id: a.id, version: a.version ?? 1, name: a.name, isActive: a.isActive });
                      }}
                    >
                      Edit
                    </Button>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {canEdit && (
        <SimpleGrid cols={{ base: 1, sm: 5 }} mt="md">
          <TextInput label="Code" value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.currentTarget.value })} />
          <TextInput label="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })} />
          <TextInput label="Type" value={draft.type} onChange={(e) => setDraft({ ...draft, type: e.currentTarget.value as typeof draft.type })} />
          <TextInput label="Description" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.currentTarget.value })} />
          <Button mt="auto" variant="light" loading={create.isPending}
            disabled={!draft.code.trim() || !draft.name.trim()} onClick={() => create.mutate()}>
            Add account
          </Button>
        </SimpleGrid>
      )}
      <Modal opened={editing !== undefined} onClose={() => !update.isPending && setEditing(undefined)} title="Edit account" centered>
        {editing && (
          <Stack>
            <TextInput label="Name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.currentTarget.value })} />
            <Checkbox label="Active" checked={editing.isActive} onChange={(e) => setEditing({ ...editing, isActive: e.currentTarget.checked })} />
            {update.error && <Alert color="red">{errorMessage(update.error)}</Alert>}
            <Button loading={update.isPending} disabled={!editing.name.trim()} onClick={() => update.mutate(editing)}>Save</Button>
          </Stack>
        )}
      </Modal>
    </Card>
  );
}

function MasterRecordsCard({ tenantId, canEdit }: { tenantId: string; canEdit: boolean }) {
  const cache = useQueryClient();
  const editKey = usePostingKey();
  const [kind, setKind] = useState<Kind>('customers');
  const [editing, setEditing] = useState<{ row: Row; fields: Field[]; active: boolean }>();
  const query = useQuery({
    queryKey: ['master-records', tenantId, kind],
    queryFn: async () => {
      const rows: Row[] = [];
      if (kind === 'customers') {
        const { data, error } = await api.GET('/sales/customers');
        if (error) throw error;
        rows.push(...data.map((c) => ({ id: c.id, code: c.code, name: c.name, isActive: c.isActive, version: c.version,
          values: c, detail: [c.email, c.city, c.taxId].filter(Boolean).join(' · ') })));
      } else if (kind === 'suppliers') {
        const { data, error } = await api.GET('/procurement/suppliers');
        if (error) throw error;
        rows.push(...data.map((s) => ({ id: s.id, code: s.code, name: s.name, isActive: s.isActive, version: s.version,
          values: s, detail: [s.email, s.city, s.taxId].filter(Boolean).join(' · ') })));
      } else if (kind === 'items') {
        const { data, error } = await api.GET('/inventory/items');
        if (error) throw error;
        rows.push(...data.map((i) => ({ id: i.id, code: i.sku, name: i.name, isActive: i.isActive, version: i.version,
          values: i, detail: [i.category, i.hsnSac, i.unit].filter(Boolean).join(' · ') })));
      } else {
        const { data, error } = await api.GET('/inventory/warehouses');
        if (error) throw error;
        rows.push(...data.map((w) => ({ id: w.id, code: w.code, name: w.name, isActive: w.isActive, version: w.version,
          values: w, detail: [w.city, w.state, w.phone].filter(Boolean).join(' · ') })));
      }
      return rows;
    },
  });
  const update = useMutation({
    mutationFn: async (input: { kind: Kind; id: string; expectedVersion: number; body: Record<string, unknown> }) => {
      const params = { path: { id: input.id }, header: { 'Idempotency-Key': editKey.current() } };
      const body = { expectedVersion: input.expectedVersion, ...input.body } as never;
      const result = (
        input.kind === 'customers' ? await api.PATCH('/sales/customers/{id}', { params, body })
        : input.kind === 'suppliers' ? await api.PATCH('/procurement/suppliers/{id}', { params, body })
        : input.kind === 'items' ? await api.PATCH('/inventory/items/{id}', { params, body })
        : await api.PATCH('/inventory/warehouses/{id}', { params, body })
      ) as { data?: unknown; error?: unknown };
      if (result.error) throw result.error;
      return result.data;
    },
    onSuccess: async () => {
      editKey.rotate();
      setEditing(undefined);
      await Promise.all(['master-records','sales-customers','suppliers','inventory-items','inventory-warehouses']
        .map(name=>cache.invalidateQueries({queryKey:[name]})));
      notifications.show({ color: 'green', message: 'Record updated' });
    },
    onError: (error) => notifications.show({ color: 'red', title: 'Could not update record', message: errorMessage(error) }),
  });
  function open(row: Row) {
    editKey.rotate();
    const fields: Field[] =
      kind === 'customers' || kind === 'suppliers'
        ? [
            { key: 'name', label: 'Name', value: row.name },
            { key: 'email', label: 'Email', value: '' },
            ...(kind==='customers'?[{key:'creditLimit',label:'Credit limit (blank for unlimited)',value:''}]:[]),
            { key: 'phone', label: 'Phone', value: '' },
            { key: 'taxId', label: 'Tax ID (GSTIN)', value: '' },
            { key: 'city', label: 'City', value: '' },
            { key: 'state', label: 'State', value: '' },
          ]
        : kind === 'items'
          ? [
              { key: 'name', label: 'Name', value: row.name },
              { key: 'unit', label: 'Unit', value: '' },
              { key: 'category', label: 'Category', value: '' },
              { key: 'hsnSac', label: 'HSN / SAC', value: '' },
              { key: 'barcode', label: 'Barcode', value: '' },
              { key: 'reorderLevel', label: 'Reorder level', value: '' },
            ]
          : [
              { key: 'name', label: 'Name', value: row.name },
              { key: 'city', label: 'City', value: '' },
              { key: 'state', label: 'State', value: '' },
              { key: 'phone', label: 'Phone', value: '' },
            ];
    for (const field of fields) field.value = String(row.values[field.key] ?? '');
    setEditing({ row, fields, active: row.isActive });
  }
  const rows = query.data ?? [];
  return (
    <Card>
      <Group justify="space-between" mb="sm">
        <div>
          <Title order={3}>Master records</Title>
          <Text size="sm" c="dimmed">Edit names, contact and localization fields. Changes are audited and version-checked.</Text>
        </div>
        <SegmentedControl value={kind} onChange={(v) => setKind(v as Kind)} data={kinds} />
      </Group>
      {query.error && <Alert color="red">{errorMessage(query.error)}</Alert>}
      {query.isLoading ? <Text>Loading records…</Text> : (
        <Table.ScrollContainer minWidth={560}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>{['Code', 'Name', 'Details', 'Status', ''].map((h) => <Table.Th key={h}>{h}</Table.Th>)}</Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((row) => (
                <Table.Tr key={row.id}>
                  <Table.Td>{row.code}</Table.Td>
                  <Table.Td>{row.name}</Table.Td>
                  <Table.Td><Text size="sm" c="dimmed">{row.detail || '—'}</Text></Table.Td>
                  <Table.Td><Badge color={row.isActive ? 'teal' : 'gray'}>{row.isActive ? 'Active' : 'Inactive'}</Badge></Table.Td>
                  <Table.Td>
                    {canEdit && <Button size="compact-xs" variant="subtle" onClick={() => open(row)}>Edit</Button>}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
      <Modal opened={editing !== undefined} onClose={() => !update.isPending && setEditing(undefined)} title={`Edit ${kind}`} centered>
        {editing && (
          <Stack>
            {editing.fields.map((field, index) => (
              <TextInput
                key={field.key}
                label={field.label}
                value={field.value}
                onChange={(e) => {
                  const fields = [...editing.fields];
                  fields[index] = { ...field, value: e.currentTarget.value };
                  setEditing({ ...editing, fields });
                }}
              />
            ))}
            <Checkbox label="Active" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.currentTarget.checked })} />
            {update.error && <Alert color="red">{errorMessage(update.error)}</Alert>}
            <Button
              loading={update.isPending}
              onClick={() =>
                update.mutate({
                  kind,
                  id: editing.row.id,
                  expectedVersion: editing.row.version,
                  body: {
                    isActive: editing.active,
                    ...Object.fromEntries(editing.fields.filter(f=>f.value.trim()!==String(editing.row.values[f.key]??"")).map((f) => [f.key, f.value.trim() === '' ? null : f.value.trim()])),
                  },
                })
              }
            >
              Save
            </Button>
          </Stack>
        )}
      </Modal>
    </Card>
  );
}