import { BaseService } from '../core/BaseService.js';
import { NotFoundError } from '../core/AppError.js';

/**
 * Queries delivery logs, attempt histories, and computes real database-backed
 * project delivery & latency analytics.
 */
export class DeliveryService extends BaseService {
  constructor({
    store,
    projectService,
    queueService,
    circuitBreaker,
    logger,
    eventBus,
    config,
  }) {
    super({ name: 'DeliveryService', logger, eventBus, config });
    this.store = store;
    this.projectService = projectService;
    this.queueService = queueService;
    this.circuitBreaker = circuitBreaker;
  }

  async listDeliveries(
    user,
    projectId,
    { status, endpointId, eventId, page = 1, limit = 50 } = {},
  ) {
    await this.projectService.getProject(user, projectId);
    const filter = {
      projectId,
      ...(status ? { status } : {}),
      ...(endpointId ? { endpointId } : {}),
      ...(eventId ? { eventId } : {}),
    };
    return this.store.findMany('deliveries', filter, {
      sort: { createdAt: -1 },
      page,
      limit,
    });
  }

  async getDeliveryDetails(user, deliveryId) {
    const delivery = await this.store.findById('deliveries', deliveryId);
    if (!delivery) {
      throw new NotFoundError(`Delivery "${deliveryId}" not found`);
    }
    await this.projectService.getProject(user, delivery.projectId);

    const [event, endpoint, attemptsResult] = await Promise.all([
      this.store.findById('events', delivery.eventId),
      this.store.findById('endpoints', delivery.endpointId),
      this.store.findMany(
        'deliveryAttempts',
        { deliveryId: delivery.id },
        { sort: { attemptNumber: 1 }, page: 1, limit: 100 },
      ),
    ]);

    return {
      delivery,
      event,
      endpoint,
      attempts: attemptsResult.items,
    };
  }

  async getProjectAnalytics(user, projectId) {
    await this.projectService.getProject(user, projectId);

    const [
      totalEvents,
      deliveriesRes,
      attemptsRes,
      endpointsRes,
      dlqCount,
      queueDepth,
    ] = await Promise.all([
      this.store.count('events', { projectId }),
      this.store.findMany('deliveries', { projectId }, { page: 1, limit: 2000 }),
      this.store.findMany('deliveryAttempts', { projectId }, { page: 1, limit: 5000 }),
      this.store.findMany('endpoints', { projectId }, { page: 1, limit: 200 }),
      this.store.count('deadLetters', { projectId, status: 'PENDING_REPLAY' }),
      this.queueService.getDepth(),
    ]);

    const deliveries = deliveriesRes.items;
    const attempts = attemptsRes.items;
    const endpoints = endpointsRes.items;

    const statusBreakdown = {};
    for (const del of deliveries) {
      statusBreakdown[del.status] = (statusBreakdown[del.status] || 0) + 1;
    }

    const totalDeliveries = deliveries.length;
    const succeededDeliveries = statusBreakdown.SUCCEEDED || 0;
    const failedDeliveries =
      (statusBreakdown.FAILED || 0) + (statusBreakdown.DEAD_LETTERED || 0);
    const retryingDeliveries =
      (statusBreakdown.RETRYING || 0) + (statusBreakdown.CIRCUIT_SKIPPED || 0);

    const terminalCount = succeededDeliveries + failedDeliveries;
    const successRate =
      terminalCount > 0
        ? Number(((succeededDeliveries / terminalCount) * 100).toFixed(2))
        : 100;

    const totalLatency = attempts.reduce(
      (sum, att) => sum + (Number(att.latencyMs) || 0),
      0,
    );
    const averageLatencyMs =
      attempts.length > 0
        ? Number((totalLatency / attempts.length).toFixed(2))
        : 0;

    const retryCount = attempts.filter((a) => a.attemptNumber > 1).length;
    const activeEndpoints = endpoints.filter((e) => e.isActive).length;

    const circuits = await Promise.all(
      endpoints.map(async (ep) => ({
        endpointId: ep.id,
        name: ep.name,
        url: ep.url,
        ...(await this.circuitBreaker.getState(ep.id)),
      })),
    );

    return {
      projectId,
      summary: {
        totalEvents,
        totalDeliveries,
        succeededDeliveries,
        failedDeliveries,
        retryingDeliveries,
        successRate,
        averageLatencyMs,
        activeEndpoints,
        totalEndpoints: endpoints.length,
        retryCount,
        dlqCount,
        queueDepth,
      },
      statusBreakdown,
      circuits,
    };
  }
}
