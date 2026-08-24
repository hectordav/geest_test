import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

export interface ValidationDetail {
  field: string;
  issue: string;
}

export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly statusCode: number,
    message: string,
    public readonly details?: ValidationDetail[],
  ) {
    super(message);
  }
}

function zodErrorToDetails(err: ZodError): ValidationDetail[] {
  return err.issues.map((issue) => ({
    field: issue.path.join('.'),
    issue: issue.message,
  }));
}

export const Errors = {
  validation: (details?: ValidationDetail[]) =>
    new AppError('VALIDATION_ERROR', 400, 'Validation failed', details),
  userNotFound: () => new AppError('USER_NOT_FOUND', 404, 'User not found'),
  taskNotFound: () => new AppError('TASK_NOT_FOUND', 404, 'Task not found'),
  userNotAssigned: () =>
    new AppError('USER_NOT_ASSIGNED', 409, 'User is not assigned to this task'),
  taskAlreadyArchived: () =>
    new AppError('TASK_ALREADY_ARCHIVED', 409, 'Task is already archived'),
  emailAlreadyExists: () =>
    new AppError('EMAIL_ALREADY_EXISTS', 409, 'Email already exists'),
  idempotencyKeyConflict: () =>
    new AppError(
      'IDEMPOTENCY_KEY_CONFLICT',
      409,
      'Idempotency key was reused with a different request body',
    ),
  idempotentRequestInProgress: () =>
    new AppError(
      'IDEMPOTENT_REQUEST_IN_PROGRESS',
      409,
      'A request with this idempotency key is still in progress',
    ),
};

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      reply.status(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      });
      return;
    }

    if (err instanceof ZodError) {
      reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          details: zodErrorToDetails(err),
        },
      });
      return;
    }

    req.log.error(err);
    reply.status(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
    });
  });
}
