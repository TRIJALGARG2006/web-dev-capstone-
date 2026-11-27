import { BaseService } from '../core/BaseService.js';

export const CIRCUIT_STATES = Object.freeze({
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
});

// Atomic Lua script for Redis-backed distributed circuit breaker state transitions
const LUA_CAN_EXECUTE = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local maxProbes = tonumber(ARGV[2])

local state = redis.call('HGET', key, 'state') or 'CLOSED'
if state == 'OPEN' then
  local openUntil = tonumber(redis.call('HGET', key, 'openUntil') or '0')
  if now >= openUntil then
    redis.call('HSET', key, 'state', 'HALF_OPEN', 'halfOpenInFlight', '1', 'lastStateChangeAt', tostring(now))
    return {'ALLOW', 'HALF_OPEN'}
  end
  return {'BLOCK', 'OPEN', tostring(openUntil)}
elseif state == 'HALF_OPEN' then
  local inFlight = tonumber(redis.call('HGET', key, 'halfOpenInFlight') or '0')
  if inFlight < maxProbes then
    redis.call('HINCRBY', key, 'halfOpenInFlight', 1)
    return {'ALLOW', 'HALF_OPEN'}
  end
  return {'BLOCK', 'HALF_OPEN', '0'}
end

return {'ALLOW', 'CLOSED'}
`;

const LUA_RECORD_FAILURE = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local threshold = tonumber(ARGV[2])
local cooldownMs = tonumber(ARGV[3])
local reason = ARGV[4]

local state = redis.call('HGET', key, 'state') or 'CLOSED'
local failures = tonumber(redis.call('HINCRBY', key, 'consecutiveFailures', 1))
redis.call('HSET', key, 'lastFailureAt', tostring(now), 'lastFailureReason', reason)

if state == 'HALF_OPEN' or failures >= threshold then
  local openUntil = now + cooldownMs
  redis.call('HSET', key, 'state', 'OPEN', 'openUntil', tostring(openUntil), 'halfOpenInFlight', '0', 'lastStateChangeAt', tostring(now))
  redis.call('HINCRBY', key, 'totalOpenedCount', 1)
  return {'OPEN', tostring(failures), tostring(openUntil)}
end

return {'CLOSED', tostring(failures), '0'}
`;

const LUA_RECORD_SUCCESS = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local prevState = redis.call('HGET', key, 'state') or 'CLOSED'
redis.call('HSET', key, 'state', 'CLOSED', 'consecutiveFailures', '0', 'openUntil', '0', 'halfOpenInFlight', '0', 'lastSuccessAt', tostring(now))
if prevState ~= 'CLOSED' then
  redis.call('HSET', key, 'lastStateChangeAt', tostring(now))
