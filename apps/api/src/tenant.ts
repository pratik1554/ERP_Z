import { Body, Controller, Get, Headers, Inject, Injectable, Patch, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import { APP_POOL, idempotent, withTenantTransaction } from '@erp/db';
import { CurrentAuth, Roles } from '@erp/platform';
import { mapDatabaseError, newId, requestHash } from '@erp/kernel';
import {
  tenantProfileSchema,
  updateTenantProfileRequestSchema,
  type AuthContext,
  type TenantProfile,
} from '@erp/contracts';
import type { Pool } from 'pg';
import type { FastifyRequest } from 'fastify';

class TenantProfileDto extends createZodDto(tenantProfileSchema) {}
class UpdateTenantProfileDto extends createZodDto(updateTenantProfileRequestSchema) {}

@Injectable()
export class TenantService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  async read(auth: AuthContext) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      const { rows } = await client.query(
        'SELECT platform.tenant_json($1) AS tenant',
        [auth.tenantId],
      );
      const t = rows[0].tenant;
      return tenantProfileSchema.parse({
        ...t,
        baseCurrency: String(t.baseCurrency).trim(),
        updatedAt: new Date(t.updatedAt).toISOString(),
      });
    }).catch(mapDatabaseError);
  }

  async update(
    auth: AuthContext,
    input: UpdateTenantProfileDto & { expectedVersion: number },
    correlation: string,
    key: string | undefined,
  ) {
    return withTenantTransaction(this.pool, auth.tenantId, async (client) => {
      return idempotent(
        client,
        {
          tenantId: auth.tenantId,
          actorId: auth.userId,
          key,
          hash: requestHash({ method: 'PATCH', path: '/api/v1/tenant', tenantId: auth.tenantId, body: input }),
        },
        async () => {
          const { rows } = await client.query(
            'SELECT platform.update_tenant_profile($1,$2,$3,$4::jsonb,$5,$6,$7) AS tenant',
            [auth.tenantId, auth.userId, input.expectedVersion, JSON.stringify(input), newId(), correlation, newId()],
          );
          const t = rows[0].tenant;
          return tenantProfileSchema.parse({
            ...t,
            baseCurrency: String(t.baseCurrency).trim(),
            updatedAt: new Date(t.updatedAt).toISOString(),
          });
        },
        (raw) => tenantProfileSchema.parse(raw as TenantProfile),
      );
    }).catch(mapDatabaseError);
  }
}

@ApiTags('tenant')
@ApiBearerAuth()
@Controller('tenant')
export class TenantController {
  constructor(private readonly tenant: TenantService) {}

  @Get()
  @Roles('tenant_admin', 'accountant', 'auditor')
  @ZodResponse({ status: 200, type: TenantProfileDto })
  read(@CurrentAuth() auth: AuthContext) {
    return this.tenant.read(auth);
  }

  @Patch()
  @Roles('tenant_admin')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ZodResponse({ status: 200, type: TenantProfileDto })
  update(
    @CurrentAuth() auth: AuthContext,
    @Body() body: UpdateTenantProfileDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() request: FastifyRequest,
  ) {
    return this.tenant.update(
      auth,
      body as UpdateTenantProfileDto & { expectedVersion: number },
      request.correlationId ?? newId(),
      key,
    );
  }
}