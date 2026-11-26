import { BaseService } from '../core/BaseService.js';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
} from '../core/AppError.js';
import { createPrefixedId, toSlug } from '../utils/ids.js';

export const DEFAULT_BACKOFF_SECONDS = [0, 5, 15, 45, 120, 300, 900, 1800];

/**
 * Manages multi-tenant projects, default retry policies, and access control.
 */
export class ProjectService extends BaseService {
  constructor({ store, auditService, logger, eventBus, config }) {
    super({ name: 'ProjectService', logger, eventBus, config });
    this.store = store;
    this.auditService = auditService;
  }

  async createProject(user, { name, description = '', environment = 'development', slug }) {
    return this.execute('createProject', async () => {
      const normalizedSlug = toSlug(slug || name);
      const existing = await this.store.findOne('projects', {
        ownerId: user.id,
        slug: normalizedSlug,
      });
      if (existing) {
        throw new ConflictError(
          `Project with slug "${normalizedSlug}" already exists`,
        );
      }

      const project = await this.store.create('projects', {
        id: createPrefixedId('proj'),
        name: name.trim(),
        slug: normalizedSlug,
        description: description.trim(),
        environment,
        ownerId: user.id,
        memberIds: [user.id],
      });

      // Provision a default Stripe/Svix-style exponential backoff retry policy
      await this.store.create('retryPolicies', {
        id: createPrefixedId('pol'),
        projectId: project.id,
        name: 'Default Exponential Backoff',
        isDefault: true,
        maxAttempts: 8,
        backoffSeconds: DEFAULT_BACKOFF_SECONDS,
        jitterRatio: 0.15,
        retryableStatusCodes: [408, 429, 500, 502, 503, 504],
        respectRetryAfter: true,
      });

      await this.auditService?.record({
        projectId: project.id,
        actorId: user.id,
        action: 'project.created',
        resourceType: 'Project',
        resourceId: project.id,
        metadata: { name: project.name, environment: project.environment },
      });

      return project;
    });
  }

  async listProjects(user, { page = 1, limit = 20, environment } = {}) {
    const filter = {
      ...(user.role === 'admin' ? {} : { ownerId: user.id }),
      ...(environment ? { environment } : {}),
    };
    return this.store.findMany('projects', filter, {
      sort: { createdAt: -1 },
      page,
      limit,
    });
  }

  async getProject(user, projectId) {
    const project = await this.store.findById('projects', projectId);
    if (!project) {
      throw new NotFoundError(`Project "${projectId}" not found`);
    }
    this.ensureAccess(user, project);
    return project;
  }

  async updateProject(user, projectId, updates) {
    const project = await this.getProject(user, projectId);
    const patch = {};
    if (updates.name !== undefined) patch.name = updates.name.trim();
    if (updates.description !== undefined) patch.description = updates.description.trim();
    if (updates.environment !== undefined) patch.environment = updates.environment;

    const updated = await this.store.updateById('projects', project.id, patch);
    await this.auditService?.record({
      projectId: project.id,
      actorId: user.id,
      action: 'project.updated',
      resourceType: 'Project',
      resourceId: project.id,
      metadata: patch,
    });
    return updated;
  }

  async deleteProject(user, projectId) {
    const project = await this.getProject(user, projectId);
    await this.store.deleteById('projects', project.id);
    await this.store.deleteMany('apiKeys', { projectId: project.id });
    await this.store.deleteMany('endpoints', { projectId: project.id });
    await this.store.deleteMany('endpointSecrets', { projectId: project.id });
    await this.store.deleteMany('retryPolicies', { projectId: project.id });

    await this.auditService?.record({
      projectId: project.id,
      actorId: user.id,
      action: 'project.deleted',
      resourceType: 'Project',
      resourceId: project.id,
    });

    return { deleted: true, projectId: project.id };
  }

  ensureAccess(user, project) {
    if (user.role === 'admin') return;
    const isOwner = project.ownerId === user.id;
    const isMember = Array.isArray(project.memberIds) && project.memberIds.includes(user.id);
    if (!isOwner && !isMember) {
      throw new AuthorizationError('You do not have access to this project');
    }
  }
}
