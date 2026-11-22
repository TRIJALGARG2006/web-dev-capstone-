import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

export const EVENT_TYPES = Object.freeze({
  CONFIG_LOADED: 'config.loaded',
  SERVER_STARTED: 'server.started',
  SERVER_STOPPING: 'server.stopping',
  SERVER_STOPPED: 'server.stopped',
  HTTP_REQUEST: 'http.request',
  HTTP_ERROR: 'http.error',
  LOG_WRITTEN: 'log.written',
  HEALTH_CHECK: 'health.check',
  COMPONENT_STATE_CHANGED: 'component.state_changed',
  SERVICE_OPERATION: 'service.operation',
});

/**
 * Node.js EventEmitter subclass acting as HookForge's internal event-driven bus
 * for lifecycle transitions, HTTP telemetry, and diagnostic auditing.
 */
export class HookForgeEventBus extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {number} [options.historyLimit=100]
   */
  constructor({ historyLimit = 100 } = {}) {
    super();
    this.setMaxListeners(50);
    this.historyLimit = historyLimit;
    this.history = [];
    this.counts = new Map();
  }

  /**
   * Emits a structured domain event and isolates listener exceptions so
   * telemetry subscribers cannot crash core execution paths.
   *
   * @param {string} type
   * @param {Record<string, unknown>} [payload={}]
   * @returns {object} The emitted event envelope
   */
  emitEvent(type, payload = {}) {
    const envelope = {
      id: randomUUID(),
      type,
      timestamp: new Date().toISOString(),
      payload: { ...payload },
    };

    this.counts.set(type, (this.counts.get(type) || 0) + 1);

    if (this.historyLimit > 0) {
      this.history.push(envelope);
      if (this.history.length > this.historyLimit) {
        this.history.shift();
      }
    }

    const listeners = this.rawListeners(type);
    for (const listener of listeners) {
      try {
        const result = listener.call(this, envelope);
        if (result && typeof result.then === 'function') {
          result.catch((err) => {
            this.#reportListenerError(type, err);
          });
        }
      } catch (err) {
        this.#reportListenerError(type, err);
      }
    }

    return envelope;
  }

  /**
   * Returns recent events, optionally filtered by type.
   * @param {object} [options]
   * @param {string} [options.type]
   * @param {number} [options.limit=25]
   */
  getRecentEvents({ type, limit = 25 } = {}) {
    const filtered = type
      ? this.history.filter((entry) => entry.type === type)
      : this.history;
    return filtered.slice(-limit);
  }

  /**
   * Returns aggregated event counts per event type.
   */
  getStats() {
    return Object.fromEntries(this.counts.entries());
  }

  #reportListenerError(type, err) {
    if (this.listenerCount('bus.listener_error') > 0) {
      super.emit('bus.listener_error', { type, error: err });
    }
  }
}
