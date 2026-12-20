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
  cancelPurchaseOrderRequestSchema,
  createGoodsReceiptRequestSchema,
  createPurchaseOrderRequestSchema,
  createSupplierRequestSchema,
  entityParamsSchema,
  goodsReceiptListQuerySchema,
  apAgingQuerySchema,
  cancelSupplierInvoiceRequestSchema,
  createSupplierPaymentRequestSchema,
  createSupplierInvoiceRequestSchema,
  supplierApAgingSchema,
  supplierPaymentListQuerySchema,
  supplierPaymentSchema,
  supplierInvoiceListQuerySchema,
  supplierInvoiceSchema,
  postSupplierPaymentResponseSchema,
  postSupplierInvoiceResponseSchema,
  type ApAgingQuery,
  type CancelSupplierInvoiceRequest,
  type CreateSupplierPaymentRequest,
  type CreateSupplierInvoiceRequest,
  type SupplierPaymentListQuery,
  type SupplierInvoiceListQuery,
  goodsReceiptSchema,
  postGoodsReceiptResponseSchema,
  postPurchaseOrderResponseSchema,
  purchaseOrderListQuerySchema,
  purchaseOrderParamsSchema,
  purchaseOrderSchema,
  supplierSchema,
  updateSupplierRequestSchema,
  type AuthContext,
  type CancelPurchaseOrderRequest,
  type CreateGoodsReceiptRequest,
  type CreatePurchaseOrderRequest,
  type CreateSupplierRequest,
  type GoodsReceiptListQuery,
  type PurchaseOrderListQuery,
  type UpdateSupplierRequest,
} from '@erp/contracts';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import type { FastifyRequest } from 'fastify';
import { ProcurementService } from './procurement.service.js';

class CreateSupplierRequestDto extends createZodDto(createSupplierRequestSchema) {}
class UpdateSupplierRequestDto extends createZodDto(updateSupplierRequestSchema) {}
class EntityParamsDto extends createZodDto(entityParamsSchema) {}
class CreatePurchaseOrderRequestDto extends createZodDto(createPurchaseOrderRequestSchema) {}
class CancelPurchaseOrderRequestDto extends createZodDto(cancelPurchaseOrderRequestSchema) {}
class CreateGoodsReceiptRequestDto extends createZodDto(createGoodsReceiptRequestSchema) {}
class PurchaseOrderListQueryDto extends createZodDto(purchaseOrderListQuerySchema) {}
class GoodsReceiptListQueryDto extends createZodDto(goodsReceiptListQuerySchema) {}
class PurchaseOrderParamsDto extends createZodDto(purchaseOrderParamsSchema) {}
class SupplierDto extends createZodDto(supplierSchema) {}
class PurchaseOrderDto extends createZodDto(purchaseOrderSchema) {}
class GoodsReceiptDto extends createZodDto(goodsReceiptSchema) {}
class PostPurchaseOrderResponseDto extends createZodDto(postPurchaseOrderResponseSchema) {}
class PostGoodsReceiptResponseDto extends createZodDto(postGoodsReceiptResponseSchema) {}

class CreateSupplierInvoiceRequestDto extends createZodDto(createSupplierInvoiceRequestSchema) {}
class CancelSupplierInvoiceRequestDto extends createZodDto(cancelSupplierInvoiceRequestSchema) {}
class CreateSupplierPaymentRequestDto extends createZodDto(createSupplierPaymentRequestSchema) {}
class SupplierInvoiceListQueryDto extends createZodDto(supplierInvoiceListQuerySchema) {}
class SupplierPaymentListQueryDto extends createZodDto(supplierPaymentListQuerySchema) {}
class ApAgingQueryDto extends createZodDto(apAgingQuerySchema) {}
class SupplierInvoiceDto extends createZodDto(supplierInvoiceSchema) {}
class SupplierPaymentDto extends createZodDto(supplierPaymentSchema) {}
class SupplierApAgingDto extends createZodDto(supplierApAgingSchema) {}
class PostSupplierInvoiceResponseDto extends createZodDto(postSupplierInvoiceResponseSchema) {}
class PostSupplierPaymentResponseDto extends createZodDto(postSupplierPaymentResponseSchema) {}

@ApiTags('procurement')
@ApiBearerAuth()
@Controller('procurement')
export class ProcurementController {
  constructor(private readonly procurement: ProcurementService) {}

