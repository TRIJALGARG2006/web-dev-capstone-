import { pathToFileURL } from 'node:url';
import { createContainer } from '../container.js';
import { NativeHttpServer } from '../core/NativeHttpServer.js';

/**
 * Standalone Transactional Outbox Publisher process for distributed deployments.
 */
export const startOutboxPublisher = async () => {
  const container = await createContainer({
    configOverrides: { serviceName: 'hookforge-outbox' },
  });

  container.services.outboxPublisher.start();

  const healthServer = new NativeHttpServer({
    name: 'outbox-health',
    host: container.config.server.host,
    port: container.config.server.outboxHealthPort,
    logger: container.logger,
    eventBus: container.eventBus,
  });

  healthServer.registerRoute('GET', '/health', ({ sendJson }) => {
    sendJson(200, {
      status: 'ok',
      role: 'outbox-publisher',
      storageDriver: container.store.driver,
      running: container.services.outboxPublisher.isRunning,
    });
  });

  await healthServer.start();
  await container.logger.info('HookForge standalone Outbox Publisher started');

  return {
    stop: async () => {
      await healthServer.stop();
      await container.shutdown();
    },
  };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pub = await startOutboxPublisher();
  const shutdown = async () => {
    await pub.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
