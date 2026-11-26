import { BaseService } from '../core/BaseService.js';
import { createPrefixedId } from '../utils/ids.js';

/**
 * Persists immutable audit trail records for security and operational events.
 */
export class AuditService extends BaseService {
  constructor({ store, logger, eventBus, config }) {
    super({ name: 'AuditService', logger, eventBus, config });
    this.store = store;
  }

  async record({
    projectId = null,
    actorId,
    actorType = 'user',
    action,
    resourceType,
    resourceId = null,
    ipAddress = null,
    metadata = {},
  }) {
    return this.store.create('auditLogs', {
      id: createPrefixedId('aud'),
      projectId,
      actorId,
      actorType,
      action,
      resourceType,
      resourceId,
      ipAddress,
      metadata,
    });
  }

  async listByProject(projectId, { action, page = 1, limit = 50 } = {}) {
    const filter = { projectId, ...(action ? { action } : {}) };
    return this.store.findMany('auditLogs', filter, {
      sort: { createdAt: -1 },
      page,
      limit,
    });
  }
}
