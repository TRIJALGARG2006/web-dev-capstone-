import { BaseService } from '../core/BaseService.js';
import { createPrefixedId } from '../utils/ids.js';

/**
 * Executes HTTP POST webhook deliveries, signs payloads with HMAC-SHA256,
 * measures response latency, enforces distributed circuit breakers,
 * schedules exponential backoff retries, and moves exhausted jobs to the DLQ.
 */
export class WebhookDispatcher extends BaseService {
  constructor({
    store,
    signatureService,
    retryScheduler,
    circuitBreaker,
    queueService,
    deadLetterService,
    logger,
    eventBus,
    config,
  }) {
    super({ name: 'WebhookDispatcher', logger, eventBus, config });
    this.store = store;
    this.signatureService = signatureService;
    this.retryScheduler = retryScheduler;
    this.circuitBreaker = circuitBreaker;
    this.queueService = queueService;
    this.deadLetterService = deadLetterService;
  }

  async processDeliveryJob({ deliveryId }) {
    const delivery = await this.store.findById('deliveries', deliveryId);
    if (!delivery) {
      await this.logger?.warn('Delivery job skipped; record missing', { deliveryId });
      return { skipped: true, reason: 'Delivery not found' };
    }

    if (['SUCCEEDED', 'DEAD_LETTERED', 'FAILED'].includes(delivery.status)) {
      return { skipped: true, reason: `Already terminal (${delivery.status})` };
    }

    const [event, endpoint] = await Promise.all([
      this.store.findById('events', delivery.eventId),
      this.store.findById('endpoints', delivery.endpointId),
    ]);

    if (!event || !endpoint) {
      await this.store.updateById('deliveries', delivery.id, {
        status: 'FAILED',
        lastError: 'Event or endpoint no longer exists',
      });
      return { skipped: true, reason: 'Missing event or endpoint' };
    }

    if (!endpoint.isActive) {
      await this.store.updateById('deliveries', delivery.id, {
        status: 'FAILED',
        lastError: 'Endpoint is disabled',
      });
      return { skipped: true, reason: 'Endpoint disabled' };
    }

    const policy = await this.retryScheduler.resolvePolicyForEndpoint(endpoint);
    const maxAttempts = delivery.maxAttempts || policy.maxAttempts || 8;
    const attemptNumber = (delivery.attemptCount || 0) + 1;

    // 1. Check distributed Circuit Breaker
    const circuit = await this.circuitBreaker.canExecute(endpoint);
    if (!circuit.allowed) {
      const waitMs = circuit.openUntil
        ? Math.max(500, circuit.openUntil - Date.now())
        : endpoint.circuitCooldownMs || 15000;

      if (attemptNumber >= maxAttempts) {
        await this.deadLetterService.moveToDeadLetter({
          delivery,
          event,
          endpoint,
          reason: `Circuit breaker OPEN (${circuit.state}); max attempts reached`,
          lastStatusCode: delivery.lastStatusCode,
        });
        return { deadLettered: true, circuitState: circuit.state };
      }

      const nextRetryAt = new Date(Date.now() + waitMs).toISOString();
      await this.store.updateById('deliveries', delivery.id, {
        status: 'CIRCUIT_SKIPPED',
        attemptCount: attemptNumber,
        nextRetryAt,
        lastError: `Circuit breaker ${circuit.state}; deferred ${waitMs}ms`,
      });

      await this.queueService.enqueueDelivery(
        { deliveryId: delivery.id, projectId: delivery.projectId, attempt: attemptNumber + 1 },
        { delayMs: waitMs, jobId: `${delivery.id}:cb:${attemptNumber + 1}` },
      );

      return { deferred: true, circuitState: circuit.state, delayMs: waitMs };
    }

    // 2. Prepare signed HTTP payload
    await this.store.updateById('deliveries', delivery.id, {
      status: 'PROCESSING',
    });

    const secrets = await this.signatureService.getActiveSecretsForEndpoint(
      endpoint.id,
    );
    const primarySecret =
      secrets.find((s) => s.isPrimary)?.secret || secrets[0]?.secret || 'whsec_fallback';

    const wireBody = JSON.stringify({
      id: event.id,
      type: event.type,
      projectId: event.projectId,
      deliveryId: delivery.id,
      createdAt: event.ingestedAt || event.createdAt,
      data: event.payload,
    });

    const signed = this.signatureService.signPayload(wireBody, primarySecret);
    const requestHeaders = {
      'Content-Type': 'application/json',
      'User-Agent': 'HookForge-Webhook-Dispatcher/1.0',
      'X-HookForge-Event-Id': event.id,
      'X-HookForge-Delivery-Id': delivery.id,
      'X-HookForge-Event-Type': event.type,
      'X-HookForge-Attempt': String(attemptNumber),
      'HookForge-Signature': signed.header,
      ...(endpoint.customHeaders || {}),
    };

    // 3. Execute live HTTP POST with latency measurement
    const started = performance.now();
    let responseStatus = null;
    let responseBodySnippet = '';
    let retryAfterSeconds = null;
    let errorCode = null;
    let errorMessage = null;
    let isNetworkError = false;
    let isTimeout = false;

    try {
      const response = await fetch(endpoint.url, {
        method: 'POST',
        headers: requestHeaders,
        body: wireBody,
        signal: AbortSignal.timeout(
          endpoint.timeoutMs || this.config?.webhook?.timeoutMs || 5000,
        ),
      });

      responseStatus = response.status;
      const text = await response.text().catch(() => '');
      responseBodySnippet = text.slice(0, 1000);

      const retryAfterHeader = response.headers.get('retry-after');
      const retryAfterMs = this.retryScheduler.parseRetryAfterMs(retryAfterHeader);
      if (retryAfterMs !== null) {
        retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      }

      if (response.ok) {
        const latencyMs = Number((performance.now() - started).toFixed(2));
        await this.#persistAttempt({
          delivery,
          event,
          endpoint,
          attemptNumber,
          requestHeaders,
          responseStatus,
          responseBodySnippet,
          latencyMs,
          success: true,
        });

        await this.circuitBreaker.recordSuccess(endpoint);
        await this.store.updateById('deliveries', delivery.id, {
          status: 'SUCCEEDED',
          attemptCount: attemptNumber,
          lastStatusCode: responseStatus,
          lastLatencyMs: latencyMs,
          lastError: null,
          nextRetryAt: null,
          deliveredAt: new Date().toISOString(),
        });

        return {
          delivered: true,
          statusCode: responseStatus,
          latencyMs,
          attemptNumber,
        };
      }

