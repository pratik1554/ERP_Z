import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError } from '@erp/kernel';
import type { FastifyRequest } from 'fastify';
import { AuthService } from './auth.service.js';

export const IS_PUBLIC_KEY = 'erp:isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) {
      throw new DomainError(401, 'BEARER_TOKEN_REQUIRED', 'A bearer access token is required');
    }

    const subject = await this.auth.verifyAccessToken(authorization.slice('Bearer '.length));
    const tenantHeader = request.headers['x-tenant-id'];
    if (Array.isArray(tenantHeader)) {
      throw new DomainError(400, 'INVALID_TENANT_HEADER', 'Only one tenant may be selected');
    }

    request.authContext = await this.auth.resolveContext(subject, tenantHeader || undefined);
    return true;
  }
}
