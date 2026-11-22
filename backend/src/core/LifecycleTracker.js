/**
 * Prototype-based OOP hierarchy demonstrating JavaScript constructor functions,
 * prototype inheritance via Object.create(), and shared prototype methods.
 *
 * Used across HookForge to track subsystem lifecycle state (config, logger,
 * HTTP servers, database, Redis, BullMQ workers).
 */

export const LIFECYCLE_STATES = Object.freeze({
  CREATED: 'CREATED',
  INITIALIZING: 'INITIALIZING',
  READY: 'READY',
  DEGRADED: 'DEGRADED',
  STOPPING: 'STOPPING',
  STOPPED: 'STOPPED',
});

/**
 * Base constructor function representing an identifiable runtime component.
 * @param {string} name
 * @param {string} [kind='component']
 */
export function ComponentNode(name, kind = 'component') {
  this.name = name;
  this.kind = kind;
  this.createdAt = new Date().toISOString();
}

ComponentNode.prototype.describe = function describe() {
  return `${this.kind}:${this.name}`;
};

ComponentNode.prototype.getPrototypeChain = function getPrototypeChain() {
  const chain = [];
  let current = Object.getPrototypeOf(this);
  while (current && current !== Object.prototype) {
    if (current.constructor?.name) {
      chain.push(current.constructor.name);
    }
    current = Object.getPrototypeOf(current);
  }
  return chain;
};

/**
 * Tracks lifecycle state transitions and uptime for a HookForge subsystem.
 * Inherits from ComponentNode via classical JavaScript prototype chaining.
 *
 * @param {string} name
 * @param {object} [options]
 * @param {string} [options.kind='subsystem']
 * @param {(transition: object) => void} [options.onTransition]
 */
export function LifecycleTracker(name, { kind = 'subsystem', onTransition } = {}) {
  ComponentNode.call(this, name, kind);
  this.state = LIFECYCLE_STATES.CREATED;
  this.startedAtMs = null;
  this.transitions = [
    {
      from: null,
      to: LIFECYCLE_STATES.CREATED,
      reason: 'Constructed',
      at: this.createdAt,
    },
  ];
  this.onTransition = onTransition;
}

LifecycleTracker.prototype = Object.create(ComponentNode.prototype);
LifecycleTracker.prototype.constructor = LifecycleTracker;

/**
 * Transitions the component to a new lifecycle state.
 * @param {string} nextState
 * @param {string} [reason='']
 */
LifecycleTracker.prototype.transitionTo = function transitionTo(
  nextState,
  reason = '',
) {
  if (!Object.values(LIFECYCLE_STATES).includes(nextState)) {
    throw new Error(`Invalid lifecycle state "${nextState}" for ${this.name}`);
  }

  const prevState = this.state;
  this.state = nextState;

  if (nextState === LIFECYCLE_STATES.READY && this.startedAtMs === null) {
    this.startedAtMs = Date.now();
  }

  const record = {
    component: this.name,
    from: prevState,
    to: nextState,
    reason,
    at: new Date().toISOString(),
  };

  this.transitions.push(record);
  if (typeof this.onTransition === 'function') {
    this.onTransition(record);
  }

  return record;
};

LifecycleTracker.prototype.isHealthy = function isHealthy() {
  return this.state === LIFECYCLE_STATES.READY;
};

LifecycleTracker.prototype.getUptimeMs = function getUptimeMs() {
  if (this.startedAtMs === null || this.state === LIFECYCLE_STATES.STOPPED) {
    return 0;
  }
  return Date.now() - this.startedAtMs;
};

LifecycleTracker.prototype.getSnapshot = function getSnapshot() {
  return {
    name: this.name,
    descriptor: this.describe(),
    state: this.state,
    healthy: this.isHealthy(),
    uptimeMs: this.getUptimeMs(),
    createdAt: this.createdAt,
    recentTransitions: this.transitions.slice(-5),
  };
};
