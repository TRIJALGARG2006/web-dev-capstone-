import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadEnvConfig } from '../../../src/config/env.js';
import { createFoundationRuntime } from '../../../src/server.js';
import {
  createTestReceiverServer,
  verifyHookForgeSignature,
} from '../../../examples/test-receiver.js';

describe('Phase 1 - Native HTTP Server & Test Receiver', () => {
  let runtime;
  let baseUrl;
  let tmpLogDir;

  let receiver;
  let receiverBaseUrl;
  const testSecret = 'whsec_test_secret_12345';

  before(async () => {
    tmpLogDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hookforge-http-'));
    const config = loadEnvConfig({
      envFilePath: '',
      envSource: {
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: '0',
        LOG_DIR: tmpLogDir,
        LOG_TO_CONSOLE: 'false',
      },
    });

    runtime = await createFoundationRuntime({ config });
    const addr = await runtime.start();
    baseUrl = `http://${addr.host}:${addr.port}`;

    receiver = createTestReceiverServer({
      port: 0,
      host: '127.0.0.1',
      secret: testSecret,
    });
    const recvAddr = await receiver.start();
    receiverBaseUrl = `http://${recvAddr.host}:${recvAddr.port}`;
  });

  after(async () => {
    await runtime?.stop();
    await receiver?.stop();
    if (tmpLogDir) {
      await fs.rm(tmpLogDir, { recursive: true, force: true });
    }
  });

  it('serves /health and /ready probes', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'ok');

    const readyRes = await fetch(`${baseUrl}/ready`);
    assert.equal(readyRes.status, 200);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.ready, true);
  });

  it('handles dynamic route params, query params, and 404 errors', async () => {
    const res = await fetch(`${baseUrl}/api/v1/meta/circuitStates?filter=active`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.resource, 'circuitStates');
    assert.equal(json.filter, 'active');
    assert.deepEqual(json.data, ['CLOSED', 'OPEN', 'HALF_OPEN']);

    const missingRes = await fetch(`${baseUrl}/api/v1/meta/unknown`);
    assert.equal(missingRes.status, 404);
    const missingJson = await missingRes.json();
    assert.equal(missingJson.success, false);
    assert.equal(missingJson.error.code, 'NOT_FOUND');
  });

  it('parses JSON POST bodies on /echo and rejects invalid JSON', async () => {
    const okRes = await fetch(`${baseUrl}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'invoice.paid', amount: 1200 }),
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.received, true);
    assert.equal(okJson.payload.event, 'invoice.paid');

    const badRes = await fetch(`${baseUrl}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badRes.status, 400);
    const badJson = await badRes.json();
    assert.equal(badJson.error.code, 'VALIDATION_ERROR');
  });

  it('verifies HMAC signatures and simulates 200/429/500 on test receiver', async () => {
    const payload = JSON.stringify({ id: 'evt_1', type: 'payment.succeeded' });
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto
      .createHmac('sha256', testSecret)
      .update(`${ts}.${payload}`)
      .digest('hex');

    const validCheck = verifyHookForgeSignature(
      `t=${ts},v1=${sig}`,
      payload,
      testSecret,
    );
    assert.equal(validCheck.valid, true);

    const expiredCheck = verifyHookForgeSignature(
      `t=${ts - 600},v1=${sig}`,
      payload,
      testSecret,
      300,
    );
    assert.equal(expiredCheck.valid, false);

    const okRes = await fetch(`${receiverBaseUrl}/webhook?mode=200`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'HookForge-Signature': `t=${ts},v1=${sig}`,
      },
      body: payload,
    });
    assert.equal(okRes.status, 200);

    const rateRes = await fetch(`${receiverBaseUrl}/webhook?mode=429&retryAfter=7`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'HookForge-Signature': `t=${ts},v1=${sig}`,
      },
      body: payload,
    });
    assert.equal(rateRes.status, 429);
    assert.equal(rateRes.headers.get('retry-after'), '7');

    const unauthRes = await fetch(`${receiverBaseUrl}/webhook?mode=200`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'HookForge-Signature': `t=${ts},v1=deadbeef`,
      },
      body: payload,
    });
    assert.equal(unauthRes.status, 401);
  });
});
