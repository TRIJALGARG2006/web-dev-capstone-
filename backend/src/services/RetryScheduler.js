import { BaseService } from '../core/BaseService.js';
import { NotFoundError } from '../core/AppError.js';
import { createPrefixedId } from '../utils/ids.js';

export const DEFAULT_POLICY = Object.freeze({
  maxAttempts: 8,
  backoffSeconds: [0, 5, 15, 45, 120, 300, 900, 1800],
  jitterRatio: 0.15,
  retryableStatusCodes: [408, 429, 500, 502, 503, 504],
  respectRetryAfter: true,
});

/**
 * Computes exponential backoff delays with jitter, Retry-After support,
 * HTTP status classification, and endpoint/project retry policy CRUD.
 */
export class RetryScheduler extends BaseService {
  constructor({ store, projectService, auditService, logger, eventBus, config }) {
    super({ name: 'RetryScheduler', logger, eventBus, config });
    this.store = store;
    this.projectService = projectService;
    this.auditService = auditService;
  }

  async createPolicy(user, projectId, input) {
    await this.projectService.getProject(user, projectId);
    if (input.isDefault) {
      await this.store.updateMany(
        'retryPolicies',
        { projectId, isDefault: true },
        { isDefault: false },
      );
    }
    const policy = await this.store.create('retryPolicies', {
      id: createPrefixedId('pol'),
      projectId,
      name: input.name.trim(),
      isDefault: Boolean(input.isDefault),
      maxAttempts: input.maxAttempts ?? DEFAULT_POLICY.maxAttempts,
      backoffSeconds: input.backoffSeconds ?? DEFAULT_POLICY.backoffSeconds,
      jitterRatio: input.jitterRatio ?? DEFAULT_POLICY.jitterRatio,
      retryableStatusCodes:
        input.retryableStatusCodes ?? DEFAULT_POLICY.retryableStatusCodes,
      respectRetryAfter:
        input.respectRetryAfter !== undefined
          ? Boolean(input.respectRetryAfter)
          : true,
    });
    await this.auditService?.record({
      projectId,
      actorId: user.id,
      action: 'retry_policy.created',
      resourceType: 'RetryPolicy',
      resourceId: policy.id,
    });
    return policy;
  }

  async listPolicies(user, projectId, { page = 1, limit = 50 } = {}) {
    await this.projectService.getProject(user, projectId);
    return this.store.findMany(
      'retryPolicies',
      { projectId },
      { sort: { createdAt: -1 }, page, limit },
    );
  }

  async updatePolicy(user, policyId, updates) {
    const policy = await this.store.findById('retryPolicies', policyId);
    if (!policy) {
      throw new NotFoundError(`RetryPolicy "${policyId}" not found`);
    }
    await this.projectService.getProject(user, policy.projectId);

    if (updates.isDefault) {
      await this.store.updateMany(
        'retryPolicies',
        { projectId: policy.projectId, isDefault: true },
        { isDefault: false },
      );
    }

    const updated = await this.store.updateById('retryPolicies', policyId, updates);
    await this.auditService?.record({
      projectId: policy.projectId,
      actorId: user.id,
      action: 'retry_policy.updated',
      resourceType: 'RetryPolicy',
      resourceId: policyId,
      metadata: updates,
    });
    return updated;
  }

  async resolvePolicyForEndpoint(endpoint) {
    if (endpoint.retryPolicyId) {
      const specific = await this.store.findById(
        'retryPolicies',
        endpoint.retryPolicyId,
      );
      if (specific) return specific;
    }
    const projectDefault = await this.store.findOne('retryPolicies', {
      projectId: endpoint.projectId,
      isDefault: true,
    });
    return projectDefault || DEFAULT_POLICY;
  }

  /**
   * Determines whether a failed delivery attempt is retryable.
   */
  isRetryable({ statusCode, isNetworkError, isTimeout }, policy = DEFAULT_POLICY) {
    if (isNetworkError || isTimeout) {
      return true;
    }
    if (statusCode === null || statusCode === undefined) {
      return true;
    }
    if (statusCode >= 500) {
      return true;
    }
    const retryableCodes =
      policy.retryableStatusCodes || DEFAULT_POLICY.retryableStatusCodes;
    return retryableCodes.includes(statusCode);
  }

  /**
   * Parses an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
   * @param {string | null | undefined} headerValue
   * @returns {number | null}
   */
  parseRetryAfterMs(headerValue) {
    if (!headerValue) return null;
    const trimmed = String(headerValue).trim();
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric >= 0) {
      return Math.round(numeric * 1000);
    }
    const parsedDate = Date.parse(trimmed);
    if (!Number.isNaN(parsedDate)) {
      return Math.max(0, parsedDate - Date.now());
    }
    return null;
  }

  /**
   * Calculates next retry delay in milliseconds with randomized jitter.
   * @param {number} attemptNumber Current completed attempt (1-based)
   * @param {object} policy
   * @param {number | null} [retryAfterMs]
   */
  computeNextDelayMs(attemptNumber, policy = DEFAULT_POLICY, retryAfterMs = null) {
    const schedule = policy.backoffSeconds || DEFAULT_POLICY.backoffSeconds;
    const scheduleIdx = Math.min(attemptNumber, schedule.length - 1);
    const baseSeconds = schedule[scheduleIdx] ?? 5;
    let delayMs = baseSeconds * 1000;

    const jitterRatio = policy.jitterRatio ?? DEFAULT_POLICY.jitterRatio;
    if (delayMs > 0 && jitterRatio > 0) {
      const spread = delayMs * jitterRatio;
      const offset = (Math.random() * 2 - 1) * spread;
      delayMs = Math.max(100, Math.round(delayMs + offset));
    }

    if (
      policy.respectRetryAfter !== false &&
      retryAfterMs !== null &&
      retryAfterMs > delayMs
    ) {
      delayMs = retryAfterMs;
    }

    return delayMs;
  }
}
