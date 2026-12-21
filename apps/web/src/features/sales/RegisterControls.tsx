import { useState } from 'react';
import { Button, Checkbox, Group, Text, TextInput } from '@mantine/core';

export function useRegister() {
  const [filter, set] = useState({ offset: 0, search: '', onlyOpen: false });
  return { filter, set, query: { limit: 25, offset: filter.offset, search: filter.search } };
}

export function RegisterControls({
  label,
  register,
  count,
  openLabel,
}: {
  label: string;
  register: ReturnType<typeof useRegister>;
  count: number;
  openLabel?: string;
}) {
  const { filter, set } = register;
  return (
    <Group my="sm" align="end">
      <TextInput
        label={label}
        type="search"
        maxLength={100}
        value={filter.search}
        onChange={(e) => set({ ...filter, search: e.currentTarget.value, offset: 0 })}
      />
      {openLabel && (
        <Checkbox
          label={openLabel}
          checked={filter.onlyOpen}
          onChange={(e) => set({ ...filter, onlyOpen: e.currentTarget.checked, offset: 0 })}
        />
      )}
      <Button
        variant="default"
        disabled={!filter.offset}
        onClick={() => set({ ...filter, offset: filter.offset - 25 })}
      >
        Previous
      </Button>
      <Text size="sm">Page {1 + filter.offset / 25}</Text>
      <Button
        variant="default"
        disabled={count < 25}
        onClick={() => set({ ...filter, offset: filter.offset + 25 })}
      >
        Next
      </Button>
    </Group>
  );
}
