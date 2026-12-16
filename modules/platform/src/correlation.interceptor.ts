import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { newId, parseUuid } from '@erp/kernel';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Observable } from 'rxjs';

@Injectable()
export class CorrelationInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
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
    return next.handle();
  }
}
