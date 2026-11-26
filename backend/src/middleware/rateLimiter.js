import rateLimit from 'express-rate-limit';

export const createRateLimiters = (config) => {
  const apiLimiter = rateLimit({
    windowMs: config.server.rateLimitWindowMs || 60000,
    max: config.server.rateLimitMax || 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests, please try again shortly.',
        statusCode: 429,
      },
    },
  });

  const authLimiter = rateLimit({
    windowMs: 60000,
    max: config.app.isTest ? 1000 : 40,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many authentication attempts, please wait 60 seconds.',
        statusCode: 429,
      },
    },
  });

  return { apiLimiter, authLimiter };
};
