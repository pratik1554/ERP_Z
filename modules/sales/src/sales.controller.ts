import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, Roles } from '@erp/platform';
import { DomainError, newId } from '@erp/kernel';
import {
  arAgingQuerySchema,
  cancelInvoiceRequestSchema,
  cancelSalesOrderRequestSchema,
  createCustomerReceiptRequestSchema,
  createCustomerRequestSchema,
  createInvoiceRequestSchema,
  createSalesOrderRequestSchema,
  createShipmentRequestSchema,
  customerArAgingSchema,
  customerReceiptListQuerySchema,
  customerReceiptSchema,
  customerSchema,
  entityParamsSchema,
  invoiceListQuerySchema,
  invoiceSchema,
  postCustomerReceiptResponseSchema,
  postInvoiceResponseSchema,
  postSalesOrderResponseSchema,
  postShipmentResponseSchema,
  salesOrderListQuerySchema,
  salesOrderParamsSchema,
  salesOrderSchema,
  shipmentListQuerySchema,
  shipmentSchema,
  updateCustomerRequestSchema,
  type ArAgingQuery,
  type AuthContext,
  type CancelInvoiceRequest,
  type CancelSalesOrderRequest,
  type CreateCustomerReceiptRequest,
  type CreateCustomerRequest,
  type CreateInvoiceRequest,
  type CreateSalesOrderRequest,
  type CreateShipmentRequest,
  type CustomerReceiptListQuery,
  type InvoiceListQuery,
  type SalesOrderListQuery,
  type ShipmentListQuery,
  type UpdateCustomerRequest,
} from '@erp/contracts';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import type { FastifyRequest } from 'fastify';
import { SalesService } from './sales.service.js';