      errorCode = `HTTP_${responseStatus}`;
      errorMessage = `Endpoint responded with HTTP ${responseStatus}`;
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        isTimeout = true;
        errorCode = 'TIMEOUT';
        errorMessage = `Request timed out after ${endpoint.timeoutMs || 5000}ms`;
      } else {
        isNetworkError = true;
        errorCode = err?.cause?.code || err?.code || 'NETWORK_ERROR';
        errorMessage = err?.message || 'Connection failed';
      }
    }

    // 4. Handle failed attempt: record attempt, update circuit, retry or DLQ
    const latencyMs = Number((performance.now() - started).toFixed(2));
    await this.#persistAttempt({
      delivery,
      event,
      endpoint,
      attemptNumber,
      requestHeaders,
      responseStatus,
      responseBodySnippet,
      latencyMs,
      success: false,
      errorCode,
      errorMessage,
      retryAfterSeconds,
    });

    await this.circuitBreaker.recordFailure(endpoint, errorMessage);

    const retryable = this.retryScheduler.isRetryable(
      { statusCode: responseStatus, isNetworkError, isTimeout },
      policy,
    );

    if (!retryable || attemptNumber >= maxAttempts) {
      const reason = !retryable
        ? `Non-retryable permanent error (${errorCode || responseStatus})`
        : `Exhausted all ${maxAttempts} delivery attempts (${errorMessage})`;

      const dlq = await this.deadLetterService.moveToDeadLetter({
        delivery: { ...delivery, attemptCount: attemptNumber },
        event,
        endpoint,
        reason,
        lastStatusCode: responseStatus,
      });

      await this.store.updateById('deliveries', delivery.id, {
        attemptCount: attemptNumber,
        lastStatusCode: responseStatus,
        lastLatencyMs: latencyMs,
        lastError: reason,
        nextRetryAt: null,
      });

      return {
        delivered: false,
        deadLettered: true,
        dlqId: dlq.id,
        reason,
      };
    }

    const delayMs = this.retryScheduler.computeNextDelayMs(
      attemptNumber,
      policy,
      retryAfterSeconds !== null ? retryAfterSeconds * 1000 : null,
    );
    const nextRetryAt = new Date(Date.now() + delayMs).toISOString();

    await this.store.updateById('deliveries', delivery.id, {
      status: 'RETRYING',
      attemptCount: attemptNumber,
      lastStatusCode: responseStatus,
      lastLatencyMs: latencyMs,
      lastError: errorMessage,
      nextRetryAt,
    });

    await this.queueService.enqueueDelivery(
      { deliveryId: delivery.id, projectId: delivery.projectId, attempt: attemptNumber + 1 },
      { delayMs, jobId: `${delivery.id}:attempt:${attemptNumber + 1}` },
    );

    return {
      delivered: false,
      retrying: true,
      attemptNumber,
      nextRetryDelayMs: delayMs,
      statusCode: responseStatus,
    };
  }

  async #persistAttempt({
    delivery,
    event,
    endpoint,
    attemptNumber,
    requestHeaders,
    responseStatus,
    responseBodySnippet,
    latencyMs,
    success,
    errorCode = null,
    errorMessage = null,
    retryAfterSeconds = null,
  }) {
    // Redact any custom auth headers if present, keep signature header visible
    const safeHeaders = { ...requestHeaders };
    if (safeHeaders.Authorization) safeHeaders.Authorization = '[REDACTED]';

    return this.store.create('deliveryAttempts', {
      id: createPrefixedId('att'),
      projectId: delivery.projectId,
      deliveryId: delivery.id,
      eventId: event.id,
      endpointId: endpoint.id,
      attemptNumber,
      requestUrl: endpoint.url,
      requestHeaders: safeHeaders,
      responseStatus,
      responseBodySnippet,
      latencyMs,
      success,
      errorCode,
      errorMessage,
      retryAfterSeconds,
      attemptedAt: new Date().toISOString(),
    });
  }
}
