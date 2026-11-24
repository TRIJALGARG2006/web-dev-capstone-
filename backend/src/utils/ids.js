import crypto from 'node:crypto';

/**
 * Generates Stripe/Svix-style prefixed identifiers (e.g., evt_a1b2c3d4e5f6).
 * @param {string} prefix
 * @returns {string}
 */
export const createPrefixedId = (prefix) =>
  `${prefix}_${crypto.randomBytes(12).toString('hex')}`;

/**
 * Generates a cryptographically strong secret with a readable prefix.
 * @param {string} prefix
 * @param {number} [bytes=24]
 * @returns {string}
 */
export const generateSecretToken = (prefix, bytes = 24) =>
  `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;

/**
 * Hashes an API key or token with SHA-256 + optional server pepper.
 * @param {string} rawToken
 * @param {string} [pepper='']
 * @returns {string}
 */
export const hashTokenWithPepper = (rawToken, pepper = '') =>
  crypto
    .createHmac('sha256', pepper || 'hookforge-pepper')
    .update(rawToken)
    .digest('hex');

/**
 * Generates a URL-safe slug from a project name.
 * @param {string} input
 * @returns {string}
 */
export const toSlug = (input) =>
  input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