class CreateCustomerRequestDto extends createZodDto(createCustomerRequestSchema) {}
class UpdateCustomerRequestDto extends createZodDto(updateCustomerRequestSchema) {}
class EntityParamsDto extends createZodDto(entityParamsSchema) {}
class CreateSalesOrderRequestDto extends createZodDto(createSalesOrderRequestSchema) {}
class CancelSalesOrderRequestDto extends createZodDto(cancelSalesOrderRequestSchema) {}
class CreateShipmentRequestDto extends createZodDto(createShipmentRequestSchema) {}
class SalesOrderListQueryDto extends createZodDto(salesOrderListQuerySchema) {}
class ShipmentListQueryDto extends createZodDto(shipmentListQuerySchema) {}
class SalesOrderParamsDto extends createZodDto(salesOrderParamsSchema) {}
class CustomerDto extends createZodDto(customerSchema) {}
class SalesOrderDto extends createZodDto(salesOrderSchema) {}
class ShipmentDto extends createZodDto(shipmentSchema) {}
class PostSalesOrderResponseDto extends createZodDto(postSalesOrderResponseSchema) {}
class PostShipmentResponseDto extends createZodDto(postShipmentResponseSchema) {}
class CreateInvoiceRequestDto extends createZodDto(createInvoiceRequestSchema) {}
class CancelInvoiceRequestDto extends createZodDto(cancelInvoiceRequestSchema) {}
class CreateCustomerReceiptRequestDto extends createZodDto(createCustomerReceiptRequestSchema) {}
class InvoiceListQueryDto extends createZodDto(invoiceListQuerySchema) {}
class CustomerReceiptListQueryDto extends createZodDto(customerReceiptListQuerySchema) {}
class ArAgingQueryDto extends createZodDto(arAgingQuerySchema) {}
class InvoiceDto extends createZodDto(invoiceSchema) {}
class CustomerReceiptDto extends createZodDto(customerReceiptSchema) {}
class CustomerArAgingDto extends createZodDto(customerArAgingSchema) {}
class PostInvoiceResponseDto extends createZodDto(postInvoiceResponseSchema) {}
class PostCustomerReceiptResponseDto extends createZodDto(postCustomerReceiptResponseSchema) {}

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Get('customers')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [CustomerDto] })
  customers(@CurrentAuth() auth: AuthContext) {
    return this.sales.listCustomers(auth);
  }

  @Post('customers')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: CustomerDto })
  createCustomer(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateCustomerRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.createCustomer(
      auth,
      body as CreateCustomerRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Patch('customers/:id')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: CustomerDto })
  updateCustomer(
    @CurrentAuth() auth: AuthContext,
    @Param() params: EntityParamsDto,
    @Body() body: UpdateCustomerRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.updateCustomer(
      auth,
      params.id,
      body as UpdateCustomerRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Get('sales-orders')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [SalesOrderDto] })
  salesOrders(
    @CurrentAuth() auth: AuthContext,
    @Query() query: SalesOrderListQueryDto,
  ) {
    return this.sales.listSalesOrders(auth, query as SalesOrderListQuery);
  }

  @Get('sales-orders/:id')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: SalesOrderDto })
  async salesOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: SalesOrderParamsDto,
  ) {
    const order = await this.sales.getSalesOrder(auth, params.id);
    if (!order) {
      throw new DomainError(404, 'SALES_ORDER_NOT_FOUND', 'Sales order not found');
    }
    return order;
  }

  @Post('sales-orders')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Tenant-ID', required: false })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostSalesOrderResponseDto })
  createSalesOrder(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateSalesOrderRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.createSalesOrder(
      auth,
      body as CreateSalesOrderRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Post('sales-orders/:id/approve')
  @HttpCode(200)
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: SalesOrderDto })
  approveSalesOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: SalesOrderParamsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.approveSalesOrder(
      auth,
      params.id,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('sales-orders/:id/cancel')
  @HttpCode(200)
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: SalesOrderDto })
  cancelSalesOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: SalesOrderParamsDto,
    @Body() body: CancelSalesOrderRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.cancelSalesOrder(
      auth,
      params.id,
      body as CancelSalesOrderRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('sales-orders/:id/shipments')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostShipmentResponseDto })
  shipSalesOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: SalesOrderParamsDto,
    @Body() body: CreateShipmentRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.shipSalesOrder(
      auth,
      params.id,
      body as CreateShipmentRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Get('shipments')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [ShipmentDto] })
  shipments(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ShipmentListQueryDto,
  ) {
    return this.sales.listShipments(auth, query as ShipmentListQuery);
  }

  @Get('invoices')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [InvoiceDto] })
  invoices(
    @CurrentAuth() auth: AuthContext,
    @Query() query: InvoiceListQueryDto,
  ) {
    return this.sales.listInvoices(auth, query as InvoiceListQuery);
  }

  @Get('invoices/:id')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: InvoiceDto })
  async invoice(
    @CurrentAuth() auth: AuthContext,
    @Param() params: SalesOrderParamsDto,
  ) {
    const invoice = await this.sales.getInvoice(auth, params.id);
    if (!invoice) {
      throw new DomainError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    }
    return invoice;
  }

  @Post('invoices')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostInvoiceResponseDto })
  createInvoice(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateInvoiceRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.createInvoice(
      auth,
      body as CreateInvoiceRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Post('invoices/:id/cancel')
  @HttpCode(200)
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: InvoiceDto })
  cancelInvoice(
    @CurrentAuth() auth: AuthContext,
    @Param() params: SalesOrderParamsDto,
    @Body() body: CancelInvoiceRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.cancelInvoice(
      auth,
      params.id,
      body as CancelInvoiceRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('customer-receipts')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostCustomerReceiptResponseDto })
  createCustomerReceipt(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateCustomerReceiptRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.sales.createCustomerReceipt(
      auth,
      body as CreateCustomerReceiptRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Get('customer-receipts')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [CustomerReceiptDto] })
  customerReceipts(
    @CurrentAuth() auth: AuthContext,
    @Query() query: CustomerReceiptListQueryDto,
  ) {
    return this.sales.listCustomerReceipts(auth, query as CustomerReceiptListQuery);
  }

  @Get('ar-aging')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [CustomerArAgingDto] })
  arAging(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ArAgingQueryDto,
  ) {
    return this.sales.getArAging(auth, query as ArAgingQuery);
  }
}
