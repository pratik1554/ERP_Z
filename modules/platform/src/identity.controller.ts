import { Body, Controller, Get, Header, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { createZodDto, ZodResponse } from 'nestjs-zod';
import type { FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import {
  activateSchema, changePasswordSchema, createMemberSchema, editMemberSchema, loginOptionsSchema,
  loginSchema, memberIdSchema, memberReasonSchema, memberResultSchema, memberSchema, oidcCallbackSchema,
  oidcStartSchema, sessionSchema, type AuthContext,
} from '@erp/contracts';
import { APP_POOL, withTenantTransaction } from '@erp/db';
import { DomainError, mapDatabaseError, newId } from '@erp/kernel';
import { Public } from './auth.guard.js';
import { AuthService, digest } from './auth.service.js';
import { OidcService } from './oidc.service.js';
import { CurrentAuth } from './request-context.js';
import { Roles } from './roles.guard.js';

class LoginDto extends createZodDto(loginSchema) {}
class OptionsDto extends createZodDto(loginOptionsSchema) {}
class ActivateDto extends createZodDto(activateSchema) {}
class ChangePasswordDto extends createZodDto(changePasswordSchema) {}
class SessionDto extends createZodDto(sessionSchema) {}
class StartDto extends createZodDto(oidcStartSchema) {}
class CallbackDto extends createZodDto(oidcCallbackSchema) {}
class MemberDto extends createZodDto(memberSchema) {}
class MemberIdDto extends createZodDto(memberIdSchema) {}
class ReasonDto extends createZodDto(memberReasonSchema) {}
class CreateMemberDto extends createZodDto(createMemberSchema) {}
class EditMemberDto extends createZodDto(editMemberSchema) {}
class MemberResultDto extends createZodDto(memberResultSchema) {}

@Controller()
export class IdentityController {
  constructor(private readonly auth: AuthService, private readonly oidc: OidcService,
    @Inject(APP_POOL) private readonly pool: Pool) {}

  @Public() @Get('auth/options')
  @ZodResponse({ status: 200, type: OptionsDto })
  options() { return this.auth.options(); }

  @Public() @Post('auth/login')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: SessionDto })
  login(@Body() body: LoginDto) { return this.auth.passwordLogin(body.email, body.password); }

  @Public() @Post('auth/activate')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: SessionDto })
  activate(@Body() body: ActivateDto) { return this.auth.passwordLogin(body.email, body.password, body.code); }

  @ApiBearerAuth() @Post('auth/password')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: SessionDto })
  change(@CurrentAuth() user: AuthContext, @Body() body: ChangePasswordDto) {
    if (!this.auth.options().password) throw new DomainError(403, 'PASSWORD_DISABLED', 'Use single sign-on');
    return this.auth.beginSession(user, 'change', body.current, body.password);
  }

  @Public() @Post('auth/sso/start')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: StartDto })
  start() { return this.oidc.start(); }

  @Public() @Post('auth/sso/callback')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: SessionDto })
  async callback(@Body() body: CallbackDto) {
    const subject = await this.oidc.exchange(body);
    return this.auth.beginSession(await this.auth.resolveContext(subject), 'sso');
  }

  @ApiBearerAuth() @Post('auth/logout') @HttpCode(204)
  logout(@CurrentAuth() user: AuthContext, @Req() request: FastifyRequest) {
    return this.auth.activity(user, 'auth.logout', request.headers.authorization?.slice(7));
  }

  @ApiBearerAuth() @Get('users') @Roles('tenant_admin')
  @ZodResponse({ status: 200, type: [MemberDto] })
  async users(@CurrentAuth() user: AuthContext) {
    await this.auth.activity(user, 'identity.directory.read');
    return withTenantTransaction(this.pool, user.tenantId, async (client) => {
      const result = await client.query('SELECT * FROM platform.directory($1,$2)', [user.tenantId,user.userId]);
      return result.rows.map((row) => memberSchema.parse(row));
    });
  }

  @ApiBearerAuth() @Post('users') @Roles('tenant_admin')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: MemberResultDto })
  create(@CurrentAuth() user: AuthContext, @Body() body: CreateMemberDto) {
    return this.manage(user, newId(), 'create', body);
  }

  @ApiBearerAuth() @Patch('users/:id') @Roles('tenant_admin')
  @ZodResponse({ status: 200, type: MemberResultDto })
  edit(@CurrentAuth() user: AuthContext, @Param() params: MemberIdDto, @Body() body: EditMemberDto) {
    return this.manage(user, params.id, 'update', body);
  }

  @ApiBearerAuth() @Post('users/:id/reset') @Roles('tenant_admin')
  @Header('Cache-Control', 'no-store')
  @ZodResponse({ status: 201, type: MemberResultDto })
  reset(@CurrentAuth() user: AuthContext, @Param() params: MemberIdDto, @Body() body: ReasonDto) {
    return this.manage(user, params.id, 'reset', body);
  }

  private async manage(user: AuthContext, id: string, operation: 'create' | 'update' | 'reset',
    body: CreateMemberDto | EditMemberDto | ReasonDto) {
    const sso = 'ssoSubject' in body && body.ssoSubject;
    const needsCode = operation === 'reset' || (operation === 'create' && !sso);
    if (needsCode && !this.auth.options().password) {
      throw new DomainError(403, 'PASSWORD_DISABLED', 'Supply an SSO subject');
    }
    const activationCode = needsCode ? randomBytes(24).toString('base64url') : null;
    const subject = sso ? this.oidc.subject(sso) : `local:${id}`;
    await withTenantTransaction(this.pool, user.tenantId, (client) => client.query(
      'SELECT platform.manage_member($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [user.tenantId, user.userId, id, operation, 'email' in body ? body.email : null,
        'name' in body ? body.name : null, subject, 'role' in body ? body.role : null,
        'enabled' in body ? body.enabled : true, activationCode ? digest(activationCode) : null, body.reason, newId()],
    )).catch(mapDatabaseError);
    return { id, activationCode };
  }
}
