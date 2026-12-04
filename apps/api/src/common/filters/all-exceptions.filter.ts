import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/node';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { ApiErrorBody, ErrorCode } from '@p3/shared';

/** Thrown by services for domain errors, e.g. new AppError(409, 'SLOT_TAKEN', 'That slot was just taken'). */
export class AppError extends HttpException {
  constructor(status: number, readonly code: ErrorCode | string, message: string, readonly details?: unknown) {
    super(message, status);
  }
}

const STATUS_CODES: Record<number, ErrorCode> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
};

/** Renders every error as { error: { code, message } } (§12). */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    if (host.getType() !== 'http') throw exception;
    const res = host.switchToHttp().getResponse<Response>();
    const [status, body] = this.toBody(exception);
    if (status >= 500) {
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
      Sentry.captureException(exception);
    }
    res.status(status).json(body);
  }

  private toBody(e: unknown): [number, ApiErrorBody] {
    if (e instanceof AppError) {
      return [e.getStatus(), { error: { code: e.code, message: e.message, details: e.details } }];
    }
    if (e instanceof ZodError) {
      return [400, { error: { code: 'VALIDATION_FAILED', message: 'Invalid input', details: e.flatten() } }];
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const resp = e.getResponse();
      const message =
        typeof resp === 'string' ? resp : ((resp as { message?: string | string[] }).message ?? e.message);
      return [
        status,
        { error: { code: STATUS_CODES[status] ?? 'INTERNAL', message: Array.isArray(message) ? message.join('; ') : message } },
      ];
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') return [409, { error: { code: 'CONFLICT', message: 'Already exists' } }];
      if (e.code === 'P2025') return [404, { error: { code: 'NOT_FOUND', message: 'Not found' } }];
    }
    return [HttpStatus.INTERNAL_SERVER_ERROR, { error: { code: 'INTERNAL', message: 'Something went wrong' } }];
  }
}
