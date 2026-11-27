import { BaseService } from '../core/BaseService.js';
import { ConflictError, NotFoundError } from '../core/AppError.js';
import { createPrefixedId } from '../utils/ids.js';

/**
 * Manages exhausted webhook deliveries in the persistent Dead Letter Queue (DLQ),
 * supporting atomic lock-guarded individual replay, bulk replay, and discard.
 */
export class DeadLetterService extends BaseService {
  constructor({
    store,
    projectService,
    auditService,
    outboxPublisher = null,
    logger,
    eventBus,
    config,
  }) {
    super({ name: 'DeadLetterService', logger, eventBus, config });
    this.store = store;
    this.projectService = projectService;
    this.auditService = auditService;
    this.outboxPublisher = outboxPublisher;
  }

  setOutboxPublisher(publisher) {
    this.outboxPublisher = publisher;
  }

  async moveToDeadLetter({ delivery, event, endpoint, reason, lastStatusCode }) {
    const existing = await this.store.findOne('deadLetters', {
      deliveryId: delivery.id,
    });
    if (existing) return existing;

    const attempts = await this.store.findMany(
      'deliveryAttempts',
      { deliveryId: delivery.id },
      { sort: { attemptNumber: 1 }, page: 1, limit: 50 },
    );

    const dlqRecord = await this.store.create('deadLetters', {
      id: createPrefixedId('dlq'),
      projectId: delivery.projectId,
      deliveryId: delivery.id,
      eventId: event.id,
      endpointId: endpoint.id,
      eventType: event.type,
      payload: event.payload,
      endpointUrl: endpoint.url,
      failureReason: reason,
      lastStatusCode: lastStatusCode ?? null,
      attemptHistory: attempts.items.map((a) => ({
        attemptNumber: a.attemptNumber,
        responseStatus: a.responseStatus,
        latencyMs: a.latencyMs,
        errorCode: a.errorCode,
        errorMessage: a.errorMessage,
        attemptedAt: a.attemptedAt,
      })),
      status: 'PENDING_REPLAY',
      replayedDeliveryId: null,
      replayedAt: null,
      discardedAt: null,
    });

    await this.store.updateById('deliveries', delivery.id, {
      status: 'DEAD_LETTERED',
      lastError: reason,
    });

    return dlqRecord;
  }

  async listDeadLetters(user, projectId, { status, page = 1, limit = 50 } = {}) {
    await this.projectService.getProject(user, projectId);
    const filter = { projectId, ...(status ? { status } : {}) };
    return this.store.findMany('deadLetters', filter, {
      sort: { createdAt: -1 },
      page,
      limit,
    });
  }

  async getDeadLetter(user, dlqId) {
    const item = await this.store.findById('deadLetters', dlqId);
    if (!item) {
      throw new NotFoundError(`Dead letter "${dlqId}" not found`);
    }
    await this.projectService.getProject(user, item.projectId);
    return item;
  }

  /**
   * Replays a single DLQ item safely using an atomic status claim so
   * concurrent requests cannot trigger duplicate replays.
   * Preserves original eventId and creates a fresh deliveryId execution identity.
   */
  async replayDeadLetter(user, dlqId) {
    const item = await this.getDeadLetter(user, dlqId);

    const claimed = await this.store.findOneAndUpdate(
      'deadLetters',
      { id: item.id, status: 'PENDING_REPLAY' },
      { status: 'REPLAYING' },
    );

    if (!claimed) {
      throw new ConflictError(
        `Dead letter "${dlqId}" cannot be replayed (current status: ${item.status})`,
      );
    }

    try {
      const endpoint = await this.store.findById('endpoints', item.endpointId);
      if (!endpoint) {
        throw new NotFoundError(`Target endpoint "${item.endpointId}" no longer exists`);
      }

      const newDeliveryId = createPrefixedId('del');
      const result = await this.store.withTransaction(async (session) => {
        const delivery = await this.store.create(
          'deliveries',
          {
            id: newDeliveryId,
            projectId: item.projectId,
            eventId: item.eventId, // Original event identity preserved
            endpointId: item.endpointId,
            eventType: item.eventType,
            status: 'PENDING',
            attemptCount: 0,
            maxAttempts: 8,
            replayedFromDeliveryId: item.deliveryId,
          },
          session,
        );

        const outbox = await this.store.create(
          'outboxEvents',
          {
            id: createPrefixedId('out'),
            projectId: item.projectId,
            aggregateType: 'Delivery',
            aggregateId: delivery.id,
            topic: 'webhook.deliver',
            payload: { deliveryId: delivery.id, projectId: item.projectId },
            status: 'PENDING',
            attempts: 0,
          },
          session,
        );

        const updatedDlq = await this.store.updateById(
          'deadLetters',
          item.id,
          {
            status: 'REPLAYED',
            replayedDeliveryId: delivery.id,
            replayedAt: new Date().toISOString(),
          },
          session,
        );

        return { delivery, outbox, deadLetter: updatedDlq };
      });

      await this.auditService?.record({
        projectId: item.projectId,
        actorId: user.id,
        action: 'dlq.replayed',
        resourceType: 'DeadLetter',
        resourceId: item.id,
        metadata: {
          originalDeliveryId: item.deliveryId,
          replayedDeliveryId: result.delivery.id,
          eventId: item.eventId,
        },
      });

      this.outboxPublisher?.triggerImmediate?.();
      return result;
    } catch (err) {
      await this.store.updateById('deadLetters', item.id, {
        status: 'PENDING_REPLAY',
      });
      throw err;
    }
  }

  async bulkReplay(user, projectId, { ids = [], endpointId } = {}) {
    await this.projectService.getProject(user, projectId);
    let targetIds = ids;

    if (!targetIds || targetIds.length === 0) {
      const { items } = await this.store.findMany(
        'deadLetters',
        {
          projectId,
          status: 'PENDING_REPLAY',
          ...(endpointId ? { endpointId } : {}),
        },
        { page: 1, limit: 100 },
      );
      targetIds = items.map((d) => d.id);
    }

    const results = [];
    for (const id of targetIds) {
      try {
        const replayed = await this.replayDeadLetter(user, id);
        results.push({ id, replayed: true, deliveryId: replayed.delivery.id });
      } catch (err) {
        results.push({ id, replayed: false, error: err.message });
      }
    }

    return {
      processed: results.length,
      succeeded: results.filter((r) => r.replayed).length,
      results,
    };
  }

  async discardDeadLetter(user, dlqId) {
    const item = await this.getDeadLetter(user, dlqId);
    const updated = await this.store.findOneAndUpdate(
      'deadLetters',
      { id: item.id, status: 'PENDING_REPLAY' },
      {
        status: 'DISCARDED',
        discardedAt: new Date().toISOString(),
      },
    );

    if (!updated) {
      throw new ConflictError(
        `Dead letter "${dlqId}" cannot be discarded (current status: ${item.status})`,
      );
    }

    await this.auditService?.record({
      projectId: item.projectId,
      actorId: user.id,
      action: 'dlq.discarded',
      resourceType: 'DeadLetter',
      resourceId: item.id,
    });

    return updated;
  }
}
