import { AppError } from './AppError.js';
import { EVENT_TYPES } from './EventBus.js';
import { LifecycleTracker, LIFECYCLE_STATES } from './LifecycleTracker.js';

/**
 * Base service class applying Dependency Inversion & Template Method patterns.
 * All HookForge domain services extend this class to inherit uniform lifecycle
 * tracking, structured logging, event emission, and error normalization.
 */
export class BaseService {
  /**
   * @param {object} dependencies
   * @param {string} [dependencies.name]
   * @param {import('./FileLogger.js').FileLogger} [dependencies.logger]
   * @param {import('./EventBus.js').HookForgeEventBus} [dependencies.eventBus]
   * @param {Readonly<object>} [dependencies.config]
   */
  constructor({ name, logger = null, eventBus = null, config = null } = {}) {
    this.serviceName = name || this.constructor.name;
    this.logger = logger;
    this.eventBus = eventBus;
    this.config = config;
    this.lifecycle = new LifecycleTracker(this.serviceName, {
      kind: 'service',
      onTransition: (transition) => {
        this.eventBus?.emitEvent(EVENT_TYPES.COMPONENT_STATE_CHANGED, transition);
      },
    });
  }

  markReady(reason = 'Service initialized') {
    return this.lifecycle.transitionTo(LIFECYCLE_STATES.READY, reason);
  }

  markDegraded(reason = 'Service degraded') {
    return this.lifecycle.transitionTo(LIFECYCLE_STATES.DEGRADED, reason);
  }

  markStopped(reason = 'Service stopped') {
    return this.lifecycle.transitionTo(LIFECYCLE_STATES.STOPPED, reason);
  }

  /**
   * Wraps an asynchronous service operation with timing telemetry and
   * centralized AppError normalization.
   *
   * @template T
   * @param {string} operationName
   * @param {() => Promise<T>} fn
   * @param {Record<string, unknown>} [context={}]
   * @returns {Promise<T>}
   */
  async execute(operationName, fn, context = {}) {
    const start = performance.now();
    try {
      const result = await fn();
      const durationMs = Number((performance.now() - start).toFixed(2));
      this.eventBus?.emitEvent(EVENT_TYPES.SERVICE_OPERATION, {
        service: this.serviceName,
        operation: operationName,
        status: 'success',
        durationMs,
        ...context,
      });
      return result;
    } catch (err) {
      const durationMs = Number((performance.now() - start).toFixed(2));
      const appError = AppError.from(err);
      this.eventBus?.emitEvent(EVENT_TYPES.SERVICE_OPERATION, {
        service: this.serviceName,
        operation: operationName,
        status: 'error',
        durationMs,
        code: appError.code,
        ...context,
      });
      await this.logger?.error(`${this.serviceName}.${operationName} failed`, {
        code: appError.code,
        message: appError.message,
        durationMs,
        ...context,
      });
      throw appError;
    }
  }
}
