import { useQuery } from '@tanstack/react-query';
import { Alert, Group, Select, Stack, Text } from '@mantine/core';
import { api, errorMessage } from '../../api/client';
import { display, preview } from './preview';

import { useState } from 'react';
import { TextInput, Checkbox } from '@mantine/core';
import { invoiceTaxOptions } from '@erp/contracts';
export function useTaxDetail() {
  const [supplier, setSupplier] = useState('');
  const [place, setPlace] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  function reset() {
    setEnabled(false);
    setSupplier('');
    setPlace('');
    setOverrides({});
  }
  function fields() {
    return {
      ...(enabled ? { gst: invoiceTaxOptions.gst.unwrap().parse({ supplier, place }) } : {}),
      ...(Object.keys(overrides).length ? { lineTaxes: overrides } : {}),
    };
  }
  return {
    supplier,
    setSupplier,
    place,
    setPlace,
    enabled,
    setEnabled,
    overrides,
    setOverrides,
    reset,
    fields,
  };
}

export function useTaxRates(tenantId: string) {
  return useQuery({
    queryKey: ['tax-rates', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/taxes/rates');
      if (error) throw error;
      return data;
    },
  });
}

export function TaxPicker({
  tenantId,
  date,
  lines,
  value,
  onChange,
  detail,
}: {
  tenantId: string;
  date: string;
  detail: ReturnType<typeof useTaxDetail>;
  lines: { id: string; description: string; quantity: string; price: string }[];
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  const rates = useTaxRates(tenantId);
  const active = (rates.data ?? []).filter(
    (r) => r.effectiveFrom <= date && (!r.effectiveTo || date <= r.effectiveTo),
  );
  const selected = active.find((r) => r.taxCodeId === value);
  const amounts = preview(
    lines.map((l) => ({ ...l, rate: active.find((r) => r.taxCodeId === detail.overrides[l.id])?.rate })),
    selected?.rate ?? '0',
  );
  return (
    <Stack gap="xs">
      {rates.error && <Alert color="red">{errorMessage(rates.error)}</Alert>}
      <Select
        label="Tax code"
        clearable
        searchable
        value={value}
        onChange={(v) => {
          detail.reset();
          onChange(v);
        }}
        placeholder="No tax"
        nothingFoundMessage="No effective rates for this date"
        data={active.map((r) => ({
          value: r.taxCodeId,
          label: r.code + ' · ' + display(r.rate) + '% · ' + r.name,
        }))}
      />
      {selected && (
        <>
          {lines.length > 1 &&
            lines.map((l, i) => (
              <Select
                key={l.id}
                label={String(i + 1) + ' · ' + l.description}
                data={active
                  .filter((r) => r.taxCodeId !== value)
                  .map((r) => ({ value: r.taxCodeId, label: r.code + ' · ' + display(r.rate) + '%' }))}
                placeholder={'Default · ' + selected.code}
                clearable
                value={detail.overrides[l.id] ?? null}
                onChange={(v) => {
                  const next = { ...detail.overrides };
                  if (v) next[l.id] = v;
                  else delete next[l.id];
                  detail.setOverrides(next);
                }}
              />
            ))}
          <Checkbox
            label="Indian GST · domestic goods in INR"
            checked={detail.enabled}
            onChange={(e) => detail.setEnabled(e.currentTarget.checked)}
          />
          {detail.enabled && (
            <>
              <Text size="xs">
                Enter verified two-digit GST state codes. Excludes SEZ, UTGST and special supplies.
              </Text>
              <Group grow>
                <TextInput
                  label="Supplier state"
                  maxLength={2}
                  value={detail.supplier}
                  onChange={(e) => detail.setSupplier(e.currentTarget.value)}
                />
                <TextInput
                  label="Place of supply"
                  maxLength={2}
                  value={detail.place}
                  onChange={(e) => detail.setPlace(e.currentTarget.value)}
                />
              </Group>
              <Text size="sm">
                {invoiceTaxOptions.gst.safeParse({ supplier: detail.supplier, place: detail.place }).success
                  ? detail.supplier === detail.place
                    ? 'CGST + SGST'
                    : 'IGST'
                  : 'Enter supported state codes before posting.'}
              </Text>
            </>
          )}
        </>
      )}
      {value && !selected ? (
        <Alert color="red">Select a valid rate for this date or clear the tax code.</Alert>
      ) : (
        lines.length > 0 && (
          <Group gap="md" justify="space-between">
            <Text size="sm">Subtotal {display(amounts.subtotal)}</Text>
            <Text size="sm">Tax {display(amounts.tax)}</Text>
            <Text size="sm" fw={700}>
              Total {display(amounts.total)}
            </Text>
          </Group>
        )
      )}
    </Stack>
  );
}
