import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigurationError } from '../core/AppError.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_ROOT = path.resolve(__dirname, '..', '..');

const VALID_ENVS = new Set(['development', 'test', 'production']);
const VALID_LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error']);

/**
 * Parses key=value lines from a .env file using pure Node.js fs/path modules.
 * Existing process.env values take precedence over file values.
 *
 * @param {string} rawContent
 * @returns {Record<string, string>}
 */
export const parseEnvContent = (rawContent) => {
  const parsed = {};
  const lines = rawContent.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key) {
      parsed[key] = value;
    }
  }

  return parsed;
};

/**
 * Parses and validates an integer environment variable.
 * @param {string | undefined} rawValue
 * @param {number} fallback
 * @param {string} key
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
const parsePortOrInt = (rawValue, fallback, key, min = 0, max = 65535) => {
  if (rawValue === undefined || rawValue === '') {
    return fallback;
  }
  const num = Number(rawValue);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new ConfigurationError(
      `Invalid integer configuration for ${key}: "${rawValue}"`,
      { key, min, max },
    );
  }
  return num;
};

/**
 * Loads configuration from an optional .env file and process.env overrides,
 * then returns a deeply structured, frozen config object.
 *
 * @param {object} [options]
 * @param {string} [options.envFilePath]
 * @param {Record<string, string | undefined>} [options.envSource]
 * @returns {Readonly<object>}
 */
