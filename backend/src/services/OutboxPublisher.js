import { BaseService } from '../core/BaseService.js';

/**
 * Transactional Outbox Publisher polling/claiming PENDING OutboxEvent rows
 * atomically and forwarding them to QueueService (BullMQ or Local queue).
 */
export class OutboxPublisher extends BaseService {
  constructor({ store, queueService, logger, eventBus, config }) {
    super({ name: 'OutboxPublisher', logger, eventBus, config });
    this.store = store;
    this.queueService = queueService;
    this.timer = null;
    this.isRunning = false;
    this.isProcessing = false;
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    const intervalMs = this.config?.webhook?.outboxPollIntervalMs || 250;
    this.timer = setInterval(() => {
      this.processPendingOnce().catch((err) => {
        this.logger?.error('Outbox poll cycle failed', { error: err.message });
      });
    }, intervalMs);
    this.timer.unref?.();
    this.markReady(`Outbox polling started (${intervalMs}ms)`);
  }

  stop() {
    this.isRunning = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.markStopped();
  }

  triggerImmediate() {
    queueMicrotask(() => {
      this.processPendingOnce().catch((err) => {
        this.logger?.error('Immediate outbox trigger failed', {
          error: err.message,
        });
      });
    });
  }

  async processPendingOnce(batchSize = 25) {
    if (this.isProcessing) return 0;
    this.isProcessing = true;
    let publishedCount = 0;

    try {
      for (let i = 0; i < batchSize; i += 1) {
        const claimed = await this.store.findOneAndUpdate(
          'outboxEvents',
          { status: 'PENDING' },
          {
            status: 'PROCESSING',
            lockedAt: new Date().toISOString(),
          },
        );

        if (!claimed) break;

        try {
          await this.queueService.enqueueDelivery(
            {
              deliveryId: claimed.payload.deliveryId,
              projectId: claimed.projectId,
              attempt: 1,
            },
            { jobId: `outbox:${claimed.id}` },
          );

          await this.store.updateById('outboxEvents', claimed.id, {
            status: 'PUBLISHED',
            publishedAt: new Date().toISOString(),
            attempts: (claimed.attempts || 0) + 1,
            lastError: null,
          });
          publishedCount += 1;
        } catch (err) {
          const attempts = (claimed.attempts || 0) + 1;
          await this.store.updateById('outboxEvents', claimed.id, {
            status: attempts >= 5 ? 'FAILED' : 'PENDING',
            attempts,
            lastError: err.message,
          });
        }
      }
      return publishedCount;
    } finally {
      this.isProcessing = false;
    }
  }
}
