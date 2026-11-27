import { Queue, Worker } from 'bullmq';
import { BaseService } from '../core/BaseService.js';

export const DELIVERY_QUEUE_NAME = 'hookforge-webhook-deliveries';

/**
 * Dual-driver job queue abstraction:
 * - 'bullmq': uses Redis + BullMQ Queue & Worker with jobId deduplication
 * - 'local': uses an in-process timer/async queue for zero-Redis Postman demos
 */
export class QueueService extends BaseService {
  constructor({ redis = null, driver = 'local', logger, eventBus, config }) {
    super({ name: 'QueueService', logger, eventBus, config });
    this.redis = redis;
    this.driver = driver;
    this.queue = null;
    this.worker = null;
    this.localHandlers = null;
    this.localTimers = new Map();
    this.localPendingIds = new Set();
    this.localInFlight = 0;
  }

  async init() {
    if (this.driver === 'bullmq' && this.redis) {
      this.queue = new Queue(DELIVERY_QUEUE_NAME, {
        connection: this.redis,
        defaultJobOptions: {
          removeOnComplete: 500,
          removeOnFail: 1000,
        },
      });
    }
    this.markReady(`Queue initialized (${this.driver})`);
  }

  registerProcessor(processorFn) {
    if (this.driver === 'bullmq' && this.redis) {
      this.worker = new Worker(
        DELIVERY_QUEUE_NAME,
        async (job) => processorFn(job.data),
        {
          connection: this.redis,
          concurrency: 10,
        },
      );
      this.worker.on('failed', (job, err) => {
        this.logger?.error('BullMQ delivery job failed', {
          jobId: job?.id,
          error: err?.message,
        });
      });
      return;
    }

    this.localHandlers = processorFn;
  }

  /**
   * Enqueues a delivery job immediately or with delayMs (for retries).
   */
  async enqueueDelivery(
    { deliveryId, projectId, attempt = 1 },
    { delayMs = 0, jobId } = {},
  ) {
    const dedupeId = jobId || `${deliveryId}:attempt:${attempt}`;

    if (this.driver === 'bullmq' && this.queue) {
      await this.queue.add(
        'deliver-webhook',
        { deliveryId, projectId, attempt },
        {
          jobId: dedupeId,
          delay: Math.max(0, delayMs),
        },
      );
      return { queued: true, jobId: dedupeId, driver: 'bullmq', delayMs };
    }

    if (this.localPendingIds.has(dedupeId)) {
      return { queued: false, duplicate: true, jobId: dedupeId, driver: 'local' };
    }

    this.localPendingIds.add(dedupeId);

    const runJob = async () => {
      this.localTimers.delete(dedupeId);
      this.localPendingIds.delete(dedupeId);
      if (!this.localHandlers) return;
      this.localInFlight += 1;
      try {
        await this.localHandlers({ deliveryId, projectId, attempt });
      } catch (err) {
        await this.logger?.error('Local queue job error', {
          deliveryId,
          error: err.message,
        });
      } finally {
        this.localInFlight -= 1;
      }
    };

    if (delayMs > 0) {
      const timer = setTimeout(runJob, delayMs);
      timer.unref?.();
      this.localTimers.set(dedupeId, timer);
    } else {
      queueMicrotask(runJob);
    }

    return { queued: true, jobId: dedupeId, driver: 'local', delayMs };
  }

  async getDepth() {
    if (this.driver === 'bullmq' && this.queue) {
      const counts = await this.queue.getJobCounts('wait', 'active', 'delayed');
      return {
        driver: 'bullmq',
        waiting: counts.wait || 0,
        active: counts.active || 0,
        delayed: counts.delayed || 0,
        total: (counts.wait || 0) + (counts.active || 0) + (counts.delayed || 0),
      };
    }

    return {
      driver: 'local',
      waiting: this.localPendingIds.size,
      active: this.localInFlight,
      delayed: this.localTimers.size,
      total: this.localPendingIds.size + this.localInFlight,
    };
  }

  async close() {
    for (const timer of this.localTimers.values()) {
      clearTimeout(timer);
    }
    this.localTimers.clear();
    this.localPendingIds.clear();

    if (this.worker) {
      await this.worker.close();
      this.worker = null;
    }
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
    }
    this.markStopped();
  }
}
