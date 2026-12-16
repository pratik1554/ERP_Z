import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError } from '@erp/kernel';
import type { TenantRole } from '@erp/contracts';
import type { FastifyRequest } from 'fastify';
import { IS_PUBLIC_KEY } from './auth.guard.js';
import { AuthService } from './auth.service.js';

export const ROLES_KEY = 'erp:roles';
export const Roles = (...roles: TenantRole[]) => SetMetadata(ROLES_KEY, roles);

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()])) {
      return true;
    }
    const roles = this.reflector.getAllAndOverride<TenantRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles || roles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const actualRole = request.authContext?.role;
    if (!actualRole || !roles.includes(actualRole)) {
      if (request.authContext) await this.auth.activity(request.authContext, 'auth.denied');
      throw new DomainError(403, 'ROLE_REQUIRED', 'The current role cannot perform this action');
    }
    return true;
  }
}
