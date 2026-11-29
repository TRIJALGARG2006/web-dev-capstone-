import { pathToFileURL } from 'node:url';
import { createContainer } from '../container.js';
import { NativeHttpServer } from '../core/NativeHttpServer.js';

/**
 * Standalone BullMQ Delivery Worker entrypoint for distributed deployments
 * (Docker Compose / Render / Railway). Exposes /health via NativeHttpServer.
 */
export const startDeliveryWorker = async () => {
  const container = await createContainer({
    configOverrides: { serviceName: 'hookforge-worker' },
  });

  container.services.queueService.registerProcessor((jobData) =>
    container.services.webhookDispatcher.processDeliveryJob(jobData),
  );

  const healthServer = new NativeHttpServer({
    name: 'worker-health',
    host: container.config.server.host,
    port: container.config.server.workerHealthPort,
    logger: container.logger,
    eventBus: container.eventBus,
  });

  healthServer.registerRoute('GET', '/health', async ({ sendJson }) => {
    const queueDepth = await container.services.queueService.getDepth();
    sendJson(200, {
      status: 'ok',
      role: 'delivery-worker',
      storageDriver: container.store.driver,
      queueDepth,
    });
  });

  await healthServer.start();
  await container.logger.info('HookForge standalone Delivery Worker started');

  return {
    stop: async () => {
      await healthServer.stop();
      await container.shutdown();
    },
  };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const worker = await startDeliveryWorker();
  const shutdown = async () => {
    await worker.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
