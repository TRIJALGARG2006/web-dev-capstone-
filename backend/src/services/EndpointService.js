import { BaseService } from '../core/BaseService.js';
import { NotFoundError, ValidationError } from '../core/AppError.js';
import { createPrefixedId } from '../utils/ids.js';

/**
 * Manages webhook subscriber endpoints, event type subscriptions, secret
 * rotation, and retry policy bindings.
 */
export class EndpointService extends BaseService {
  constructor({
    store,
    projectService,
    signatureService,
    auditService,
    logger,
    eventBus,
    config,
  }) {
    super({ name: 'EndpointService', logger, eventBus, config });
    this.store = store;
    this.projectService = projectService;
    this.signatureService = signatureService;
    this.auditService = auditService;
  }

  async createEndpoint(user, projectId, input) {
    return this.execute('createEndpoint', async () => {
      await this.projectService.getProject(user, projectId);
      this.#validateUrl(input.url);

      const endpoint = await this.store.create('endpoints', {
        id: createPrefixedId('ep'),
        projectId,
        name: input.name.trim(),
        url: input.url.trim(),
        description: (input.description || '').trim(),
        eventTypes:
          Array.isArray(input.eventTypes) && input.eventTypes.length > 0
            ? input.eventTypes
            : ['*'],
        isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
        customHeaders: input.customHeaders || {},
        timeoutMs: input.timeoutMs || this.config.webhook.timeoutMs,
        retryPolicyId: input.retryPolicyId || null,
        circuitThreshold:
          input.circuitThreshold || this.config.webhook.circuitFailureThreshold,
        circuitCooldownMs:
          input.circuitCooldownMs || this.config.webhook.circuitOpenCooldownMs,
      });

      const secretRecord = await this.signatureService.createInitialSecret({
        endpointId: endpoint.id,
        projectId,
      });

      await this.auditService?.record({
        projectId,
        actorId: user.id,
        action: 'endpoint.created',
        resourceType: 'Endpoint',
        resourceId: endpoint.id,
        metadata: { url: endpoint.url, eventTypes: endpoint.eventTypes },
      });

      return {
        endpoint,
        signingSecret: secretRecord.secret,
        secretVersion: secretRecord.version,
      };
    });
  }

  async listEndpoints(user, projectId, { isActive, page = 1, limit = 50 } = {}) {
    await this.projectService.getProject(user, projectId);
    const filter = {
      projectId,
      ...(isActive !== undefined ? { isActive: isActive === 'true' || isActive === true } : {}),
    };
    return this.store.findMany('endpoints', filter, {
      sort: { createdAt: -1 },
      page,
      limit,
    });
  }

  async getEndpoint(user, endpointId) {
    const endpoint = await this.store.findById('endpoints', endpointId);
    if (!endpoint) {
      throw new NotFoundError(`Endpoint "${endpointId}" not found`);
    }
    await this.projectService.getProject(user, endpoint.projectId);
    const secrets = await this.signatureService.getActiveSecretsForEndpoint(
      endpoint.id,
    );
    return {
      ...endpoint,
      activeSecretVersions: secrets.map((s) => ({
        id: s.id,
        version: s.version,
        isPrimary: s.isPrimary,
        maskedSecret: `${s.secret.slice(0, 10)}...${s.secret.slice(-4)}`,
        expiresAt: s.expiresAt,
      })),
    };
  }

  async updateEndpoint(user, endpointId, updates) {
    const existing = await this.getEndpoint(user, endpointId);
    const patch = {};
    if (updates.name !== undefined) patch.name = updates.name.trim();
    if (updates.url !== undefined) {
      this.#validateUrl(updates.url);
      patch.url = updates.url.trim();
    }
    if (updates.description !== undefined) patch.description = updates.description.trim();
    if (updates.eventTypes !== undefined) patch.eventTypes = updates.eventTypes;
    if (updates.isActive !== undefined) patch.isActive = Boolean(updates.isActive);
    if (updates.customHeaders !== undefined) patch.customHeaders = updates.customHeaders;
    if (updates.timeoutMs !== undefined) patch.timeoutMs = updates.timeoutMs;
    if (updates.retryPolicyId !== undefined) patch.retryPolicyId = updates.retryPolicyId;
    if (updates.circuitThreshold !== undefined) patch.circuitThreshold = updates.circuitThreshold;
    if (updates.circuitCooldownMs !== undefined) patch.circuitCooldownMs = updates.circuitCooldownMs;

    const updated = await this.store.updateById('endpoints', existing.id, patch);

    await this.auditService?.record({
      projectId: existing.projectId,
      actorId: user.id,
      action: 'endpoint.updated',
      resourceType: 'Endpoint',
      resourceId: existing.id,
      metadata: patch,
    });

    return updated;
  }

  async deleteEndpoint(user, endpointId) {
    const existing = await this.getEndpoint(user, endpointId);
    await this.store.deleteById('endpoints', existing.id);
    await this.store.deleteMany('endpointSecrets', { endpointId: existing.id });

    await this.auditService?.record({
      projectId: existing.projectId,
      actorId: user.id,
      action: 'endpoint.deleted',
      resourceType: 'Endpoint',
      resourceId: existing.id,
    });

    return { deleted: true, endpointId: existing.id };
  }

  async rotateSecret(user, endpointId, graceHours = 24) {
    const existing = await this.getEndpoint(user, endpointId);
    const newSecret = await this.signatureService.rotateEndpointSecret({
      endpointId: existing.id,
      projectId: existing.projectId,
      graceHours,
    });

    await this.auditService?.record({
      projectId: existing.projectId,
      actorId: user.id,
      action: 'endpoint.secret_rotated',
      resourceType: 'EndpointSecret',
      resourceId: newSecret.id,
      metadata: { endpointId: existing.id, version: newSecret.version },
    });

    return {
      endpointId: existing.id,
      version: newSecret.version,
      signingSecret: newSecret.secret,
      graceHours,
    };
  }

  async findMatchingEndpoints(projectId, eventType) {
    const { items } = await this.store.findMany(
      'endpoints',
      { projectId, isActive: true },
      { page: 1, limit: 200 },
    );
    return items.filter(
      (ep) =>
        ep.eventTypes.includes('*') || ep.eventTypes.includes(eventType),
    );
  }

  #validateUrl(rawUrl) {
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new ValidationError(`Invalid endpoint URL: "${rawUrl}"`);
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new ValidationError('Endpoint URL must use http:// or https://');
    }
  }
}