export const loadEnvConfig = ({
  envFilePath = path.join(BACKEND_ROOT, '.env'),
  envSource = process.env,
} = {}) => {
  let fileVars = {};

  if (envFilePath && fs.existsSync(envFilePath)) {
    const raw = fs.readFileSync(envFilePath, 'utf8');
    fileVars = parseEnvContent(raw);
  }

  const merged = {
    ...fileVars,
    ...envSource,
  };

  const nodeEnv = (merged.NODE_ENV || 'development').toLowerCase();
  if (!VALID_ENVS.has(nodeEnv)) {
    throw new ConfigurationError(
      `NODE_ENV must be one of: ${[...VALID_ENVS].join(', ')}`,
      { received: merged.NODE_ENV },
    );
  }

  const logLevel = (merged.LOG_LEVEL || 'info').toLowerCase();
  if (!VALID_LOG_LEVELS.has(logLevel)) {
    throw new ConfigurationError(
      `LOG_LEVEL must be one of: ${[...VALID_LOG_LEVELS].join(', ')}`,
      { received: merged.LOG_LEVEL },
    );
  }

  const rawLogDir = merged.LOG_DIR || './logs';
  const resolvedLogDir = path.isAbsolute(rawLogDir)
    ? rawLogDir
    : path.resolve(BACKEND_ROOT, rawLogDir);

  const rawDataFile = merged.DATA_FILE || './data/hookforge-db.json';
  const resolvedDataFile = path.isAbsolute(rawDataFile)
    ? rawDataFile
    : path.resolve(BACKEND_ROOT, rawDataFile);

  const storageDriver = (merged.STORAGE_DRIVER || 'auto').toLowerCase();
  const queueDriver = (merged.QUEUE_DRIVER || 'auto').toLowerCase();
  if (!['auto', 'mongo', 'local'].includes(storageDriver)) {
    throw new ConfigurationError(
      `STORAGE_DRIVER must be auto, mongo, or local`,
      { received: merged.STORAGE_DRIVER },
    );
  }
  if (!['auto', 'bullmq', 'local'].includes(queueDriver)) {
    throw new ConfigurationError(
      `QUEUE_DRIVER must be auto, bullmq, or local`,
      { received: merged.QUEUE_DRIVER },
    );
  }

  const jwtSecret =
    merged.JWT_SECRET ||
    (nodeEnv === 'production' ? '' : 'hookforge-dev-jwt-secret-change-in-prod-32');
  const apiKeyPepper =
    merged.API_KEY_PEPPER ||
    (nodeEnv === 'production' ? '' : 'hookforge-dev-apikey-pepper-change-in-prod');

  if (nodeEnv === 'production' && (!jwtSecret || !apiKeyPepper)) {
    throw new ConfigurationError(
      'JWT_SECRET and API_KEY_PEPPER are required in production',
    );
  }

  const config = {
    app: {
      name: merged.APP_NAME || 'HookForge',
      env: nodeEnv,
      isProduction: nodeEnv === 'production',
      isTest: nodeEnv === 'test',
      rootDir: BACKEND_ROOT,
    },
    server: {
      host: merged.HOST || '127.0.0.1',
      port: parsePortOrInt(merged.PORT, 4000, 'PORT', 0, 65535),
      workerHealthPort: parsePortOrInt(
        merged.WORKER_HEALTH_PORT,
        4001,
        'WORKER_HEALTH_PORT',
        0,
        65535,
      ),
      outboxHealthPort: parsePortOrInt(
        merged.OUTBOX_HEALTH_PORT,
        4002,
        'OUTBOX_HEALTH_PORT',
        0,
        65535,
      ),
      maxBodyBytes: parsePortOrInt(
        merged.MAX_BODY_BYTES,
        1048576,
        'MAX_BODY_BYTES',
        1024,
        52428800,
      ),
      corsOrigin: merged.CORS_ORIGIN || '*',
      rateLimitWindowMs: parsePortOrInt(
        merged.RATE_LIMIT_WINDOW_MS,
        60000,
        'RATE_LIMIT_WINDOW_MS',
        1000,
        3600000,
      ),
      rateLimitMax: parsePortOrInt(
        merged.RATE_LIMIT_MAX,
        300,
        'RATE_LIMIT_MAX',
        5,
        100000,
      ),
    },
    logging: {
      level: logLevel,
      dir: resolvedLogDir,
      writeToFile: merged.LOG_TO_FILE !== 'false',
      writeToConsole: merged.LOG_TO_CONSOLE !== 'false',
    },
    database: {
      driver: storageDriver,
      uri: merged.MONGODB_URI || 'mongodb://127.0.0.1:27017/hookforge?replicaSet=rs0',
      dataFile: resolvedDataFile,
    },
    redis: {
      driver: queueDriver,
      url: merged.REDIS_URL || 'redis://127.0.0.1:6379',
    },
    security: {
      jwtSecret,
      jwtExpiresIn: merged.JWT_EXPIRES_IN || '1d',
      apiKeyPepper,
      signatureToleranceSeconds: parsePortOrInt(
        merged.SIGNATURE_TOLERANCE_SECONDS,
        300,
        'SIGNATURE_TOLERANCE_SECONDS',
        30,
        3600,
      ),
    },
    webhook: {
      timeoutMs: parsePortOrInt(
        merged.WEBHOOK_TIMEOUT_MS,
        5000,
        'WEBHOOK_TIMEOUT_MS',
        200,
        60000,
      ),
      outboxPollIntervalMs: parsePortOrInt(
        merged.OUTBOX_POLL_INTERVAL_MS,
        250,
        'OUTBOX_POLL_INTERVAL_MS',
        50,
        30000,
      ),
      circuitFailureThreshold: parsePortOrInt(
        merged.CIRCUIT_FAILURE_THRESHOLD,
        3,
        'CIRCUIT_FAILURE_THRESHOLD',
        1,
        100,
      ),
      circuitOpenCooldownMs: parsePortOrInt(
        merged.CIRCUIT_OPEN_COOLDOWN_MS,
        15000,
        'CIRCUIT_OPEN_COOLDOWN_MS',
        500,
        600000,
      ),
      circuitHalfOpenProbes: parsePortOrInt(
        merged.CIRCUIT_HALF_OPEN_PROBES,
        1,
        'CIRCUIT_HALF_OPEN_PROBES',
        1,
        10,
      ),
    },
    ai: {
      provider: (merged.AI_PROVIDER || 'auto').toLowerCase(),
      geminiApiKey: merged.GEMINI_API_KEY || '',
      openaiApiKey: merged.OPENAI_API_KEY || '',
      model: merged.AI_MODEL || '',
    },
  };

  return Object.freeze(config);
};
