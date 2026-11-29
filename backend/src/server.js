import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEnvConfig } from './config/env.js';
import { HookForgeEventBus, EVENT_TYPES } from './core/EventBus.js';
import { FileLogger } from './core/FileLogger.js';
import { LifecycleTracker, LIFECYCLE_STATES } from './core/LifecycleTracker.js';
import { NativeHttpServer } from './core/NativeHttpServer.js';
import { NotFoundError, ValidationError } from './core/AppError.js';
import { createContainer } from './container.js';
import { createExpressApp } from './app.js';

/**
 * Pure Node.js Phase 1 foundation runtime (kept exported for foundation tests
 * and lightweight health servers).
 */
export const createFoundationRuntime = async (overrides = {}) => {
  const config = overrides.config || loadEnvConfig();
  const eventBus = new HookForgeEventBus({ historyLimit: 200 });

  const configTracker = new LifecycleTracker('config', { kind: 'core' });
  configTracker.transitionTo(LIFECYCLE_STATES.READY, 'Environment loaded');
  eventBus.emitEvent(EVENT_TYPES.CONFIG_LOADED, {
    env: config.app.env,
    port: config.server.port,
  });

  const logger = new FileLogger({
    logDir: config.logging.dir,
    level: config.logging.level,
    service: 'hookforge-core',
    writeToFile: config.logging.writeToFile,
    writeToConsole: config.logging.writeToConsole,
    eventBus,
  });
  await logger.init();

  const packageJsonPath = path.join(config.app.rootDir, 'package.json');
  const pkgRaw = await fs.readFile(packageJsonPath, 'utf8');
  const pkg = JSON.parse(pkgRaw);

  const server = new NativeHttpServer({
    name: 'foundation-http',
    host: overrides.host ?? config.server.host,
    port: overrides.port ?? config.server.port,
    maxBodyBytes: config.server.maxBodyBytes,
    includeStack: !config.app.isProduction,
    logger,
    eventBus,
  });

  const components = [configTracker, server.lifecycle];

  server.registerRoute('GET', '/health', ({ sendJson }) => {
    eventBus.emitEvent(EVENT_TYPES.HEALTH_CHECK, { status: 'ok' });
    sendJson(200, {
      status: 'ok',
      service: config.app.name,
      version: pkg.version,
      uptimeSeconds: Number(process.uptime().toFixed(2)),
      timestamp: new Date().toISOString(),
    });
  });

  server.registerRoute('GET', '/ready', ({ sendJson }) => {
    const snapshots = components.map((component) => component.getSnapshot());
    const allHealthy = snapshots.every((item) => item.healthy);
    sendJson(allHealthy ? 200 : 503, {
      ready: allHealthy,
      components: snapshots,
    });
  });

  server.registerRoute('GET', '/api/v1/meta/:resource', ({ params, query, sendJson }) => {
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
    const selected = catalog[params.resource];
    if (!selected) {
      throw new NotFoundError(`Unknown metadata resource "${params.resource}"`);
    }
    sendJson(200, { resource: params.resource, filter: query.filter || null, data: selected });
  });

  server.registerRoute('POST', '/echo', async ({ body, requestId, sendJson }) => {
    if (!body || typeof body !== 'object') {
      throw new ValidationError('JSON object body is required for /echo');
    }
    sendJson(200, { received: true, requestId, payload: body });
  });

  return {
    config,
    eventBus,
    logger,
    server,
    components,
    start: () => server.start(),
    stop: async () => {
      await server.stop();
      await logger.flush();
    },
  };
};

/**
 * Full HookForge Express + Outbox + Delivery Worker runtime.
 * Runs in single-process versatile mode by default (starting in-process worker
 * & outbox publisher unless DISABLE_EMBEDDED_WORKERS=true in split Docker mode).
 */
export const createHookForgeRuntime = async ({
  configOverrides = {},
  enableEmbeddedWorkers = process.env.DISABLE_EMBEDDED_WORKERS !== 'true',
} = {}) => {
  const container = await createContainer({ configOverrides });
  const app = await createExpressApp(container);

  if (enableEmbeddedWorkers) {
    container.services.queueService.registerProcessor((jobData) =>
      container.services.webhookDispatcher.processDeliveryJob(jobData),
    );
    container.services.outboxPublisher.start();
  }

  const httpServer = http.createServer(app);
  let activePort = null;

  const start = () =>
    new Promise((resolve, reject) => {
      const { host, port } = container.config.server;
      httpServer.once('error', reject);
      httpServer.listen(port, host, async () => {
        const addr = httpServer.address();
        activePort = typeof addr === 'object' && addr ? addr.port : port;
        container.eventBus.emitEvent(EVENT_TYPES.SERVER_STARTED, {
          host,
          port: activePort,
          storageDriver: container.store.driver,
          queueDriver: container.queueDriver,
        });
        await container.logger.info(
          `${container.config.app.name} API listening on http://${host}:${activePort}`,
          {
            storageDriver: container.store.driver,
            queueDriver: container.queueDriver,
            embeddedWorkers: enableEmbeddedWorkers,
          },
        );
        resolve({ host, port: activePort });
      });
    });

  const stop = async () => {
    await new Promise((resolve) => {
      if (!httpServer.listening) {
        resolve();
        return;
      }
      httpServer.close(() => resolve());
    });
    await container.shutdown();
  };

  return {
    app,
    httpServer,
    container,
    start,
    stop,
    getAddress: () => ({
      host: container.config.server.host,
      port: activePort,
    }),
  };
};

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const runtime = await createHookForgeRuntime();
  await runtime.start();

  const shutdown = async (signal) => {
    await runtime.container.logger.warn(`Received ${signal}, shutting down gracefully`);
    await runtime.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
