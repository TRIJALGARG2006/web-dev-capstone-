import { BaseService } from '../core/BaseService.js';
import { NotFoundError } from '../core/AppError.js';
import { createPrefixedId } from '../utils/ids.js';

/**
 * Handles authenticated webhook event ingestion with project-level idempotency,
 * transactional persistence of Event + Delivery + OutboxEvent records, and
 * event browsing.
 */
export class EventService extends BaseService {
  constructor({
    store,
    projectService,
    endpointService,
    outboxPublisher = null,
    logger,
    eventBus,
    config,
  }) {
    super({ name: 'EventService', logger, eventBus, config });
    this.store = store;
    this.projectService = projectService;
    this.endpointService = endpointService;
    this.outboxPublisher = outboxPublisher;
  }

  setOutboxPublisher(publisher) {
    this.outboxPublisher = publisher;
  }

  async ingestEvent({
    project,
    apiKey = null,
    type,
    payload,
    idempotencyKey = null,
    source = 'api',
  }) {
    return this.execute('ingestEvent', async () => {
      if (idempotencyKey) {
        const existingEvent = await this.store.findOne('events', {
          projectId: project.id,
          idempotencyKey,
        });
        if (existingEvent) {
          const existingDeliveries = await this.store.findMany(
            'deliveries',
            { eventId: existingEvent.id },
            { page: 1, limit: 100 },
          );
          return {
            deduplicated: true,
            event: existingEvent,
            deliveries: existingDeliveries.items,
          };
        }
      }

      const matchingEndpoints =
        await this.endpointService.findMatchingEndpoints(project.id, type);

      const eventId = createPrefixedId('evt');
      const now = new Date().toISOString();

      const txResult = await this.store.withTransaction(async (session) => {
        const event = await this.store.create(
          'events',
          {
            id: eventId,
            projectId: project.id,
            type: type.trim(),
            payload,
            idempotencyKey: idempotencyKey || null,
            source,
            createdByApiKeyId: apiKey?.id || null,
            ingestedAt: now,
          },
          session,
        );

        const deliveries = [];
        for (const endpoint of matchingEndpoints) {
          const deliveryId = createPrefixedId('del');
          let maxAttempts = 8;
          if (endpoint.retryPolicyId) {
            const policy = await this.store.findById(
              'retryPolicies',
              endpoint.retryPolicyId,
            );
            if (policy?.maxAttempts) maxAttempts = policy.maxAttempts;
          }

          const delivery = await this.store.create(
            'deliveries',
            {
              id: deliveryId,
              projectId: project.id,
              eventId: event.id,
              endpointId: endpoint.id,
              eventType: event.type,
              status: 'PENDING',
              attemptCount: 0,
              maxAttempts,
              nextRetryAt: null,
              lastStatusCode: null,
              lastError: null,
              lastLatencyMs: null,
              replayedFromDeliveryId: null,
              deliveredAt: null,
            },
            session,
          );

          await this.store.create(
            'outboxEvents',
            {
              id: createPrefixedId('out'),
              projectId: project.id,
              aggregateType: 'Delivery',
              aggregateId: delivery.id,
              topic: 'webhook.deliver',
              payload: {
                deliveryId: delivery.id,
                eventId: event.id,
                endpointId: endpoint.id,
              },
              status: 'PENDING',
              attempts: 0,
            },
            session,
          );

          deliveries.push(delivery);
        }

        return { event, deliveries };
      });

      this.outboxPublisher?.triggerImmediate?.();

      return {
        deduplicated: false,
        event: txResult.event,
        deliveries: txResult.deliveries,
      };
    });
  }

  async listEvents(user, projectId, { type, page = 1, limit = 50 } = {}) {
    await this.projectService.getProject(user, projectId);
    const filter = {
      projectId,
      ...(type ? { type } : {}),
    };
    return this.store.findMany('events', filter, {
      sort: { createdAt: -1 },
      page,
      limit,
    });
  }

  async getEvent(user, eventId) {
    const event = await this.store.findById('events', eventId);
    if (!event) {
      throw new NotFoundError(`Event "${eventId}" not found`);
    }
    await this.projectService.getProject(user, event.projectId);
    const deliveries = await this.store.findMany(
      'deliveries',
      { eventId: event.id },
      { sort: { createdAt: -1 }, page: 1, limit: 100 },
    );
    return {
      event,
      deliveries: deliveries.items,
    };
  }
}
