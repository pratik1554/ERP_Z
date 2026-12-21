import { useRegister } from './RegisterControls';
import { useState } from 'react';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  cancelInvoiceRequestSchema,
  type CreateCustomerReceiptRequest,
  type CreateCustomerRequest,
  type CreateInvoiceRequest,
  type CreateSalesOrderRequest,
  type CreateShipmentRequest,
  type Invoice,
  type SalesOrder,
  type TenantRole,
} from '@erp/contracts';
import { api, errorMessage } from '../../api/client';
import { usePostingKey } from '../../utils/idempotency';
import { yearEnd } from '../../utils/dates';
import { formatDecimal } from '../../utils/decimal';

export function useSalesWorkspace(tenantId: string, role: TenantRole) {
  const queryClient = useQueryClient();
  const canWrite = role === 'tenant_admin' || role === 'accountant';
  const [shipTarget, setShipTarget] = useState<SalesOrder>();
  const [cancelTarget, setCancelTarget] = useState<SalesOrder>();
  const [cancelInvoiceTarget, setCancelInvoiceTarget] = useState<Invoice>();
  const [receiptInvoiceId, setReceiptInvoiceId] = useState('');
  const [agingAsOf, setAgingAsOf] = useState(yearEnd);

  const invalidateSales = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['sales-customers'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-shipments'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-invoices'] }),
      queryClient.invalidateQueries({ queryKey: ['tax-report'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-customer-receipts'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-ar-aging'] }),
      queryClient.invalidateQueries({ queryKey: ['trial-balance'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-balances'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory-entries'] }),
      queryClient.invalidateQueries({ queryKey: ['profit-and-loss'] }),
      queryClient.invalidateQueries({ queryKey: ['balance-sheet'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-events'] }),
      queryClient.invalidateQueries({ queryKey: ['adjustment-sources'] }),
    ]);
  };

  const customersQuery = useQuery({
    queryKey: ['sales-customers', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/customers');
      if (error) throw error;
      return data;
    },
  });

  const ordersRegister = useRegister();
  const ordersQuery = useQuery({
    queryKey: ['sales-orders', tenantId, ordersRegister.filter],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/sales-orders', {
        params: { query: { ...ordersRegister.query } },
      });
      if (error) throw error;
      return data;
    },
  });

  const shipmentsRegister = useRegister();
  const shipmentsQuery = useQuery({
    queryKey: ['sales-shipments', tenantId, shipmentsRegister.filter],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/shipments', {
        params: {
          query: { ...shipmentsRegister.query, unbilled: shipmentsRegister.filter.onlyOpen ? 'yes' : 'no' },
        },
      });
      if (error) throw error;
      return data;
    },
  });

  const invoicesRegister = useRegister();
  const invoicesQuery = useQuery({
    queryKey: ['sales-invoices', tenantId, invoicesRegister.filter],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/invoices', {
        params: {
          query: { ...invoicesRegister.query, outstanding: invoicesRegister.filter.onlyOpen ? 'yes' : 'no' },
        },
      });
      if (error) throw error;
      return data;
    },
  });

  const receiptsRegister = useRegister();
  const receiptsQuery = useQuery({
    queryKey: ['sales-customer-receipts', tenantId, receiptsRegister.filter],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/customer-receipts', {
        params: { query: { ...receiptsRegister.query } },
      });
      if (error) throw error;
      return data;
    },
  });

  const agingQuery = useQuery({
    queryKey: ['sales-ar-aging', tenantId, agingAsOf],
    queryFn: async () => {
      const { data, error } = await api.GET('/sales/ar-aging', {
        params: { query: { asOf: agingAsOf } },
      });
      if (error) throw error;
      return data;
    },
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts', tenantId],
    queryFn: async () => {
      const { data, error } = await api.GET('/accounts');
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

  const customerKey = usePostingKey();
  const orderKey = usePostingKey();
  const approveKey = usePostingKey();
  const cancelKey = usePostingKey();
  const shipKey = usePostingKey();
  const invoiceKey = usePostingKey();
  const receiptKey = usePostingKey();
  const cancelInvoiceKey = usePostingKey();

  const createCustomerMutation = useMutation({
    mutationFn: async (input: CreateCustomerRequest) => {
      const { data, error } = await api.POST('/sales/customers', {
        params: { header: { 'Idempotency-Key': customerKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (created) => {
      customerKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: 'Customer created',
        message: `${created.code} — ${created.name}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Customer creation failed', message: errorMessage(error) });
    },
  });

  const createOrderMutation = useMutation({
    mutationFn: async (input: CreateSalesOrderRequest) => {
      const { data, error } = await api.POST('/sales/sales-orders', {
        params: { header: { 'Idempotency-Key': orderKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      orderKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Sales order replayed' : 'Sales order created',
        message: `Order ${data.order.fiscalYear}-${data.order.orderNumber} saved as draft`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Order creation failed', message: errorMessage(error) });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (orderId: string) => {
      const { data, error } = await api.POST('/sales/sales-orders/{id}/approve', {
        params: { path: { id: orderId }, header: { 'Idempotency-Key': approveKey.current() } },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      approveKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: 'Sales order approved',
        message: `Order ${order.fiscalYear}-${order.orderNumber} can now be shipped`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Approval failed', message: errorMessage(error) });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (input: { orderId: string; reason: string }) => {
      const { data, error } = await api.POST('/sales/sales-orders/{id}/cancel', {
        params: { path: { id: input.orderId }, header: { 'Idempotency-Key': cancelKey.current() } },
        body: { reason: input.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (order) => {
      cancelKey.rotate();
      setCancelTarget(undefined);
      await invalidateSales();
      notifications.show({
        color: 'orange',
        title: 'Sales order cancelled',
        message: `Order ${order.fiscalYear}-${order.orderNumber} was cancelled`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Cancellation failed', message: errorMessage(error) });
    },
  });

  const shipMutation = useMutation({
    mutationFn: async (input: { orderId: string; shipment: CreateShipmentRequest }) => {
      const { data, error } = await api.POST('/sales/sales-orders/{id}/shipments', {
        params: {
          path: { id: input.orderId },
          header: { 'Idempotency-Key': shipKey.current() },
        },
        body: input.shipment,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      shipKey.rotate();
      setShipTarget(undefined);
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Shipment replayed' : 'Shipment posted',
        message: `Shipment ${data.shipment.fiscalYear}-${data.shipment.shipmentNumber}; order is ${data.orderStatus.replace('_', ' ')}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Shipment failed', message: errorMessage(error) });
    },
  });

  const createInvoiceMutation = useMutation({
    mutationFn: async (input: CreateInvoiceRequest) => {
      const { data, error } = await api.POST('/sales/invoices', {
        params: { header: { 'Idempotency-Key': invoiceKey.current() } },
        body: {
          shipmentId: input.shipmentId,
          businessDate: input.businessDate,
          dueDate: input.dueDate,
          taxCodeId: input.taxCodeId ?? null,
          ...(input.gst ? { gst: input.gst } : {}),
          ...(input.lineTaxes ? { lineTaxes: input.lineTaxes } : {}),
        },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      invoiceKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Invoice replayed' : 'Invoice posted',
        message: `Invoice ${data.invoice.fiscalYear}-${data.invoice.invoiceNumber} for ${formatDecimal(data.invoice.totalAmount)} ${data.invoice.currency}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Invoice failed', message: errorMessage(error) });
    },
  });

  const createReceiptMutation = useMutation({
    mutationFn: async (input: CreateCustomerReceiptRequest) => {
      const { data, error } = await api.POST('/sales/customer-receipts', {
        params: { header: { 'Idempotency-Key': receiptKey.current() } },
        body: input,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (data) => {
      receiptKey.rotate();
      await invalidateSales();
      notifications.show({
        color: 'green',
        title: data.idempotentReplay ? 'Customer receipt replayed' : 'Customer receipt posted',
        message: `Receipt ${data.receipt.fiscalYear}-${data.receipt.receiptNumber}; outstanding ${formatDecimal(data.invoiceOutstandingAmount)}`,
      });
    },
    onError: (error) => {
      notifications.show({ color: 'red', title: 'Customer receipt failed', message: errorMessage(error) });
    },
  });

  const cancelInvoiceMutation = useMutation({
    mutationFn: async (input: { invoiceId: string; businessDate: string; reason: string }) => {
      const parsed = cancelInvoiceRequestSchema.parse(input);
      const { data, error } = await api.POST('/sales/invoices/{id}/cancel', {
        params: { path: { id: input.invoiceId }, header: { 'Idempotency-Key': cancelInvoiceKey.current() } },
        body: { businessDate: parsed.businessDate, reason: parsed.reason },
      });
      if (error) throw error;
      return data;
    },
    onSuccess: async (invoice) => {
      cancelInvoiceKey.rotate();
      setCancelInvoiceTarget(undefined);
      await invalidateSales();
      notifications.show({
        color: 'orange',
        title: 'Invoice cancelled',
        message: `Invoice ${invoice.fiscalYear}-${invoice.invoiceNumber} was reversed and cancelled`,
      });
    },
    onError: (error) => {
      notifications.show({
        color: 'red',
        title: 'Invoice cancellation failed',
        message: errorMessage(error),
      });
    },
  });

  const customers = customersQuery.data ?? [];
  const orders = ordersQuery.data ?? [];
  const shipments = shipmentsQuery.data ?? [];
  const invoices = invoicesQuery.data ?? [];
  const receipts = receiptsQuery.data ?? [];
  const aging = agingQuery.data ?? [];
  const accounts = accountsQuery.data ?? [];
  const items = itemsQuery.data ?? [];
  const warehouses = warehousesQuery.data ?? [];
  const invoiceById = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const customerById = new Map(customers.map((customer) => [customer.id, customer]));
  const orderById = new Map(orders.map((order) => [order.id, order]));

  return {
    canWrite,
    shipTarget,
    setShipTarget,
    cancelTarget,
    setCancelTarget,
    cancelInvoiceTarget,
    setCancelInvoiceTarget,
    customersQuery,
    ordersRegister,
    ordersQuery,
    shipmentsRegister,
    shipmentsQuery,
    createCustomerMutation,
    createOrderMutation,
    approveMutation,
    cancelMutation,
    shipMutation,
    cancelInvoiceMutation,
    customers,
    orders,
    shipments,
    items,
    warehouses,
    customerById,
    orderById,
    billing: {
      canWrite,
      setCancelInvoiceTarget,
      receiptInvoiceId,
      setReceiptInvoiceId,
      invoicesRegister,
      invoicesQuery,
      receiptsRegister,
      receiptsQuery,
      createInvoiceMutation,
      createReceiptMutation,
      shipments,
      invoices,
      receipts,
      accounts,
      invoiceById,
      customerById,
      tenantId,
    },
    receivables: { agingAsOf, setAgingAsOf, agingQuery, aging },
  };
}
