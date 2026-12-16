import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { newId, parseUuid } from '@erp/kernel';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Observable } from 'rxjs';
import { AuthService } from './auth.service.js';

@Injectable()
export class CorrelationInterceptor implements NestInterceptor {
  constructor(private readonly auth: AuthService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const response = context.switchToHttp().getResponse<FastifyReply>();
    const supplied = request.headers['x-correlation-id'];
    let correlationId = newId();
    if (typeof supplied === 'string') {
      try {
        correlationId = parseUuid(supplied);
      } catch {
        correlationId = newId();
      }
    }
    request.correlationId = correlationId;
    response.header('x-correlation-id', correlationId);
    if (request.authContext && request.method === 'GET') {
      const route = request.routeOptions.url ?? '';
      if (route.includes('/reports/') || route.endsWith('/trial-balance')) {
        await this.auth.activity(request.authContext, 'access.report', undefined, correlationId);
      } else if (route.endsWith('/audit-events') || route.includes('/audit/checkpoints')) {
        await this.auth.activity(request.authContext, 'access.audit', undefined, correlationId);
      }
    }
    return next.handle();
  }
}
