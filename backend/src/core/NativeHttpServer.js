import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { AppError, NotFoundError, ValidationError } from './AppError.js';
import { EVENT_TYPES } from './EventBus.js';
import { LifecycleTracker, LIFECYCLE_STATES } from './LifecycleTracker.js';

/**
 * Native Node.js HTTP server demonstrating core node:http, node:url, async
 * stream body parsing, parameterized routing, centralized error handling,
 * and graceful shutdown.
 *
 * Used directly in Phase 1 and retained in Phases 4+ as the lightweight
 * health/diagnostics server for background worker and outbox processes.
 */
export class NativeHttpServer {
  /**
   * @param {object} options
   * @param {string} [options.name='http-server']
   * @param {string} [options.host='127.0.0.1']
   * @param {number} [options.port=4000]
   * @param {number} [options.maxBodyBytes=1048576]
   * @param {boolean} [options.includeStack=false]
   * @param {import('./FileLogger.js').FileLogger} [options.logger]
   * @param {import('./EventBus.js').HookForgeEventBus} [options.eventBus]
   */
  constructor({
    name = 'http-server',
    host = '127.0.0.1',
    port = 4000,
    maxBodyBytes = 1048576,
    includeStack = false,
    logger = null,
    eventBus = null,
  } = {}) {
    this.name = name;
    this.host = host;
    this.port = port;
    this.maxBodyBytes = maxBodyBytes;
    this.includeStack = includeStack;
    this.logger = logger;
    this.eventBus = eventBus;
    this.routes = [];
    this.server = null;
    this.activePort = null;

    this.lifecycle = new LifecycleTracker(this.name, {
      kind: 'http',
      onTransition: (transition) => {
        this.eventBus?.emitEvent(EVENT_TYPES.COMPONENT_STATE_CHANGED, transition);
      },
    });
  }

  /**
   * Registers a route handler supporting static paths and :param segments.
   * @param {string} method
   * @param {string} pattern
   * @param {(ctx: object) => Promise<void> | void} handler
   */
  registerRoute(method, pattern, handler) {
    const normalizedMethod = method.toUpperCase();
    const paramNames = [];
    const regexSource = pattern
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          paramNames.push(segment.slice(1));
          return '([^/]+)';
        }
        return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');

