import {
  type ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ExceptionFilter,
} from '@nestjs/common';
import { DomainError } from '@erp/kernel';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ZodValidationException } from 'nestjs-zod';
import type { ZodError } from 'zod';

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    const response = host.switchToHttp().getResponse<FastifyReply>();
    const problem = this.toProblem(exception, request);
    if (problem.status >= 500) {
      this.logger.error(problem.detail, exception instanceof Error ? exception.stack : undefined);
    }
    void response
      .code(problem.status)
      .header('content-type', 'application/problem+json; charset=utf-8')
      .send(problem);
  }

  private toProblem(exception: unknown, request: FastifyRequest) {
    const base = {
      type: 'about:blank',
      instance: request.url,
      correlationId: request.correlationId,
    };

    if (exception instanceof DomainError) {
      return {
        ...base,
        title: 'Request failed',
        status: exception.status,
        detail: exception.message,
        code: exception.code,
        ...(exception.violations.length > 0 ? { violations: exception.violations } : {}),
      };
    }

    if (exception instanceof ZodValidationException) {
      const zodError = exception.getZodError() as ZodError;
      return {
        ...base,
        title: 'Validation failed',
        status: HttpStatus.BAD_REQUEST,
        detail: 'Request validation failed',
        code: 'VALIDATION_FAILED',
        violations: zodError.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message,
        })),
      };
    }

    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      const detail = typeof body === 'string'
        ? body
        : typeof body === 'object' && body !== null && 'message' in body
          ? String(body.message)
          : exception.message;
      return {
        ...base,
        title: HttpStatus[exception.getStatus()] ?? 'Request failed',
        status: exception.getStatus(),
        detail,
        code: 'HTTP_ERROR',
      };
    }

    return {
      ...base,
      title: 'Internal Server Error',
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'An unexpected error occurred',
      code: 'INTERNAL_ERROR',
    };
  }
}