end
return 'CLOSED'
`;

/**
 * Distributed per-endpoint Circuit Breaker supporting CLOSED, OPEN, and HALF_OPEN
 * states. Uses atomic Redis Lua operations when Redis is connected, and an
 * identical in-process state machine in local demo mode.
 */
export class CircuitBreaker extends BaseService {
  constructor({ redis = null, logger = null, eventBus = null, config = null } = {}) {
    super({ name: 'CircuitBreaker', logger, eventBus, config });
    this.redis = redis;
    this.localStates = new Map();
  }

  #redisKey(endpointId) {
    return `hookforge:circuit:${endpointId}`;
  }

  #defaultRecord() {
    return {
      state: CIRCUIT_STATES.CLOSED,
      consecutiveFailures: 0,
      openUntil: 0,
      halfOpenInFlight: 0,
      totalOpenedCount: 0,
      lastFailureAt: null,
      lastFailureReason: null,
      lastSuccessAt: null,
      lastStateChangeAt: new Date().toISOString(),
    };
  }

  async canExecute(endpoint) {
    const now = Date.now();
    const maxProbes = this.config?.webhook?.circuitHalfOpenProbes || 1;

    if (this.redis) {
      const [decision, state, openUntilRaw] = await this.redis.eval(
        LUA_CAN_EXECUTE,
        1,
        this.#redisKey(endpoint.id),
        now,
        maxProbes,
      );
      return {
        allowed: decision === 'ALLOW',
        state,
        openUntil: openUntilRaw ? Number(openUntilRaw) : null,
      };
    }

    const record = this.localStates.get(endpoint.id) || this.#defaultRecord();
    if (record.state === CIRCUIT_STATES.OPEN) {
      if (now >= record.openUntil) {
        record.state = CIRCUIT_STATES.HALF_OPEN;
        record.halfOpenInFlight = 1;
        record.lastStateChangeAt = new Date(now).toISOString();
        this.localStates.set(endpoint.id, record);
        return { allowed: true, state: CIRCUIT_STATES.HALF_OPEN, openUntil: null };
      }
      return {
        allowed: false,
        state: CIRCUIT_STATES.OPEN,
        openUntil: record.openUntil,
      };
    }

    if (record.state === CIRCUIT_STATES.HALF_OPEN) {
      if (record.halfOpenInFlight < maxProbes) {
        record.halfOpenInFlight += 1;
        this.localStates.set(endpoint.id, record);
        return { allowed: true, state: CIRCUIT_STATES.HALF_OPEN, openUntil: null };
      }
      return { allowed: false, state: CIRCUIT_STATES.HALF_OPEN, openUntil: null };
    }

    this.localStates.set(endpoint.id, record);
    return { allowed: true, state: CIRCUIT_STATES.CLOSED, openUntil: null };
  }

  async recordSuccess(endpoint) {
    const now = Date.now();
    if (this.redis) {
      await this.redis.eval(LUA_RECORD_SUCCESS, 1, this.#redisKey(endpoint.id), now);
      return this.getState(endpoint.id);
    }

    const record = this.localStates.get(endpoint.id) || this.#defaultRecord();
    const changed = record.state !== CIRCUIT_STATES.CLOSED;
    record.state = CIRCUIT_STATES.CLOSED;
    record.consecutiveFailures = 0;
    record.openUntil = 0;
    record.halfOpenInFlight = 0;
    record.lastSuccessAt = new Date(now).toISOString();
    if (changed) {
      record.lastStateChangeAt = new Date(now).toISOString();
    }
    this.localStates.set(endpoint.id, record);
    return { endpointId: endpoint.id, ...record };
  }

  async recordFailure(endpoint, reason = 'Delivery failed') {
    const now = Date.now();
    const threshold =
      endpoint.circuitThreshold ||
      this.config?.webhook?.circuitFailureThreshold ||
      3;
    const cooldownMs =
      endpoint.circuitCooldownMs ||
      this.config?.webhook?.circuitOpenCooldownMs ||
      15000;

    if (this.redis) {
      await this.redis.eval(
        LUA_RECORD_FAILURE,
        1,
        this.#redisKey(endpoint.id),
        now,
        threshold,
        cooldownMs,
        String(reason).slice(0, 200),
      );
      return this.getState(endpoint.id);
    }

    const record = this.localStates.get(endpoint.id) || this.#defaultRecord();
    record.consecutiveFailures += 1;
    record.lastFailureAt = new Date(now).toISOString();
    record.lastFailureReason = String(reason).slice(0, 200);

    if (
      record.state === CIRCUIT_STATES.HALF_OPEN ||
      record.consecutiveFailures >= threshold
    ) {
      record.state = CIRCUIT_STATES.OPEN;
      record.openUntil = now + cooldownMs;
      record.halfOpenInFlight = 0;
      record.totalOpenedCount += 1;
      record.lastStateChangeAt = new Date(now).toISOString();
    }

    this.localStates.set(endpoint.id, record);
    return { endpointId: endpoint.id, ...record };
  }

  async getState(endpointId) {
    if (this.redis) {
      const hash = await this.redis.hgetall(this.#redisKey(endpointId));
      if (!hash || Object.keys(hash).length === 0) {
        return { endpointId, ...this.#defaultRecord() };
      }
      return {
        endpointId,
        state: hash.state || CIRCUIT_STATES.CLOSED,
        consecutiveFailures: Number(hash.consecutiveFailures || 0),
        openUntil: Number(hash.openUntil || 0) || null,
        halfOpenInFlight: Number(hash.halfOpenInFlight || 0),
        totalOpenedCount: Number(hash.totalOpenedCount || 0),
        lastFailureAt: hash.lastFailureAt
          ? new Date(Number(hash.lastFailureAt)).toISOString()
          : null,
        lastFailureReason: hash.lastFailureReason || null,
        lastSuccessAt: hash.lastSuccessAt
          ? new Date(Number(hash.lastSuccessAt)).toISOString()
          : null,
        lastStateChangeAt: hash.lastStateChangeAt
          ? new Date(Number(hash.lastStateChangeAt)).toISOString()
          : null,
      };
    }

    const record = this.localStates.get(endpointId) || this.#defaultRecord();
    return {
      endpointId,
      ...record,
      openUntil: record.openUntil || null,
    };
  }

  async reset(endpointId) {
    if (this.redis) {
      await this.redis.del(this.#redisKey(endpointId));
      return this.getState(endpointId);
    }
    this.localStates.delete(endpointId);
    return this.getState(endpointId);
  }
}
