import fs from 'node:fs/promises';
import path from 'node:path';
import { EVENT_TYPES } from './EventBus.js';

const LEVEL_PRIORITY = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
});

/**
 * Asynchronous structured JSON-lines logger built on Node.js fs/promises and path.
 * Uses a serialized promise queue so concurrent log writes never interleave.
 */
export class FileLogger {
  /**
   * @param {object} [options]
   * @param {string} options.logDir
   * @param {string} [options.level='info']
   * @param {string} [options.service='hookforge']
   * @param {boolean} [options.writeToFile=true]
   * @param {boolean} [options.writeToConsole=true]
   * @param {import('./EventBus.js').HookForgeEventBus} [options.eventBus]
   */
  constructor({
    logDir,
    level = 'info',
    service = 'hookforge',
    writeToFile = true,
    writeToConsole = true,
    eventBus = null,
  }) {
    this.logDir = logDir;
    this.level = LEVEL_PRIORITY[level] ? level : 'info';
    this.service = service;
    this.writeToFile = writeToFile;
    this.writeToConsole = writeToConsole;
    this.eventBus = eventBus;
    this.initialized = false;
    this.writeQueue = Promise.resolve();
  }

  /**
   * Ensures the log directory exists before writing log files.
   */
  async init() {
    if (this.writeToFile && !this.initialized) {
      await fs.mkdir(this.logDir, { recursive: true });
      this.initialized = true;
    }
  }

  getLogFilePath(date = new Date()) {
    const day = date.toISOString().slice(0, 10);
    return path.join(this.logDir, `${this.service}-${day}.jsonl`);
  }

  shouldLog(level) {
    return (
      (LEVEL_PRIORITY[level] ?? LEVEL_PRIORITY.info) >=
      (LEVEL_PRIORITY[this.level] ?? LEVEL_PRIORITY.info)
    );
  }

  /**
   * Queues an async log write and returns the serialized promise.
   * @param {'debug' | 'info' | 'warn' | 'error'} level
   * @param {string} message
   * @param {Record<string, unknown>} [meta={}]
   */
  log(level, message, meta = {}) {
    if (!this.shouldLog(level)) {
      return Promise.resolve(null);
    }

    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service: this.service,
      message,
      ...meta,
    };

    if (this.writeToConsole) {
      const consoleLine = `[${entry.timestamp}] ${level.toUpperCase()} (${this.service}): ${message}`;
      if (level === 'error') {
        console.error(consoleLine);
      } else if (level === 'warn') {
        console.warn(consoleLine);
      } else {
        console.log(consoleLine);
      }
    }

    if (this.eventBus) {
      this.eventBus.emitEvent(EVENT_TYPES.LOG_WRITTEN, {
        level,
        message,
        service: this.service,
      });
    }

    if (!this.writeToFile) {
      return Promise.resolve(entry);
    }

    const line = `${JSON.stringify(entry)}\n`;
    const targetFile = this.getLogFilePath();

    this.writeQueue = this.writeQueue.then(async () => {
      await this.init();
      await fs.appendFile(targetFile, line, 'utf8');
      return entry;
    });

    return this.writeQueue;
  }

  debug(message, meta) {
    return this.log('debug', message, meta);
  }

  info(message, meta) {
    return this.log('info', message, meta);
  }

  warn(message, meta) {
    return this.log('warn', message, meta);
  }

  error(message, meta) {
    return this.log('error', message, meta);
  }

  /**
   * Waits for all queued file writes to flush to disk.
   */
  async flush() {
    await this.writeQueue;
  }

  /**
   * Reads the most recent N log records from today's log file asynchronously.
   * @param {number} [limit=20]
   * @returns {Promise<Array<object>>}
   */
  async readRecentLogs(limit = 20) {
    if (!this.writeToFile) {
      return [];
    }

    await this.flush();
    const targetFile = this.getLogFilePath();

    try {
      const content = await fs.readFile(targetFile, 'utf8');
      const lines = content
        .trim()
        .split('\n')
        .filter(Boolean)
        .slice(-limit);
      return lines.map((line) => JSON.parse(line));
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }
}
