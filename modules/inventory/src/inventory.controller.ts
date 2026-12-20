import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Patch,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, Roles } from '@erp/platform';
import { newId } from '@erp/kernel';
import {
  createItemRequestSchema,
  createStockEntryRequestSchema,
  createWarehouseRequestSchema,
  entityParamsSchema,
  itemSchema,
  postStockEntryResponseSchema,
  stockBalanceSchema,
  stockEntryListQuerySchema,
  stockEntrySchema,
  updateItemRequestSchema,
  updateWarehouseRequestSchema,
  warehouseSchema,
  type AuthContext,
  type CreateItemRequest,
  type CreateStockEntryRequest,
  type CreateWarehouseRequest,
  type StockEntryListQuery,
  type UpdateItemRequest,
  type UpdateWarehouseRequest,
} from '@erp/contracts';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import type { FastifyRequest } from 'fastify';
import { InventoryService } from './inventory.service.js';

class CreateWarehouseRequestDto extends createZodDto(createWarehouseRequestSchema) {}
class CreateItemRequestDto extends createZodDto(createItemRequestSchema) {}
class UpdateItemRequestDto extends createZodDto(updateItemRequestSchema) {}
class UpdateWarehouseRequestDto extends createZodDto(updateWarehouseRequestSchema) {}
class EntityParamsDto extends createZodDto(entityParamsSchema) {}
class CreateStockEntryRequestDto extends createZodDto(createStockEntryRequestSchema) {}
class StockEntryListQueryDto extends createZodDto(stockEntryListQuerySchema) {}
class WarehouseDto extends createZodDto(warehouseSchema) {}
class ItemDto extends createZodDto(itemSchema) {}
class StockEntryDto extends createZodDto(stockEntrySchema) {}
class StockBalanceDto extends createZodDto(stockBalanceSchema) {}
class PostStockEntryResponseDto extends createZodDto(postStockEntryResponseSchema) {}

@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('warehouses')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [WarehouseDto] })
  warehouses(@CurrentAuth() auth: AuthContext) {
    return this.inventory.listWarehouses(auth);
  }

  @Post('warehouses')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: WarehouseDto })
  createWarehouse(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateWarehouseRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.inventory.createWarehouse(
      auth,
      body as CreateWarehouseRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Get('items')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [ItemDto] })
  items(@CurrentAuth() auth: AuthContext) {
    return this.inventory.listItems(auth);
  }

  @Post('items')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 201, type: ItemDto })
  createItem(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateItemRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.inventory.createItem(
      auth,
      body as CreateItemRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Patch('items/:id')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: ItemDto })
  updateItem(
    @CurrentAuth() auth: AuthContext,
    @Param() params: EntityParamsDto,
    @Body() body: UpdateItemRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.inventory.updateItem(
      auth,
      params.id,
      body as UpdateItemRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Patch('warehouses/:id')
  @Roles('tenant_admin', 'accountant')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: WarehouseDto })
  updateWarehouse(
    @CurrentAuth() auth: AuthContext,
    @Param() params: EntityParamsDto,
    @Body() body: UpdateWarehouseRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.inventory.updateWarehouse(
      auth,
      params.id,
      body as UpdateWarehouseRequest,
      request.correlationId ?? newId(),
      idempotencyKey,
    );
  }

  @Get('balances')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [StockBalanceDto] })
  balances(@CurrentAuth() auth: AuthContext) {
    return this.inventory.listBalances(auth);
  }

  @Get('entries')
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: [StockEntryDto] })
  entries(
    @CurrentAuth() auth: AuthContext,
    @Query() query: StockEntryListQueryDto,
  ) {
    return this.inventory.listEntries(auth, query as StockEntryListQuery);
  }

  @Post('entries')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Tenant-ID', required: false })
  @Roles('tenant_admin', 'accountant')
  @ZodResponse({ status: 201, type: PostStockEntryResponseDto })
  postEntry(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateStockEntryRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.inventory.postStockEntry(
      auth,
      body as CreateStockEntryRequest,
      idempotencyKey,
      request.correlationId ?? newId(),
    );
  }
}
