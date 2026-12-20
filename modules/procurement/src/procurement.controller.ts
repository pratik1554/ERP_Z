import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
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
  goodsReceiptListQuerySchema,
  goodsReceiptSchema,
  postGoodsReceiptResponseSchema,
  postPurchaseOrderResponseSchema,
  purchaseOrderListQuerySchema,
  purchaseOrderParamsSchema,
  purchaseOrderSchema,
  supplierSchema,
  type AuthContext,
  type CancelPurchaseOrderRequest,
  type CreateGoodsReceiptRequest,
  type CreatePurchaseOrderRequest,
  type CreateSupplierRequest,
  type GoodsReceiptListQuery,
  type PurchaseOrderListQuery,
} from '@erp/contracts';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import type { FastifyRequest } from 'fastify';
import { ProcurementService } from './procurement.service.js';

class CreateSupplierRequestDto extends createZodDto(createSupplierRequestSchema) {}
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
  @ZodResponse({ status: 201, type: SupplierDto })
  createSupplier(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateSupplierRequestDto,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.createSupplier(
      auth,
      body as CreateSupplierRequest,
      request.correlationId ?? newId(),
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
  @ZodResponse({ status: 200, type: PurchaseOrderDto })
  approvePurchaseOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.approvePurchaseOrder(
      auth,
      params.id,
      request.correlationId ?? newId(),
    );
  }

  @Post('purchase-orders/:id/cancel')
  @HttpCode(200)
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 200, type: PurchaseOrderDto })
  cancelPurchaseOrder(
    @CurrentAuth() auth: AuthContext,
    @Param() params: PurchaseOrderParamsDto,
    @Body() body: CancelPurchaseOrderRequestDto,
    @Req() request: FastifyRequest,
  ) {
    return this.procurement.cancelPurchaseOrder(
      auth,
      params.id,
      body as CancelPurchaseOrderRequest,
      request.correlationId ?? newId(),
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
}