  @Get('suppliers')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [SupplierDto] })
  suppliers(@CurrentAuth() auth: AuthContext) {
    return this.procurement.listSuppliers(auth);
  }

  @Post('suppliers')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: SupplierDto })
  createSupplier(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateSupplierRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.createSupplier(
      auth,
      body as CreateSupplierRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Patch('suppliers/:id')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: SupplierDto })
  updateSupplier(
    @CurrentAuth() auth: AuthContext,
    @Param() params: EntityParamsDto,
    @Body() body: UpdateSupplierRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.updateSupplier(
      auth,
      params.id,
      body as UpdateSupplierRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Get('purchase-orders')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [PurchaseOrderDto] })
  purchaseOrders(
    @CurrentAuth() auth: AuthContext,
    @Query() query: PurchaseOrderListQueryDto,
  ) {
    return this.procurement.listPurchaseOrders(auth, query as PurchaseOrderListQuery);
  }

  @Get('purchase-orders/:id')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: PurchaseOrderDto })
  async purchaseOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
  ) {
    const order = await this.procurement.getPurchaseOrder(auth, params.id);
    if (!order) {
      throw new DomainError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found');
    }
    return order;
  }

  @Post('purchase-orders')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Tenant-ID', required: false })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostPurchaseOrderResponseDto })
  createPurchaseOrder(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreatePurchaseOrderRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.createPurchaseOrder(
      auth,
      body as CreatePurchaseOrderRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Post('purchase-orders/:id/approve')
  @HttpCode(200)
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: PurchaseOrderDto })
  approvePurchaseOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.approvePurchaseOrder(
      auth,
      params.id,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('purchase-orders/:id/cancel')
  @HttpCode(200)
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: PurchaseOrderDto })
  cancelPurchaseOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
    @Body() body: CancelPurchaseOrderRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.cancelPurchaseOrder(
      auth,
      params.id,
      body as CancelPurchaseOrderRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('purchase-orders/:id/receipts')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostGoodsReceiptResponseDto })
  receivePurchaseOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
    @Body() body: CreateGoodsReceiptRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.receivePurchaseOrder(
      auth,
      params.id,
      body as CreateGoodsReceiptRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Get('goods-receipts')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [GoodsReceiptDto] })
  goodsReceipts(
    @CurrentAuth() auth: AuthContext,
    @Query() query: GoodsReceiptListQueryDto,
  ) {
    return this.procurement.listGoodsReceipts(auth, query as GoodsReceiptListQuery);
  }

  @Get('invoices')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [SupplierInvoiceDto] })
  invoices(
    @CurrentAuth() auth: AuthContext,
    @Query() query: SupplierInvoiceListQueryDto,
  ) {
    return this.procurement.listInvoices(auth, query as SupplierInvoiceListQuery);
  }

  @Get('invoices/:id')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: SupplierInvoiceDto })
  async invoice(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
  ) {
    const invoice = await this.procurement.getInvoice(auth, params.id);
    if (!invoice) {
      throw new DomainError(404, 'INVOICE_NOT_FOUND', 'Invoice not found');
    }
    return invoice;
  }

  @Post('invoices')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostSupplierInvoiceResponseDto })
  createInvoice(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateSupplierInvoiceRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.createInvoice(
      auth,
      body as CreateSupplierInvoiceRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Post('invoices/:id/cancel')
  @HttpCode(200)
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: SupplierInvoiceDto })
  cancelInvoice(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
    @Body() body: CancelSupplierInvoiceRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.cancelInvoice(
      auth,
      params.id,
      body as CancelSupplierInvoiceRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Post('supplier-payments')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostSupplierPaymentResponseDto })
  createSupplierPayment(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateSupplierPaymentRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.createSupplierPayment(
      auth,
      body as CreateSupplierPaymentRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }

  @Get('supplier-payments')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [SupplierPaymentDto] })
  supplierPayments(
    @CurrentAuth() auth: AuthContext,
    @Query() query: SupplierPaymentListQueryDto,
  ) {
    return this.procurement.listSupplierPayments(auth, query as SupplierPaymentListQuery);
  }

  @Get('ap-aging')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [SupplierApAgingDto] })
  apAging(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ApAgingQueryDto,
  ) {
    return this.procurement.getApAging(auth, query as ApAgingQuery);
  }
}
