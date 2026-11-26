import Redis from 'ioredis';

/**
 * Initializes ioredis when QUEUE_DRIVER is 'bullmq' or 'auto' (with fast fallback
 * to local queue mode if Redis is not running locally).
 */
export const createRedisClient = async ({ config, logger = null }) => {
  const driver = config.redis.driver || 'auto';
  if (driver === 'local') {
    await logger?.info('Queue configured in local in-process mode');
    return { redis: null, queueDriver: 'local' };
  }

  const client = new Redis(config.redis.url, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
    connectTimeout: 2000,
    retryStrategy: driver === 'bullmq' ? (times) => Math.min(times * 200, 3000) : () => null,
  });

  try {
    await client.connect();
    await client.ping();
    await logger?.info('Connected to Redis for BullMQ & distributed circuit breakers');
    return { redis: client, queueDriver: 'bullmq' };
  } catch (err) {
    client.disconnect();
    if (driver === 'bullmq') {
      throw err;
    }
    await logger?.warn(
      'Redis unavailable in auto mode; falling back to local queue & in-process circuit breaker',
      { reason: err.message },
    );
    return { redis: null, queueDriver: 'local' };
  }
};
