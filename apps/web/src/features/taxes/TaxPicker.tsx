import { useQuery } from '@tanstack/react-query';
import { Alert, Group, Select, Stack, Text } from '@mantine/core';
import { api, errorMessage } from '../../api/client';
import { display, preview } from './preview';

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
}: {
  tenantId: string;
  date: string;
  lines: { quantity: string; price: string }[];
  value: string | null;
  onChange: (v: string | null) => void;
}) {
  const rates = useTaxRates(tenantId);
  const active = (rates.data ?? []).filter(
    (r) => r.effectiveFrom <= date && (!r.effectiveTo || date <= r.effectiveTo),
  );
  const selected = active.find((r) => r.taxCodeId === value);
  const amounts = preview(lines, selected?.rate ?? '0');
  return (
    <Stack gap="xs">
      {rates.error && <Alert color="red">{errorMessage(rates.error)}</Alert>}
      <Select
        label="Tax code"
        clearable
        searchable
        value={value}
        onChange={onChange}
        placeholder="No tax"
        nothingFoundMessage="No effective rates for this date"
        data={active.map((r) => ({
          value: r.taxCodeId,
          label: r.code + ' · ' + display(r.rate) + '% · ' + r.name,
        }))}
      />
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