    this.routes.push({
      method: normalizedMethod,
      pattern,
      regex: new RegExp(`^${regexSource}/?$`),
      paramNames,
      handler,
    });
    return this;
  }

  /**
   * Matches an HTTP method and pathname to a registered route.
   * @param {string} method
   * @param {string} pathname
   */
  matchRoute(method, pathname) {
    const upper = method.toUpperCase();
    for (const route of this.routes) {
      if (route.method !== upper) {
        continue;
      }
      const match = route.regex.exec(pathname);
      if (!match) {
        continue;
      }
      const params = {};
      route.paramNames.forEach((paramName, idx) => {
        params[paramName] = decodeURIComponent(match[idx + 1]);
      });
      return { handler: route.handler, params };
    }
    return null;
  }

  /**
   * Reads and parses a JSON request body asynchronously from the Node stream.
   * @param {http.IncomingMessage} req
   * @returns {Promise<unknown>}
   */
  async readJsonBody(req) {
    const chunks = [];
    let totalBytes = 0;

    for await (const chunk of req) {
      totalBytes += chunk.length;
      if (totalBytes > this.maxBodyBytes) {
        throw new AppError('Request payload exceeds maximum allowed size', {
          statusCode: 413,
          code: 'PAYLOAD_TOO_LARGE',
        });
      }
      chunks.push(chunk);
    }

    if (chunks.length === 0) {
      return null;
    }

    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
      return null;
    }

    try {
      return JSON.parse(raw);
    } catch {
      throw new ValidationError('Invalid JSON request body');
    }
  }

  /**
   * Writes a JSON response with consistent headers.
   * @param {http.ServerResponse} res
   * @param {number} statusCode
   * @param {unknown} payload
   * @param {Record<string, string>} [extraHeaders={}]
   */
  sendJson(res, statusCode, payload, extraHeaders = {}) {
    if (res.writableEnded) {
      return;
    }
    const body = JSON.stringify(payload, null, 2);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'X-Powered-By': 'HookForge-Native-HTTP',
      ...extraHeaders,
    });
    res.end(body);
  }

  async #handleRequest(req, res) {
    const requestId = req.headers['x-request-id'] || randomUUID();
    const startNs = process.hrtime.bigint();
    const parsedUrl = new URL(
      req.url || '/',
      `http://${req.headers.host || `${this.host}:${this.port}`}`,
    );

    const query = Object.fromEntries(parsedUrl.searchParams.entries());
    const matched = this.matchRoute(req.method || 'GET', parsedUrl.pathname);

    try {
      if (!matched) {
        throw new NotFoundError(
          `Route not found: ${req.method} ${parsedUrl.pathname}`,
        );
      }

      const method = (req.method || 'GET').toUpperCase();
      const body =
        method === 'POST' || method === 'PUT' || method === 'PATCH'
          ? await this.readJsonBody(req)
          : null;

      await matched.handler({
        req,
        res,
        requestId,
        pathname: parsedUrl.pathname,
        params: matched.params,
        query,
        body,
        sendJson: (statusCode, data, headers) =>
          this.sendJson(res, statusCode, data, {
            'X-Request-Id': requestId,
            ...headers,
          }),
      });

      const durationMs = Number(
        (Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2),
      );
      this.eventBus?.emitEvent(EVENT_TYPES.HTTP_REQUEST, {
        requestId,
        method: req.method,
        path: parsedUrl.pathname,
        statusCode: res.statusCode,
        durationMs,
      });
      await this.logger?.info(`${req.method} ${parsedUrl.pathname}`, {
        requestId,
        statusCode: res.statusCode,
        durationMs,
      });
    } catch (err) {
      const appError = AppError.from(err);
      const durationMs = Number(
        (Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(2),
      );

      this.eventBus?.emitEvent(EVENT_TYPES.HTTP_ERROR, {
        requestId,
        method: req.method,
        path: parsedUrl.pathname,
        statusCode: appError.statusCode,
        code: appError.code,
        message: appError.message,
        durationMs,
      });

      await this.logger?.error(`HTTP error on ${req.method} ${parsedUrl.pathname}`, {
        requestId,
        statusCode: appError.statusCode,
        code: appError.code,
        message: appError.message,
      });

      this.sendJson(
        res,
        appError.statusCode,
        appError.toJSON(this.includeStack),
        { 'X-Request-Id': requestId },
      );
    }
  }

  /**
   * Starts listening on the configured host and port.
   * @returns {Promise<{ host: string, port: number }>}
   */
  start() {
    this.lifecycle.transitionTo(LIFECYCLE_STATES.INITIALIZING, 'Starting server');

    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        this.#handleRequest(req, res);
      });

      this.server.once('error', (err) => {
        this.lifecycle.transitionTo(LIFECYCLE_STATES.DEGRADED, err.message);
        reject(err);
      });

      this.server.listen(this.port, this.host, () => {
        const address = this.server.address();
        this.activePort =
          typeof address === 'object' && address ? address.port : this.port;
        this.lifecycle.transitionTo(
          LIFECYCLE_STATES.READY,
          `Listening on ${this.host}:${this.activePort}`,
        );
        this.eventBus?.emitEvent(EVENT_TYPES.SERVER_STARTED, {
          name: this.name,
          host: this.host,
          port: this.activePort,
        });
        resolve({ host: this.host, port: this.activePort });
      });
    });
  }

  /**
   * Gracefully shuts down the HTTP server.
   */
  async stop() {
    if (!this.server) {
      return;
    }

    this.lifecycle.transitionTo(LIFECYCLE_STATES.STOPPING, 'Graceful shutdown');
    this.eventBus?.emitEvent(EVENT_TYPES.SERVER_STOPPING, {
      name: this.name,
    });

    await new Promise((resolve, reject) => {
      this.server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });

    this.server = null;
    this.lifecycle.transitionTo(LIFECYCLE_STATES.STOPPED, 'Server closed');
    this.eventBus?.emitEvent(EVENT_TYPES.SERVER_STOPPED, {
      name: this.name,
    });
  }
}
