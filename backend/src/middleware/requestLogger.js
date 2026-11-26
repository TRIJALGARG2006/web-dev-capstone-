import { randomUUID } from 'node:crypto';
import { EVENT_TYPES } from '../core/EventBus.js';

export const createRequestLogger = ({ logger, eventBus }) => {
  return (req, res, next) => {
    const requestId = req.headers['x-request-id'] || randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startNs = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(
        (Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2),
      );
      eventBus?.emitEvent(EVENT_TYPES.HTTP_REQUEST, {
        requestId,
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        durationMs,
      });
      logger?.info(`${req.method} ${req.originalUrl}`, {
        requestId,
        statusCode: res.statusCode,
        durationMs,
      });
    });

    next();
  };
};
