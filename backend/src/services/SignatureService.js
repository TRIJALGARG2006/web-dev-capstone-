import crypto from 'node:crypto';
import { BaseService } from '../core/BaseService.js';
import { createPrefixedId, generateSecretToken } from '../utils/ids.js';

/**
 * Provides HMAC-SHA256 webhook signing, secret rotation with grace periods,
 * timing-safe signature comparison, and timestamp replay protection.
 */
export class SignatureService extends BaseService {
  constructor({ store, logger, eventBus, config }) {
    super({ name: 'SignatureService', logger, eventBus, config });
    this.store = store;
  }

  generateSigningSecret() {
    return generateSecretToken('whsec', 24);
  }

  /**
   * Computes HookForge-Signature header value: "t=UNIX_TIMESTAMP,v1=HEX_HMAC"
   * @param {string} rawPayload
   * @param {string} secret
   * @param {number} [timestamp]
   */
  signPayload(rawPayload, secret, timestamp = Math.floor(Date.now() / 1000)) {
    const signedContent = `${timestamp}.${rawPayload}`;
    const signature = crypto
      .createHmac('sha256', secret)
      .update(signedContent, 'utf8')
      .digest('hex');

    return {
      timestamp,
      signature,
      header: `t=${timestamp},v1=${signature}`,
    };
  }

  /**
   * Verifies a HookForge-Signature header using timing-safe comparison and
   * replay timestamp tolerance.
   *
   * @param {object} params
   * @param {string} params.signatureHeader
   * @param {string} params.rawPayload
   * @param {string | string[]} params.secrets
   * @param {number} [params.toleranceSeconds]
   */
  verifySignature({
    signatureHeader,
    rawPayload,
    secrets,
    toleranceSeconds = this.config?.security?.signatureToleranceSeconds || 300,
  }) {
    if (!signatureHeader || typeof signatureHeader !== 'string') {
      return { valid: false, reason: 'Missing HookForge-Signature header' };
    }

    const parts = Object.fromEntries(
      signatureHeader.split(',').map((segment) => {
        const idx = segment.indexOf('=');
        return idx > 0
          ? [segment.slice(0, idx).trim(), segment.slice(idx + 1).trim()]
          : ['', ''];
      }),
    );

    const timestamp = Number(parts.t);
    const receivedSig = parts.v1;

    if (!Number.isFinite(timestamp) || !receivedSig) {
      return { valid: false, reason: 'Malformed signature header format' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const drift = Math.abs(nowSec - timestamp);
    if (drift > toleranceSeconds) {
      return {
        valid: false,
        reason: `Timestamp outside replay tolerance (${drift}s > ${toleranceSeconds}s)`,
        timestamp,
      };
    }

    const secretList = Array.isArray(secrets) ? secrets : [secrets];
    const sigBuffer = Buffer.from(receivedSig, 'utf8');

    for (const secret of secretList.filter(Boolean)) {
      const expected = this.signPayload(rawPayload, secret, timestamp).signature;
      const expectedBuffer = Buffer.from(expected, 'utf8');
      if (
        sigBuffer.length === expectedBuffer.length &&
        crypto.timingSafeEqual(sigBuffer, expectedBuffer)
      ) {
        return { valid: true, timestamp };
      }
    }

    return { valid: false, reason: 'HMAC-SHA256 signature mismatch', timestamp };
  }

  async getActiveSecretsForEndpoint(endpointId) {
    const result = await this.store.findMany(
      'endpointSecrets',
      { endpointId },
      { sort: { version: -1 }, page: 1, limit: 10 },
    );
    const now = Date.now();
    return result.items.filter(
      (item) => !item.expiresAt || new Date(item.expiresAt).getTime() > now,
    );
  }

  async createInitialSecret({ endpointId, projectId }) {
    return this.store.create('endpointSecrets', {
      id: createPrefixedId('sec'),
      endpointId,
      projectId,
      version: 1,
      secret: this.generateSigningSecret(),
      isPrimary: true,
      expiresAt: null,
      rotatedAt: null,
    });
  }

  async rotateEndpointSecret({ endpointId, projectId, graceHours = 24 }) {
    const existing = await this.store.findMany(
      'endpointSecrets',
      { endpointId },
      { sort: { version: -1 }, page: 1, limit: 20 },
    );
    const latestVersion = existing.items[0]?.version || 0;
    const graceExpiresAt = new Date(
      Date.now() + graceHours * 3600 * 1000,
    ).toISOString();

    for (const old of existing.items) {
      if (old.isPrimary) {
        await this.store.updateById('endpointSecrets', old.id, {
          isPrimary: false,
          expiresAt: graceExpiresAt,
          rotatedAt: new Date().toISOString(),
        });
      }
    }

    return this.store.create('endpointSecrets', {
      id: createPrefixedId('sec'),
      endpointId,
      projectId,
      version: latestVersion + 1,
      secret: this.generateSigningSecret(),
      isPrimary: true,
      expiresAt: null,
      rotatedAt: null,
    });
  }
}
