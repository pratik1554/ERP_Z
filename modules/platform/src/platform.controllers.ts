import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { APP_POOL } from '@erp/db';
import { CurrentAuth } from './request-context.js';
import { Public } from './auth.guard.js';
import { Roles } from './roles.guard.js';
import { AuthService } from './auth.service.js';
import { AuditService } from './audit.service.js';
import {
  auditCheckpointDetailSchema,
  auditCheckpointListQuerySchema,
  auditCheckpointParamsSchema,
  auditCheckpointSummarySchema,
  auditEventQuerySchema,
  auditEventSchema,
  auditIntegritySchema,
  auditVerificationSchema,
  createAuditCheckpointRequestSchema,
  devTokenRequestSchema,
  sessionSchema,
  evidenceSchema,
  publicKeySchema,
  type AuditCheckpointListQuery,
  type AuditEventQuery,
  type AuthContext,
  type CreateAuditCheckpointRequest,
  type DevTokenRequest,
} from '@erp/contracts';
import { DomainError, newId } from '@erp/kernel';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { Inject } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';

class DevTokenRequestDto extends createZodDto(devTokenRequestSchema) {}
class DevTokenResponseDto extends createZodDto(sessionSchema) {}
class AuditEventDto extends createZodDto(auditEventSchema) {}
class AuditEventQueryDto extends createZodDto(auditEventQuerySchema) {}
class AuditVerificationDto extends createZodDto(auditVerificationSchema) {}
class AuditIntegrityDto extends createZodDto(auditIntegritySchema) {}
class CreateAuditCheckpointRequestDto extends createZodDto(createAuditCheckpointRequestSchema) {}
class AuditCheckpointSummaryDto extends createZodDto(auditCheckpointSummarySchema) {}
class AuditCheckpointDetailDto extends createZodDto(auditCheckpointDetailSchema) {}
class EvidenceDto extends createZodDto(evidenceSchema) {}
class PublicKeyDto extends createZodDto(publicKeySchema) {}
class AuditCheckpointListQueryDto extends createZodDto(auditCheckpointListQuerySchema) {}
class AuditCheckpointParamsDto extends createZodDto(auditCheckpointParamsSchema) {}

@ApiTags('platform')
@Controller()
export class PlatformController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    @Inject(APP_POOL) private readonly pool: Pool,
  ) {}

  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  async ready() {
    await this.pool.query('SELECT 1');
    return { status: 'ready' };
  }

  @Public()
  @Post('auth/dev-token')
  @ZodResponse({ status: 201, type: DevTokenResponseDto })
  developmentToken(@Body() body: DevTokenRequestDto) {
    const input = body as DevTokenRequest;
    return this.auth.issueDevelopmentToken(input.email, input.tenantId);
  }

  @Get('audit-events')
  @ApiBearerAuth()
  @ZodResponse({ status: 200, type: [AuditEventDto] })
  @Roles('tenant_admin', 'auditor')
  auditEvents(
    @CurrentAuth() auth: AuthContext,
    @Query() query: AuditEventQueryDto,
  ) {
    return this.audit.listRecent(auth.tenantId, query as AuditEventQuery);
  }

  @Get('audit/verify')
  @ApiBearerAuth()
  @ZodResponse({ status: 200, type: AuditVerificationDto })
  @Roles('tenant_admin', 'auditor')
  verifyAudit(@CurrentAuth() auth: AuthContext) {
    return this.audit.verify(auth.tenantId);
  }

  @Get('audit/integrity')
  @ApiBearerAuth()
  @ZodResponse({ status: 200, type: AuditIntegrityDto })
  @Roles('tenant_admin', 'auditor')
  auditIntegrity(@CurrentAuth() auth: AuthContext) {
    return this.audit.getIntegrity(auth.tenantId);
  }

  @Post('audit/checkpoints')
  @ApiBearerAuth()
  @ApiTags('audit')
  @Roles('tenant_admin')
  @ZodResponse({ status: 201, type: AuditCheckpointDetailDto })
  createCheckpoint(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateAuditCheckpointRequestDto,
    @Req() request: FastifyRequest,
  ) {
    return this.audit.createCheckpoint(
      auth,
      body as CreateAuditCheckpointRequest,
      request.correlationId ?? newId(),
    );
  }

  @Post('audit/archive') @Roles('tenant_admin') @HttpCode(204)
  archive(@CurrentAuth() auth: AuthContext) { return this.audit.synchronize(auth); }

  @Get('audit/public-key') @Roles('tenant_admin','auditor')
  @ZodResponse({ status: 200, type: PublicKeyDto })
  publicKey() { return this.audit.publicKey(); }

  @Post('audit/checkpoints/:id/export') @Roles('tenant_admin','auditor')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: EvidenceDto })
  export(@CurrentAuth() auth: AuthContext, @Param() params: AuditCheckpointParamsDto) {
    return this.audit.exportCheckpoint(auth,params.id);
  }

  @Get('audit/checkpoints')
  @ApiBearerAuth()
  @ApiTags('audit')
  @Roles('tenant_admin', 'auditor')
  @ZodResponse({ status: 200, type: [AuditCheckpointSummaryDto] })
  checkpoints(
    @CurrentAuth() auth: AuthContext,
    @Query() query: AuditCheckpointListQueryDto,
  ) {
    return this.audit.listCheckpoints(auth.tenantId, query as AuditCheckpointListQuery);
  }

  @Get('audit/checkpoints/:id')
  @ApiBearerAuth()
  @ApiTags('audit')
  @Roles('tenant_admin', 'auditor')
  @ZodResponse({ status: 200, type: AuditCheckpointDetailDto })
  async checkpoint(
    @CurrentAuth() auth: AuthContext,
    @Param() params: AuditCheckpointParamsDto,
  ) {
    const checkpoint = await this.audit.getCheckpoint(auth.tenantId, params.id);
    if (!checkpoint) {
      throw new DomainError(404, 'CHECKPOINT_NOT_FOUND', 'Audit checkpoint not found');
    }
    return checkpoint;
  }
}
