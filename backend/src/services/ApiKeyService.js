import { BaseService } from '../core/BaseService.js';
import { AuthenticationError, NotFoundError } from '../core/AppError.js';
import {
  createPrefixedId,
  generateSecretToken,
  hashTokenWithPepper,
} from '../utils/ids.js';

const sanitizeKey = (keyDoc) => {
  if (!keyDoc) return null;
  const { keyHash, ...safe } = keyDoc;
  return safe;
};

/**
 * Generates, hashes, verifies, and revokes project-scoped API keys.
 * Raw keys are returned only once at creation time.
 */
export class ApiKeyService extends BaseService {
  constructor({ store, projectService, auditService, logger, eventBus, config }) {
    super({ name: 'ApiKeyService', logger, eventBus, config });
    this.store = store;
    this.projectService = projectService;
    this.auditService = auditService;
  }

  async createApiKey(user, projectId, { name, scopes, expiresAt = null }) {
    return this.execute('createApiKey', async () => {
      await this.projectService.getProject(user, projectId);

      const rawKey = generateSecretToken('hf_live', 24);
      const keyPrefix = rawKey.slice(0, 15);
      const keyHash = hashTokenWithPepper(
        rawKey,
        this.config.security.apiKeyPepper,
      );

      const record = await this.store.create('apiKeys', {
        id: createPrefixedId('key'),
        projectId,
        name: name.trim(),
        keyPrefix,
        keyHash,
        scopes: scopes && scopes.length > 0 ? scopes : ['events:write', 'events:read', 'deliveries:read'],
        createdBy: user.id,
        lastUsedAt: null,
        expiresAt,
        revokedAt: null,
      });

      await this.auditService?.record({
        projectId,
        actorId: user.id,
        action: 'api_key.created',
        resourceType: 'ApiKey',
        resourceId: record.id,
        metadata: { name: record.name, keyPrefix },
      });

      return {
        apiKey: sanitizeKey(record),
        rawKey,
      };
    });
  }

  async listApiKeys(user, projectId, { page = 1, limit = 50 } = {}) {
    await this.projectService.getProject(user, projectId);
    const result = await this.store.findMany(
      'apiKeys',
      { projectId },
      { sort: { createdAt: -1 }, page, limit },
    );
    return {
      ...result,
      items: result.items.map(sanitizeKey),
    };
  }

  async revokeApiKey(user, keyId) {
    const keyDoc = await this.store.findById('apiKeys', keyId);
    if (!keyDoc) {
      throw new NotFoundError(`API key "${keyId}" not found`);
    }
    await this.projectService.getProject(user, keyDoc.projectId);

    const updated = await this.store.updateById('apiKeys', keyId, {
      revokedAt: new Date().toISOString(),
    });

    await this.auditService?.record({
      projectId: keyDoc.projectId,
      actorId: user.id,
      action: 'api_key.revoked',
      resourceType: 'ApiKey',
      resourceId: keyId,
    });

    return sanitizeKey(updated);
  }

  async authenticateRawKey(rawKey) {
    if (!rawKey || typeof rawKey !== 'string') {
      throw new AuthenticationError('Missing X-API-Key header');
    }

    const keyHash = hashTokenWithPepper(
      rawKey.trim(),
      this.config.security.apiKeyPepper,
    );
    const keyDoc = await this.store.findOne('apiKeys', { keyHash });

    if (!keyDoc) {
      throw new AuthenticationError('Invalid API key');
    }
    if (keyDoc.revokedAt) {
      throw new AuthenticationError('API key has been revoked');
    }
    if (keyDoc.expiresAt && new Date(keyDoc.expiresAt).getTime() <= Date.now()) {
      throw new AuthenticationError('API key has expired');
    }

    await this.store.updateById('apiKeys', keyDoc.id, {
      lastUsedAt: new Date().toISOString(),
    });

    const project = await this.store.findById('projects', keyDoc.projectId);
    if (!project) {
      throw new AuthenticationError('Associated project no longer exists');
    }

    return { apiKey: sanitizeKey(keyDoc), project };
  }
}
