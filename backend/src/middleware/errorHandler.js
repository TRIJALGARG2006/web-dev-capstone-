import { ZodError } from 'zod';
import { AppError, NotFoundError, ValidationError } from '../core/AppError.js';
import { EVENT_TYPES } from '../core/EventBus.js';

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export const notFoundHandler = (req, _res, next) => {
  next(new NotFoundError(`Route not found: ${req.method} ${req.originalUrl}`));
};

export const createErrorHandler = ({
  logger = null,
  eventBus = null,
  includeStack = false,
} = {}) => {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    let normalized;
    if (err instanceof ZodError) {
      normalized = new ValidationError(
        'Request validation failed',
        err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    } else if (err?.type === 'entity.parse.failed') {
      normalized = new ValidationError('Malformed JSON request body');
    } else {
      normalized = AppError.from(err);
    }

    eventBus?.emitEvent(EVENT_TYPES.HTTP_ERROR, {
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl,
      statusCode: normalized.statusCode,
      code: normalized.code,
      message: normalized.message,
    });

    logger?.error(`HTTP ${normalized.statusCode} on ${req.method} ${req.originalUrl}`, {
      requestId: req.requestId,
      code: normalized.code,
      message: normalized.message,
    });

    res.status(normalized.statusCode).json(normalized.toJSON(includeStack));
  };
};
