import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  AppError,
  ConfigurationError,
  ValidationError,
  NotFoundError,
} from '../../../src/core/AppError.js';
import { loadEnvConfig, parseEnvContent } from '../../../src/config/env.js';
import { HookForgeEventBus, EVENT_TYPES } from '../../../src/core/EventBus.js';
import {
  ComponentNode,
  LifecycleTracker,
  LIFECYCLE_STATES,
} from '../../../src/core/LifecycleTracker.js';
import { FileLogger } from '../../../src/core/FileLogger.js';
import { BaseService } from '../../../src/core/BaseService.js';

describe('Phase 1 - Node.js Foundations', () => {
  it('parses .env content and gives process env precedence', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hookforge-env-'));
    const envPath = path.join(tmpDir, '.env');

    await fs.writeFile(
      envPath,
      '# comment\nAPP_NAME="HookForge Test"\nPORT=4100\nLOG_LEVEL=debug\n',
      'utf8',
    );

    const parsed = parseEnvContent('FOO=bar\nQUOTED="hello world"\n');
    assert.equal(parsed.FOO, 'bar');
    assert.equal(parsed.QUOTED, 'hello world');

    const config = loadEnvConfig({
      envFilePath: envPath,
      envSource: { PORT: '4200', NODE_ENV: 'test' },
    });

    assert.equal(config.app.name, 'HookForge Test');
    assert.equal(config.server.port, 4200);
    assert.equal(config.logging.level, 'debug');
    assert.equal(config.app.isTest, true);
    assert.ok(Object.isFrozen(config));

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('throws ConfigurationError on invalid NODE_ENV or PORT', () => {
    assert.throws(
      () =>
        loadEnvConfig({
          envFilePath: '',
          envSource: { NODE_ENV: 'invalid_env' },
        }),
      ConfigurationError,
    );

    assert.throws(
      () =>
        loadEnvConfig({
          envFilePath: '',
          envSource: { PORT: 'not-a-number' },
        }),
      ConfigurationError,
    );
  });

  it('formats AppError subclasses cleanly without leaking stacks by default', () => {
    const err = new ValidationError('Invalid payload', { field: 'url' });
    assert.equal(err.statusCode, 400);
    assert.equal(err.isOperational, true);

    const json = err.toJSON(false);
    assert.equal(json.success, false);
    assert.equal(json.error.code, 'VALIDATION_ERROR');
    assert.equal(json.error.details.field, 'url');
    assert.equal('stack' in json.error, false);

    const wrapped = AppError.from(new Error('boom'));
    assert.equal(wrapped.statusCode, 500);
    assert.equal(wrapped.isOperational, false);

    const notFound = new NotFoundError('Endpoint missing');
    assert.equal(notFound.statusCode, 404);
  });

  it('demonstrates prototype-chain inheritance in LifecycleTracker', () => {
    const transitions = [];
    const tracker = new LifecycleTracker('redis', {
      kind: 'infra',
      onTransition: (record) => transitions.push(record),
    });

    assert.ok(tracker instanceof LifecycleTracker);
    assert.ok(tracker instanceof ComponentNode);
    assert.equal(tracker.describe(), 'infra:redis');
    assert.deepEqual(tracker.getPrototypeChain(), [
      'LifecycleTracker',
      'ComponentNode',
    ]);
    assert.equal(tracker.isHealthy(), false);

    tracker.transitionTo(LIFECYCLE_STATES.READY, 'Ping succeeded');
    assert.equal(tracker.isHealthy(), true);
    assert.equal(transitions.length, 1);
    assert.equal(transitions[0].to, LIFECYCLE_STATES.READY);
  });

  it('isolates failing listeners in HookForgeEventBus and tracks stats', () => {
    const bus = new HookForgeEventBus({ historyLimit: 5 });
    let capturedError = null;
    let healthyCount = 0;

    bus.on('bus.listener_error', (info) => {
      capturedError = info;
    });
    bus.on(EVENT_TYPES.HEALTH_CHECK, () => {
      throw new Error('observer crash');
    });
    bus.on(EVENT_TYPES.HEALTH_CHECK, () => {
      healthyCount += 1;
    });

    const envelope = bus.emitEvent(EVENT_TYPES.HEALTH_CHECK, { ok: true });
    assert.ok(envelope.id);
    assert.equal(healthyCount, 1);
    assert.ok(capturedError);
    assert.equal(bus.getStats()[EVENT_TYPES.HEALTH_CHECK], 1);
    assert.equal(bus.getRecentEvents({ limit: 5 }).length, 1);
  });

  it('writes and reads structured JSONL logs asynchronously via FileLogger', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hookforge-logs-'));
    const bus = new HookForgeEventBus();

    const logger = new FileLogger({
      logDir: tmpDir,
      level: 'info',
      service: 'test-svc',
      writeToConsole: false,
      eventBus: bus,
    });

    await logger.debug('ignored debug log');
    await Promise.all([
      logger.info('first message', { step: 1 }),
      logger.warn('second message', { step: 2 }),
    ]);

    const records = await logger.readRecentLogs(10);
    assert.equal(records.length, 2);
    assert.equal(records[0].message, 'first message');
    assert.equal(records[1].level, 'warn');

    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('wraps operations and normalizes errors in BaseService', async () => {
    const bus = new HookForgeEventBus();
    class SampleService extends BaseService {}
    const svc = new SampleService({ name: 'SampleService', eventBus: bus });

    svc.markReady();
    assert.equal(svc.lifecycle.isHealthy(), true);

    const output = await svc.execute('compute', async () => 42);
    assert.equal(output, 42);

    await assert.rejects(
      () =>
        svc.execute('failOp', async () => {
          throw new Error('unexpected failure');
        }),
      (err) => err instanceof AppError && err.statusCode === 500,
    );
  });
});
