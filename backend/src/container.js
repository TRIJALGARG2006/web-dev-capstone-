import { loadEnvConfig } from './config/env.js';
import { createDataStore } from './storage/createDataStore.js';
import { createRedisClient } from './config/redis.js';
import { HookForgeEventBus, EVENT_TYPES } from './core/EventBus.js';
import { FileLogger } from './core/FileLogger.js';
import { AuditService } from './services/AuditService.js';
import { AuthService } from './services/AuthService.js';
import { ProjectService } from './services/ProjectService.js';
import { ApiKeyService } from './services/ApiKeyService.js';
import { SignatureService } from './services/SignatureService.js';
import { EndpointService } from './services/EndpointService.js';
import { RetryScheduler } from './services/RetryScheduler.js';
import { CircuitBreaker } from './services/CircuitBreaker.js';
import { QueueService } from './services/QueueService.js';
import { DeadLetterService } from './services/DeadLetterService.js';
import { OutboxPublisher } from './services/OutboxPublisher.js';
import { WebhookDispatcher } from './services/WebhookDispatcher.js';
import { EventService } from './services/EventService.js';
import { DeliveryService } from './services/DeliveryService.js';
import { AIService } from './services/AIService.js';

/**
 * Dependency Injection container assembling HookForge infrastructure,
 * repositories, and SOLID domain services.
 */
export const createContainer = async ({ configOverrides = {} } = {}) => {
  const config = configOverrides.config || loadEnvConfig(configOverrides);
  const eventBus = new HookForgeEventBus({ historyLimit: 250 });

  eventBus.emitEvent(EVENT_TYPES.CONFIG_LOADED, {
    env: config.app.env,
    storageDriver: config.database.driver,
    queueDriver: config.redis.driver,
  });

  const logger = new FileLogger({
    logDir: config.logging.dir,
    level: config.logging.level,
    service: configOverrides.serviceName || 'hookforge-api',
    writeToFile: config.logging.writeToFile,
    writeToConsole: config.logging.writeToConsole,
    eventBus,
  });
  await logger.init();

  const store = await createDataStore({ config, logger });
  const { redis, queueDriver } = await createRedisClient({ config, logger });

  const auditService = new AuditService({ store, logger, eventBus, config });
  const authService = new AuthService({
    store,
    auditService,
    logger,
    eventBus,
    config,
  });
  const projectService = new ProjectService({
    store,
    auditService,
    logger,
    eventBus,
    config,
  });
  const apiKeyService = new ApiKeyService({
    store,
    projectService,
    auditService,
    logger,
    eventBus,
    config,
  });
  const signatureService = new SignatureService({
    store,
    logger,
    eventBus,
    config,
  });
  const endpointService = new EndpointService({
    store,
    projectService,
    signatureService,
    auditService,
    logger,
    eventBus,
    config,
  });
  const retryScheduler = new RetryScheduler({
    store,
    projectService,
    auditService,
    logger,
    eventBus,
    config,
  });
  const circuitBreaker = new CircuitBreaker({
    redis,
    logger,
    eventBus,
    config,
  });
  const queueService = new QueueService({
    redis,
    driver: queueDriver,
    logger,
    eventBus,
    config,
  });
  await queueService.init();

  const deadLetterService = new DeadLetterService({
    store,
    projectService,
    auditService,
    logger,
    eventBus,
    config,
  });
  const outboxPublisher = new OutboxPublisher({
    store,
    queueService,
    logger,
    eventBus,
    config,
  });
  const webhookDispatcher = new WebhookDispatcher({
    store,
    signatureService,
    retryScheduler,
    circuitBreaker,
    queueService,
    deadLetterService,
    logger,
    eventBus,
    config,
  });
  const eventService = new EventService({
    store,
    projectService,
    endpointService,
    outboxPublisher,
    logger,
    eventBus,
    config,
  });
  const deliveryService = new DeliveryService({
    store,
    projectService,
    queueService,
    circuitBreaker,
    logger,
    eventBus,
    config,
  });
  const aiService = new AIService({
    store,
    projectService,
    circuitBreaker,
    logger,
    eventBus,
    config,
  });

  deadLetterService.setOutboxPublisher(outboxPublisher);
  await aiService.indexKnowledgeBase();

  const shutdown = async () => {
    outboxPublisher.stop();
    await queueService.close();
    if (redis) {
      await redis.quit().catch(() => {});
    }
    await store.close();
    await logger.flush();
  };

  return {
    config,
    eventBus,
    logger,
    store,
    redis,
    queueDriver,
    services: {
      auditService,
      authService,
      projectService,
      apiKeyService,
      signatureService,
      endpointService,
      retryScheduler,
      circuitBreaker,
      queueService,
      deadLetterService,
      outboxPublisher,
      webhookDispatcher,
      eventService,
      deliveryService,
      aiService,
    },
    shutdown,
  };
};
