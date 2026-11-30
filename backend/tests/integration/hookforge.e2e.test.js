import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';

import { loadEnvConfig } from '../../src/config/env.js';
import { createHookForgeRuntime } from '../../src/server.js';
import { createTestReceiverServer } from '../../examples/test-receiver.js';

const waitFor = async (predicate, timeoutMs = 4000, intervalMs = 40) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await predicate();
    if (res) return res;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
};

describe('HookForge End-to-End Integration Suite', () => {
  let runtime;
  let app;
  let receiver;
  let receiverUrl;
  let tmpDir;

  let jwtToken;
  let viewerToken;
  let projectId;
  let apiKey;
  let endpointId;
  let signingSecret;
  let dlqId;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hookforge-e2e-'));
    const config = loadEnvConfig({
      envFilePath: '',
      envSource: {
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: '0',
        STORAGE_DRIVER: 'local',
        QUEUE_DRIVER: 'local',
        DATA_FILE: path.join(tmpDir, 'db.json'),
        LOG_DIR: path.join(tmpDir, 'logs'),
        LOG_TO_CONSOLE: 'false',
        OUTBOX_POLL_INTERVAL_MS: '50',
        CIRCUIT_FAILURE_THRESHOLD: '2',
        CIRCUIT_OPEN_COOLDOWN_MS: '600',
        WEBHOOK_TIMEOUT_MS: '1500',
      },
    });

    runtime = await createHookForgeRuntime({ configOverrides: { config } });
    app = runtime.app;

    receiver = createTestReceiverServer({ port: 0, host: '127.0.0.1' });
    const addr = await receiver.start();
    receiverUrl = `http://${addr.host}:${addr.port}`;
  });

  after(async () => {
    await runtime?.stop();
    await receiver?.stop();
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('registers, logs in, enforces RBAC, and revokes tokens on logout', async () => {
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({
        name: 'Alex Sharma',
        email: 'alex.sharma99@gmail.com',
        password: 'Password123!',
        role: 'developer',
      })
      .expect(201);
    assert.equal(reg.body.data.user.email, 'alex.sharma99@gmail.com');
    assert.equal('passwordHash' in reg.body.data.user, false);

    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'alex.sharma99@gmail.com', password: 'Password123!' })
      .expect(200);
    jwtToken = login.body.data.token;
    assert.ok(jwtToken);

    const viewerReg = await request(app)
      .post('/api/v1/auth/register')
      .send({
        name: 'Viewer User',
        email: 'viewer.demo24@gmail.com',
        password: 'Password123!',
        role: 'viewer',
      })
      .expect(201);
    viewerToken = viewerReg.body.data.token;

    await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ name: 'Blocked Project' })
      .expect(403);

    await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(200);

    await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${viewerToken}`)
      .expect(401);
  });

  it('creates project, API key, endpoint, and delivers signed webhook via outbox', async () => {
    const projRes = await request(app)
      .post('/api/v1/projects')
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({ name: 'Demo Commerce', environment: 'development' })
      .expect(201);
    projectId = projRes.body.data.project.id;

    const keyRes = await request(app)
      .post(`/api/v1/projects/${projectId}/api-keys`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({ name: 'CI Ingestion Key' })
      .expect(201);
    apiKey = keyRes.body.data.rawKey;
    assert.ok(apiKey.startsWith('hf_live_'));

    const epRes = await request(app)
      .post(`/api/v1/projects/${projectId}/endpoints`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({
        name: 'Orders Webhook',
        url: `${receiverUrl}/webhook?mode=200`,
        eventTypes: ['order.*'],
        circuitThreshold: 2,
        circuitCooldownMs: 600,
      })
      .expect(201);
    endpointId = epRes.body.data.endpoint.id;
    signingSecret = epRes.body.data.signingSecret;
    assert.ok(signingSecret.startsWith('whsec_'));

    // Update subscription to '*' for flexible testing
    await request(app)
      .patch(`/api/v1/endpoints/${endpointId}`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({ eventTypes: ['*'] })
      .expect(200);

    // Reject invalid API key
    await request(app)
      .post('/api/v1/events')
      .set('X-API-Key', 'hf_live_invalid')
      .send({ type: 'payment.succeeded', payload: { amount: 100 } })
      .expect(401);

    // Ingest with idempotency key
    const ingest1 = await request(app)
      .post('/api/v1/events')
      .set('X-API-Key', apiKey)
      .set('Idempotency-Key', 'idem-001')
      .send({ type: 'payment.succeeded', payload: { orderId: 'ord_1', amount: 500 } })
      .expect(202);
    const deliveryId = ingest1.body.data.deliveries[0].id;

    const ingestDup = await request(app)
      .post('/api/v1/events')
      .set('X-API-Key', apiKey)
      .set('Idempotency-Key', 'idem-001')
      .send({ type: 'payment.succeeded', payload: { orderId: 'ord_1', amount: 500 } })
      .expect(200);
    assert.equal(ingestDup.body.data.deduplicated, true);
    assert.equal(ingestDup.body.data.event.id, ingest1.body.data.event.id);

    const completed = await waitFor(async () => {
      const res = await request(app)
        .get(`/api/v1/deliveries/${deliveryId}`)
        .set('Authorization', `Bearer ${jwtToken}`);
      return res.body.data.delivery.status === 'SUCCEEDED' ? res.body.data : null;
    });

    assert.equal(completed.delivery.lastStatusCode, 200);
    assert.equal(completed.attempts.length, 1);
    assert.ok(completed.attempts[0].requestHeaders['HookForge-Signature']);

    // Verify captured signature via /api/v1/signatures/verify
    const lastReceived = receiver.receivedEvents.at(-1);
    const verifyRes = await request(app)
      .post('/api/v1/signatures/verify')
      .send({
        signatureHeader: lastReceived.headers['hookforge-signature'],
        rawPayload: lastReceived.body,
        secret: signingSecret,
      })
      .expect(200);
    assert.equal(verifyRes.body.data.valid, true);
  });

  it('sends permanent HTTP 400 directly to DLQ, opens circuit breaker, recovers, and replays safely', async () => {
    // Point endpoint to permanent HTTP 400
    await request(app)
      .patch(`/api/v1/endpoints/${endpointId}`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({ url: `${receiverUrl}/webhook?mode=400` })
      .expect(200);

    // Send 2 failing events to hit circuitThreshold=2
    for (let i = 1; i <= 2; i += 1) {
      const ev = await request(app)
        .post('/api/v1/events')
        .set('X-API-Key', apiKey)
        .send({ type: 'invoice.bad_request', payload: { seq: i } })
        .expect(202);
      const delId = ev.body.data.deliveries[0].id;
      await waitFor(async () => {
        const res = await request(app)
          .get(`/api/v1/deliveries/${delId}`)
          .set('Authorization', `Bearer ${jwtToken}`);
        return res.body.data.delivery.status === 'DEAD_LETTERED'
          ? res.body.data
          : null;
      });
    }

    const circuitRes = await request(app)
      .get(`/api/v1/endpoints/${endpointId}/circuit`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .expect(200);
    assert.equal(circuitRes.body.data.circuit.state, 'OPEN');

    // List DLQ
    const dlqList = await request(app)
      .get(`/api/v1/projects/${projectId}/dlq`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .expect(200);
    assert.ok(dlqList.body.data.items.length >= 2);
    dlqId = dlqList.body.data.items[0].id;

    // Restore endpoint to 200 and wait for cooldown so HALF_OPEN -> CLOSED recovery triggers naturally
    await request(app)
      .patch(`/api/v1/endpoints/${endpointId}`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({ url: `${receiverUrl}/webhook?mode=200` })
      .expect(200);

    await new Promise((r) => setTimeout(r, 650));

    const replayRes = await request(app)
      .post(`/api/v1/dlq/${dlqId}/replay`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .expect(202);
    const replayedDelId = replayRes.body.data.delivery.id;
    assert.notEqual(replayedDelId, replayRes.body.data.deadLetter.deliveryId);

    // Duplicate replay blocked with 409 Conflict
    await request(app)
      .post(`/api/v1/dlq/${dlqId}/replay`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .expect(409);

    const replayedOk = await waitFor(async () => {
      const res = await request(app)
        .get(`/api/v1/deliveries/${replayedDelId}`)
        .set('Authorization', `Bearer ${jwtToken}`);
      return res.body.data.delivery.status === 'SUCCEEDED' ? res.body.data : null;
    });
    assert.equal(replayedOk.delivery.status, 'SUCCEEDED');

    const recoveredCircuit = await request(app)
      .get(`/api/v1/endpoints/${endpointId}/circuit`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .expect(200);
    assert.equal(recoveredCircuit.body.data.circuit.state, 'CLOSED');
  });

  it('retries HTTP 429 with Retry-After and provides real analytics + RAG AI assistant', async () => {
    // Configure fast retry policy with 2 attempts
    const polRes = await request(app)
      .post(`/api/v1/projects/${projectId}/retry-policies`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({
        name: 'Fast 429 Test',
        isDefault: true,
        maxAttempts: 2,
        backoffSeconds: [0, 1],
        jitterRatio: 0,
      })
      .expect(201);

    await request(app)
      .patch(`/api/v1/endpoints/${endpointId}`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({
        url: `${receiverUrl}/webhook?mode=429&retryAfter=1`,
        retryPolicyId: polRes.body.data.policy.id,
        circuitThreshold: 10,
      })
      .expect(200);

    const ev = await request(app)
      .post('/api/v1/events')
      .set('X-API-Key', apiKey)
      .send({ type: 'rate.limit.test', payload: { test: true } })
      .expect(202);
    const delId = ev.body.data.deliveries[0].id;

    // Wait for both attempts to exhaust and land in DLQ
    const exhausted = await waitFor(async () => {
      const res = await request(app)
        .get(`/api/v1/deliveries/${delId}`)
        .set('Authorization', `Bearer ${jwtToken}`);
      return res.body.data.delivery.status === 'DEAD_LETTERED'
        ? res.body.data
        : null;
    }, 5000);
    assert.equal(exhausted.attempts.length, 2);
    assert.equal(exhausted.attempts[0].responseStatus, 429);
    assert.equal(exhausted.attempts[0].retryAfterSeconds, 1);

    const analytics = await request(app)
      .get(`/api/v1/projects/${projectId}/analytics`)
      .set('Authorization', `Bearer ${jwtToken}`)
      .expect(200);
    assert.ok(analytics.body.data.summary.totalEvents >= 4);
    assert.ok(analytics.body.data.summary.succeededDeliveries >= 2);
    assert.ok(analytics.body.data.summary.dlqCount >= 2);

    const aiRes = await request(app)
      .post('/api/v1/ai/ask')
      .set('Authorization', `Bearer ${jwtToken}`)
      .send({
        question: 'Why did this webhook delivery fail with HTTP 429?',
        projectId,
        deliveryId: delId,
      })
      .expect(200);
    assert.equal(aiRes.body.data.readOnlyGuardrail, true);
    assert.ok(aiRes.body.data.citations.length > 0);
    assert.ok(aiRes.body.data.answer.includes(delId));
  });
});
