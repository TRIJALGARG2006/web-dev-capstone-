import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

/**
 * Local native Node.js webhook receiver simulator for testing HookForge
 * delivery behavior across HTTP 200, 400, 429, 500, slow responses, and
 * dropped connections, plus HookForge-Signature HMAC-SHA256 verification.
 *
 * Usage:
 *   node examples/test-receiver.js
 *   POST http://127.0.0.1:4500/webhook?mode=200
 *   POST http://127.0.0.1:4500/webhook?mode=429&retryAfter=5
 *   POST http://127.0.0.1:4500/webhook?mode=500
 *   POST http://127.0.0.1:4500/webhook?mode=slow&delayMs=2500
 *   POST http://127.0.0.1:4500/webhook?mode=drop
 */

const DEFAULT_PORT = Number(process.env.RECEIVER_PORT || 4500);
const SIGNING_SECRET = process.env.WEBHOOK_TEST_SECRET || '';
const TOLERANCE_SECONDS = Number(process.env.SIGNATURE_TOLERANCE_SECONDS || 300);

/**
 * Verifies a HookForge-Signature header: "t=UNIX_TIMESTAMP,v1=HEX_SIGNATURE"
 * using timing-safe comparison and timestamp replay protection.
 *
 * @param {string | undefined} headerValue
 * @param {string} rawBody
 * @param {string} secret
 * @param {number} [toleranceSeconds=300]
 */
export const verifyHookForgeSignature = (
  headerValue,
  rawBody,
  secret,
  toleranceSeconds = TOLERANCE_SECONDS,
) => {
  if (!headerValue || !secret) {
    return { valid: false, reason: 'Missing signature header or secret' };
  }

  const parts = Object.fromEntries(
    headerValue.split(',').map((item) => {
      const idx = item.indexOf('=');
      return idx > 0 ? [item.slice(0, idx).trim(), item.slice(idx + 1).trim()] : ['', ''];
    }),
  );

  const timestamp = Number(parts.t);
  const signature = parts.v1;

  if (!Number.isFinite(timestamp) || !signature) {
    return { valid: false, reason: 'Malformed HookForge-Signature header' };
  }

  const ageSeconds = Math.floor(Date.now() / 1000) - timestamp;
  if (Math.abs(ageSeconds) > toleranceSeconds) {
    return { valid: false, reason: `Timestamp outside tolerance (${ageSeconds}s)` };
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const sigBuffer = Buffer.from(signature, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');

  if (
    sigBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(sigBuffer, expectedBuffer)
  ) {
    return { valid: false, reason: 'HMAC signature mismatch' };
  }

  return { valid: true, timestamp };
};

export const createTestReceiverServer = ({
  port = DEFAULT_PORT,
  host = '127.0.0.1',
  secret = SIGNING_SECRET,
} = {}) => {
  const receivedEvents = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', receivedCount: receivedEvents.length }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: receivedEvents.length, events: receivedEvents }));
      return;
    }

    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');

    const mode = String(url.searchParams.get('mode') || req.headers['x-mock-mode'] || '200');
    const delayMs = Number(url.searchParams.get('delayMs') || 1500);
    const retryAfter = String(url.searchParams.get('retryAfter') || '5');

    let signatureVerification = null;
    if (secret) {
      signatureVerification = verifyHookForgeSignature(
        req.headers['hookforge-signature'],
        rawBody,
        secret,
      );
      if (!signatureVerification.valid) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            accepted: false,
            error: signatureVerification.reason,
          }),
        );
        return;
      }
    }

    receivedEvents.push({
      receivedAt: new Date().toISOString(),
      mode,
      path: url.pathname,
      headers: req.headers,
      body: rawBody,
      signatureVerification,
    });

    if (mode === 'drop') {
      req.socket.destroy();
      return;
    }

    if (mode === 'slow') {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ accepted: true, delayedMs: delayMs }));
      return;
    }

    const statusCode = Number(mode);
    if (statusCode === 429) {
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': retryAfter,
      });
      res.end(JSON.stringify({ accepted: false, error: 'Rate limited by test receiver' }));
      return;
    }

    if ([400, 500, 502, 503].includes(statusCode)) {
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ accepted: false, simulatedStatus: statusCode }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ accepted: true, mode: '200' }));
  });

  return {
    server,
    receivedEvents,
    start: () =>
      new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ host, port: typeof addr === 'object' && addr ? addr.port : port });
        });
      }),
    stop: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
};

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const receiver = createTestReceiverServer();
  const addr = await receiver.start();
  console.log(`HookForge test receiver listening on http://${addr.host}:${addr.port}`);
}
