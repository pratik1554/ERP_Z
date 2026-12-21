import { useState } from 'react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type CreateGoodsReceiptRequest,
  type CreatePurchaseOrderRequest,
  type CreateSupplierRequest,
  type PurchaseOrder,
  type TenantRole,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';

export function useProcurementWorkspace(tenantId: string, role: TenantRole) {
  const queryClient = useQueryClient();
  const canWrite = role === 'tenant_admin' || role === 'accountant';
  const [receiveTarget, setReceiveTarget] = useState<PurchaseOrder>();
  const [cancelTarget, setCancelTarget] = useState<PurchaseOrder>();

  const invalidateProcurement = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['procurement-suppliers'] }),
      queryClient.invalidateQueries({ queryKey: ['procurement-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['procurement-receipts'] }),
      queryClient.invalidateQueries({ queryKey: ['ap-unbilled'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-balances'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
      queryClient.invalidateQueries({ queryKey: ['adjustment-sources'] }),
    ]);
  };

  const suppliersQuery = useQuery({
    queryKey: ['procurement-suppliers', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/suppliers');
      if (error) throw error;
      return data;
    },
  });

  const ordersQuery = useQuery({
    queryKey: ['procurement-orders', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/purchase-orders', {
        params: { query: { limit: 25 } },
      });
      if (error) throw error;
      return data;
    },
  });

  const receiptsQuery = useQuery({
    queryKey: ['procurement-receipts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/procurement/goods-receipts', {
        params: { query: { limit: 25 } },
      });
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

  const warehousesQuery = useQuery({
    queryKey: ['inventory-warehouses', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/inventory/warehouses');
      if (error) throw error;
      return data;
    },
  });

  const supplierKey = usePostingKey();
  const orderKey = usePostingKey();
  const approveKey = usePostingKey();
  const cancelKey = usePostingKey();
  const receiveKey = usePostingKey();

  const createSupplierMutation = useMutation({
    mutationFn: async (input: CreateSupplierRequest) => {
      const { data, error } = await api.POST('/procurement/suppliers', {
        params: { header: { 'Idempotency-Key': supplierKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      supplierKey.rotate();
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: 'Supplier created',
        message: `${created.code} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Supplier creation failed', message: errorMessage(error) });
    },
  });

  const createOrderMutation = useMutation({
    mutationFn: async (input: CreatePurchaseOrderRequest) => {
      const { data, error } = await api.POST('/procurement/purchase-orders', {
        params: { header: { 'Idempotency-Key': orderKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      orderKey.rotate();
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Purchase order replayed' : 'Purchase order created',
        message: `Order ${data.order.fiscalYear}-${data.order.orderNumber} saved as draft`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Order creation failed', message: errorMessage(error) });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await api.POST('/procurement/purchase-orders/{id}/approve', {
        params: { path: { id: orderId }, header: { 'Idempotency-Key': approveKey.current() } },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      approveKey.rotate();
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: 'Purchase order approved',
        message: `Order ${order.fiscalYear}-${order.orderNumber} can now receive goods`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Approval failed', message: errorMessage(error) });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await api.POST('/procurement/purchase-orders/{id}/cancel', {
        params: { path: { id: input.orderId }, header: { 'Idempotency-Key': cancelKey.current() } },
        body: { reason: input.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      cancelKey.rotate();
      setCancelTarget(undefined);
      await invalidateProcurement();
      notifications.show({
        color: 'orange',
        title: 'Purchase order cancelled',
        message: `Order ${order.fiscalYear}-${order.orderNumber} was cancelled`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Cancellation failed', message: errorMessage(error) });
    },
  });

  const receiveMutation = useMutation({
    mutationFn: async (input: { orderId: string; receipt: CreateGoodsReceiptRequest }) => {
      const { data, error } = await api.POST('/procurement/purchase-orders/{id}/receipts', {
        params: {
          path: { id: input.orderId },
          header: { 'Idempotency-Key': receiveKey.current() },
        },
        body: input.receipt,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      receiveKey.rotate();
      setReceiveTarget(undefined);
      await invalidateProcurement();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Goods receipt replayed' : 'Goods receipt posted',
        message: `Receipt ${data.receipt.fiscalYear}-${data.receipt.receiptNumber}; order is ${data.orderStatus.replace('_', ' ')}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Goods receipt failed', message: errorMessage(error) });
    },
  });

  const suppliers = suppliersQuery.data ?? [];
  const orders = ordersQuery.data ?? [];
  const receipts = receiptsQuery.data ?? [];
  const items = itemsQuery.data ?? [];
  const warehouses = warehousesQuery.data ?? [];
  const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));
  const orderById = new Map(orders.map((order) => [order.id, order]));

  return {
    canWrite,
    receiveTarget,
    setReceiveTarget,
    cancelTarget,
    setCancelTarget,
    suppliersQuery,
    ordersQuery,
    receiptsQuery,
    createSupplierMutation,
    createOrderMutation,
    approveMutation,
    cancelMutation,
    receiveMutation,
    suppliers,
    orders,
    receipts,
    items,
    warehouses,
    supplierById,
    orderById,
  };
}
