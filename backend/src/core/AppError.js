/**
 * Centralized application error hierarchy separating expected operational
 * errors (validation, auth, rate limit, upstream failures) from unexpected bugs.
 */
export class AppError extends Error {
  /**
   * @param {string} message
   * @param {object} [options]
   * @param {number} [options.statusCode=500]
   * @param {string} [options.code='INTERNAL_ERROR']
   * @param {boolean} [options.isOperational=true]
   * @param {unknown} [options.details=null]
   * @param {Error} [options.cause]
   */
  constructor(
    message,
    {
      statusCode = 500,
      code = 'INTERNAL_ERROR',
      isOperational = true,
      details = null,
      cause,
    } = {},
  ) {
    super(message, cause ? { cause } : undefined);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;
    this.details = details;
    this.timestamp = new Date().toISOString();

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }

  /**
   * Formats error safely for HTTP responses without leaking internals in production.
   * @param {boolean} [includeStack=false]
   */
  toJSON(includeStack = false) {
    const payload = {
      success: false,
      error: {
        code: this.code,
        message: this.message,
        statusCode: this.statusCode,
        timestamp: this.timestamp,
        ...(this.details !== null && this.details !== undefined
          ? { details: this.details }
          : {}),
        ...(includeStack && this.stack ? { stack: this.stack } : {}),
      },
    };
    return payload;
  }

  /**
   * Normalizes any thrown value into an AppError instance.
   * @param {unknown} err
   * @returns {AppError}
   */
  static from(err) {
    if (err instanceof AppError) {
      return err;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return new ValidationError('Malformed JSON request body');
    }
    const message =
      err instanceof Error ? err.message : 'An unexpected error occurred';
    return new AppError(message, {
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      isOperational: false,
      cause: err instanceof Error ? err : undefined,
    });
  }
}

export class ConfigurationError extends AppError {
  constructor(message, details = null) {
    super(message, {
      statusCode: 500,
      code: 'CONFIGURATION_ERROR',
      isOperational: false,
      details,
    });
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed', details = null) {
    super(message, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      isOperational: true,
      details,
    });
  }
}

export class AuthenticationError extends AppError {
  constructor(message = 'Authentication required', details = null) {
    super(message, {
      statusCode: 401,
      code: 'AUTHENTICATION_ERROR',
      isOperational: true,
      details,
    });
  }
}

export class AuthorizationError extends AppError {
  constructor(message = 'Insufficient permissions', details = null) {
    super(message, {
      statusCode: 403,
      code: 'AUTHORIZATION_ERROR',
      isOperational: true,
      details,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found', details = null) {
    super(message, {
      statusCode: 404,
      code: 'NOT_FOUND',
      isOperational: true,
      details,
    });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict', details = null) {
    super(message, {
      statusCode: 409,
      code: 'CONFLICT',
      isOperational: true,
      details,
    });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests', details = null) {
    super(message, {
      statusCode: 429,
      code: 'RATE_LIMIT_EXCEEDED',
      isOperational: true,
      details,
    });
  }
}

export class ExternalServiceError extends AppError {
  constructor(message = 'Upstream service error', details = null, cause) {
    super(message, {
      statusCode: 502,
      code: 'EXTERNAL_SERVICE_ERROR',
      isOperational: true,
      details,
      cause,
    });
  }
}
