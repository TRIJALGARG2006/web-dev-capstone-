import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { EVENT_TYPES } from './core/EventBus.js';
import { NotFoundError } from './core/AppError.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createRateLimiters } from './middleware/rateLimiter.js';
import { createRequestLogger } from './middleware/requestLogger.js';
import {
  asyncHandler,
  createErrorHandler,
  notFoundHandler,
} from './middleware/errorHandler.js';
import { createV1Router } from './routes/v1Routes.js';

/**
 * Builds and configures the Express.js REST API application.
 */
export const createExpressApp = async (container) => {
  const { config, eventBus, logger, store, queueDriver, services } = container;
  const app = express();

  const pkgPath = path.join(config.app.rootDir, 'package.json');
  const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: config.server.corsOrigin || '*',
      credentials: true,
    }),
  );
  app.use(
    express.json({
      limit: config.server.maxBodyBytes || 1048576,
    }),
  );

  if (!config.app.isTest) {
    app.use(morgan('dev'));
  }

  app.use(createRequestLogger({ logger, eventBus }));

  const rateLimiters = createRateLimiters(config);
  app.use('/api', rateLimiters.apiLimiter);

  // Root & operational endpoints
  app.get('/', (_req, res) => {
    res.status(200).json({
      success: true,
      service: config.app.name,
      version: pkg.version,
      author: pkg.author,
      environment: config.app.env,
      drivers: {
        storage: store.driver,
        queue: queueDriver,
      },
      docs: '/api/v1/meta/collections',
    });
  });

  app.get('/health', (_req, res) => {
    eventBus.emitEvent(EVENT_TYPES.HEALTH_CHECK, { status: 'ok' });
    res.status(200).json({
      success: true,
      status: 'ok',
      service: config.app.name,
      version: pkg.version,
      uptimeSeconds: Number(process.uptime().toFixed(2)),
      storageDriver: store.driver,
      queueDriver,
      timestamp: new Date().toISOString(),
    });
  });

  app.get(
    '/ready',
    asyncHandler(async (_req, res) => {
      const dbStatus = await store.ping();
      const queueDepth = await services.queueService.getDepth();
      res.status(200).json({
        success: true,
        ready: Boolean(dbStatus.ok),
        storage: dbStatus,
        queue: queueDepth,
        outboxRunning: services.outboxPublisher.isRunning,
      });
    }),
  );

  app.get(
    '/diagnostics',
    asyncHandler(async (req, res) => {
      const logLimit = Math.min(Number(req.query.logs || 10) || 10, 50);
      const eventLimit = Math.min(Number(req.query.events || 15) || 15, 100);
      const recentLogs = await logger.readRecentLogs(logLimit);
      const queueDepth = await services.queueService.getDepth();

      res.status(200).json({
        success: true,
        data: {
          nodeVersion: process.version,
          platform: process.platform,
          pid: process.pid,
          storageDriver: store.driver,
          queueDriver,
          queueDepth,
          memoryUsageMb: {
            rss: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(2)),
            heapUsed: Number(
              (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2),
            ),
          },
          eventStats: eventBus.getStats(),
          recentEvents: eventBus.getRecentEvents({ limit: eventLimit }),
          recentLogs,
        },
      });
    }),
  );

  app.get('/api/v1/meta/:resource', (req, res) => {
    const catalog = {
      collections: [
        'Users',
        'Projects',
        'ApiKeys',
        'Endpoints',
        'EndpointSecrets',
        'Events',
        'Deliveries',
        'DeliveryAttempts',
        'RetryPolicies',
        'DeadLetters',
        'OutboxEvents',
        'AuditLogs',
      ],
      retryScheduleSeconds: [0, 5, 15, 45, 120, 300, 900, 1800],
      circuitStates: ['CLOSED', 'OPEN', 'HALF_OPEN'],
    };

    const selected = catalog[req.params.resource];
    if (!selected) {
      throw new NotFoundError(
        `Unknown metadata resource "${req.params.resource}"`,
        { available: Object.keys(catalog) },
      );
    }

    res.status(200).json({
      success: true,
      resource: req.params.resource,
      filter: req.query.filter || null,
      data: selected,
    });
  });

  // Mount v1 REST API
  const authMiddleware = createAuthMiddleware({
    authService: services.authService,
    apiKeyService: services.apiKeyService,
  });

  app.use(
    '/api/v1',
    createV1Router({ services, authMiddleware, rateLimiters }),
  );

  app.use(notFoundHandler);
  app.use(
    createErrorHandler({
      logger,
      eventBus,
      includeStack: !config.app.isProduction,
    }),
  );

  return app;
};
