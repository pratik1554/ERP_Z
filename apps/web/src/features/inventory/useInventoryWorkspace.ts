import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type CreateItemRequest,
  type CreateStockEntryRequest,
  type CreateWarehouseRequest,
  type TenantRole,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';

export function useInventoryWorkspace(tenantId: string, role: TenantRole) {
  const queryClient = useQueryClient();
  const canWrite = role === 'tenant_admin' || role === 'accountant';

  const invalidateInventory = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['inventory-warehouses'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-items'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-balances'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
    ]);
  };

  const warehousesQuery = useQuery({
    queryKey: ['inventory-warehouses', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/warehouses');
      if (error) throw error;
      return data;
    },
  });

  const itemsQuery = useQuery({
    queryKey: ['inventory-items', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/items');
      if (error) throw error;
      return data;
    },
  });

  const balancesQuery = useQuery({
    queryKey: ['inventory-balances', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/balances');
      if (error) throw error;
      return data;
    },
  });

  const entriesQuery = useQuery({
    queryKey: ['inventory-entries', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/entries', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const warehouseKey = usePostingKey();
  const itemKey = usePostingKey();
  const entryKey = usePostingKey();

  const createWarehouseMutation = useMutation({
    mutationFn: async (input: CreateWarehouseRequest) => {
      const { data, error } = await api.POST('/inventory/warehouses', {
        params: { header: { 'Idempotency-Key': warehouseKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      warehouseKey.rotate();
      await invalidateInventory();
      notifications.show({
        color: 'green',
        title: 'Warehouse created',
        message: `${created.code} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Warehouse creation failed', message: errorMessage(error) });
    },
  });

  const createItemMutation = useMutation({
    mutationFn: async (input: CreateItemRequest) => {
      const { data, error } = await api.POST('/inventory/items', {
        params: { header: { 'Idempotency-Key': itemKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      itemKey.rotate();
      await invalidateInventory();
      notifications.show({
        color: 'green',
        title: 'Item created',
        message: `${created.sku} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Item creation failed', message: errorMessage(error) });
    },
  });

  const postEntryMutation = useMutation({
    mutationFn: async (input: CreateStockEntryRequest) => {
      const { data, error } = await api.POST('/inventory/entries', {
        params: { header: { 'Idempotency-Key': entryKey.current() } },
        body: {
          ...input,
          lines: input.lines.map(({ unitCost, ...line }) =>
            unitCost === undefined ? line : { ...line, unitCost },
          ),
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      entryKey.rotate();
      await invalidateInventory();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Stock entry replayed' : 'Stock entry posted',
        message: `Entry ${data.entry.entryNumber} (${data.entry.entryType}) committed to the ledger`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Stock posting failed', message: errorMessage(error) });
    },
  });

  const warehouses = warehousesQuery.data ?? [];
  const items = itemsQuery.data ?? [];
  const balances = balancesQuery.data ?? [];
  const entries = entriesQuery.data ?? [];
  const itemById = new Map(items.map((item) => [item.id, item]));
  const warehouseById = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse]));

  return {
    canWrite,
    warehousesQuery,
    itemsQuery,
    balancesQuery,
    entriesQuery,
    createWarehouseMutation,
    createItemMutation,
    postEntryMutation,
    warehouses,
    items,
    balances,
    entries,
    itemById,
    warehouseById,
  };
}
