import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { FinanceModule } from '@erp/finance';
import { InventoryModule } from '@erp/inventory';
import { ProcurementModule } from '@erp/procurement';
import { SalesModule } from '@erp/sales';
import {
  AuthGuard,
  CorrelationInterceptor,
  PlatformModule,
  ProblemFilter,
  RolesGuard,
} from '@erp/platform';
import { LoggerModule } from 'nestjs-pino';
import { ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import { AdjustmentsController, AdjustmentsService } from './adjustments.js';
import { HrController, HrService } from './hrms.js';
import { ManufacturingController, ManufacturingService } from './manufacturing.js';
import { TenantController, TenantService } from './tenant.js';
import { YearEndController, YearEndService } from './year-end.js';
import { TreasuryController, TreasuryService } from './treasury.js';
import { TaxesController, TaxesService } from './taxes.js';
import { DatabaseModule } from './database.module.js';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        redact: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.headers.referer',
          'req.query.code',
          'req.query.state',
          'req.url',
          'res.headers["set-cookie"]',
        ],
      },
    }),
    DatabaseModule,
    PlatformModule,
    FinanceModule,
    InventoryModule,
    ProcurementModule,
    SalesModule,
  ],
  controllers: [AdjustmentsController, TaxesController, TreasuryController, YearEndController, TenantController, HrController, ManufacturingController],
  providers: [
    AdjustmentsService,
    TaxesService,
    TreasuryService,
    YearEndService,
    TenantService,
    HrService,
    ManufacturingService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_INTERCEPTOR, useClass: CorrelationInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
})
export class AppModule {}
