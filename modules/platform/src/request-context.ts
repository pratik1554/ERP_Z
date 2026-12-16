import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuthContext } from '@erp/contracts';
import type { FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    authContext?: AuthContext;
    correlationId?: string;
  }
}

export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthContext => {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    if (!request.authContext) {
      throw new Error('AuthGuard did not establish an auth context');
    }
    return request.authContext;
  },
);
