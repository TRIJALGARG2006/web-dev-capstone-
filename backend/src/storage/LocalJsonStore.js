import fs from 'node:fs/promises';
import path from 'node:path';
import { createPrefixedId } from '../utils/ids.js';

const ALL_COLLECTIONS = [
  'users',
  'projects',
  'apiKeys',
  'endpoints',
  'endpointSecrets',
  'events',
  'deliveries',
  'deliveryAttempts',
  'retryPolicies',
  'deadLetters',
  'outboxEvents',
  'auditLogs',
  'revokedTokens',
];

const clone = (val) => (val === undefined ? undefined : structuredClone(val));

const getByPath = (obj, fieldPath) =>
  fieldPath.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);

const matchesFilter = (doc, filter = {}) => {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === '$or' && Array.isArray(condition)) {
      if (!condition.some((sub) => matchesFilter(doc, sub))) {
        return false;
      }
      continue;
    }

    const value = getByPath(doc, key);
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !Array.isArray(condition) &&
      !(condition instanceof Date) &&
      !(condition instanceof RegExp)
    ) {
      if ('$in' in condition && !condition.$in.includes(value)) return false;
      if ('$ne' in condition && value === condition.$ne) return false;
      if ('$gte' in condition && !(value >= condition.$gte)) return false;
      if ('$lte' in condition && !(value <= condition.$lte)) return false;
      if ('$gt' in condition && !(value > condition.$gt)) return false;
      if ('$lt' in condition && !(value < condition.$lt)) return false;
      if ('$regex' in condition) {
        const re =
          condition.$regex instanceof RegExp
            ? condition.$regex
            : new RegExp(condition.$regex, condition.$options || 'i');
        if (!re.test(String(value || ''))) return false;
      }
      if ('$exists' in condition) {
        const exists = value !== undefined && value !== null;
        if (Boolean(condition.$exists) !== exists) return false;
      }
      continue;
    }

    if (Array.isArray(value) && !Array.isArray(condition)) {
      if (!value.includes(condition)) return false;
      continue;
    }

    if (value !== condition) {
      return false;
    }
  }
  return true;
};

const applySort = (items, sort = {}) => {
  const entries = Object.entries(sort);
  if (entries.length === 0) return items;

  return [...items].sort((a, b) => {
    for (const [field, dir] of entries) {
      const av = getByPath(a, field);
      const bv = getByPath(b, field);
      if (av === bv) continue;
      if (av === undefined || av === null) return dir >= 0 ? -1 : 1;
      if (bv === undefined || bv === null) return dir >= 0 ? 1 : -1;
      return av < bv ? (dir >= 0 ? -1 : 1) : dir >= 0 ? 1 : -1;
    }
    return 0;
  });
};

/**
 * Atomic file-backed persistent repository implementing the full HookForge
 * storage contract (transactions, atomic claim, filtering, sorting, pagination).
 * Enables zero-dependency local Postman demos without external MongoDB.
 */
export class LocalJsonStore {
  constructor({ dataFile, logger = null } = {}) {
    this.driver = 'local';
    this.dataFile = dataFile;
    this.logger = logger;
    this.collections = Object.fromEntries(ALL_COLLECTIONS.map((c) => [c, []]));
    this.writeLock = Promise.resolve();
    this.initialized = false;
  }

  async init() {
    if (this.initialized) return;
    if (this.dataFile) {
      await fs.mkdir(path.dirname(this.dataFile), { recursive: true });
      try {
        const raw = await fs.readFile(this.dataFile, 'utf8');
        const parsed = JSON.parse(raw);
        for (const name of ALL_COLLECTIONS) {
          this.collections[name] = Array.isArray(parsed[name]) ? parsed[name] : [];
        }
      } catch (err) {
        if (err && err.code !== 'ENOENT') {
          throw err;
        }
        await this.#persist();
      }
    }
    this.initialized = true;
  }

  async close() {
    await this.writeLock;
  }

  async ping() {
    await this.init();
    return { ok: true, driver: 'local', dataFile: this.dataFile };
  }

  async #persist() {
    if (!this.dataFile) return;
    const payload = JSON.stringify(this.collections, null, 2);
    const tmpFile = `${this.dataFile}.tmp`;
    await fs.writeFile(tmpFile, payload, 'utf8');
    await fs.rename(tmpFile, this.dataFile);
  }

  async #withWriteLock(fn) {
    const run = this.writeLock.then(async () => {
      await this.init();
      return fn();
    });
    this.writeLock = run.catch(() => {});
    return run;
  }

  async create(collection, doc) {
    return this.#withWriteLock(async () => {
      const now = new Date().toISOString();
      const record = {
        id: doc.id || createPrefixedId(collection.slice(0, 3)),
        ...clone(doc),
        createdAt: doc.createdAt || now,
        updatedAt: now,
      };
      this.collections[collection].push(record);
      await this.#persist();
      return clone(record);
    });
  }

  async insertMany(collection, docs) {
    return this.#withWriteLock(async () => {
      const now = new Date().toISOString();
      const inserted = docs.map((doc) => ({
        id: doc.id || createPrefixedId(collection.slice(0, 3)),
        ...clone(doc),
        createdAt: doc.createdAt || now,
        updatedAt: now,
      }));
      this.collections[collection].push(...inserted);
      await this.#persist();
      return clone(inserted);
    });
  }

  async findById(collection, id) {
    await this.init();
    const found = this.collections[collection].find((item) => item.id === id);
    return found ? clone(found) : null;
  }

  async findOne(collection, filter = {}) {
    await this.init();
    const found = this.collections[collection].find((item) =>
      matchesFilter(item, filter),
    );
    return found ? clone(found) : null;
  }

  async findMany(
    collection,
    filter = {},
    { sort = { createdAt: -1 }, page = 1, limit = 50 } = {},
  ) {
    await this.init();
    const filtered = this.collections[collection].filter((item) =>
      matchesFilter(item, filter),
    );
    const sorted = applySort(filtered, sort);
    const total = sorted.length;
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    const safePage = Math.max(1, Number(page) || 1);
    const start = (safePage - 1) * safeLimit;
    const items = sorted.slice(start, start + safeLimit);
    return {
      items: clone(items),
      pagination: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      },
    };
  }

  async count(collection, filter = {}) {
    await this.init();
    return this.collections[collection].filter((item) =>
      matchesFilter(item, filter),
    ).length;
  }

  async updateById(collection, id, patch) {
    return this.findOneAndUpdate(collection, { id }, patch);
  }

  async findOneAndUpdate(collection, filter, patch) {
    return this.#withWriteLock(async () => {
      const list = this.collections[collection];
      const idx = list.findIndex((item) => matchesFilter(item, filter));
      if (idx === -1) return null;

      const current = list[idx];
      const next = { ...clone(current) };

      if (patch.$set) {
        Object.assign(next, clone(patch.$set));
      }
      if (patch.$inc) {
        for (const [k, delta] of Object.entries(patch.$inc)) {
          next[k] = (Number(next[k]) || 0) + delta;
        }
      }
      const directKeys = Object.keys(patch).filter((k) => !k.startsWith('$'));
      for (const k of directKeys) {
        next[k] = clone(patch[k]);
      }

      next.updatedAt = new Date().toISOString();
      list[idx] = next;
      await this.#persist();
      return clone(next);
    });
  }

  async updateMany(collection, filter, patch) {
    return this.#withWriteLock(async () => {
      let modifiedCount = 0;
      const now = new Date().toISOString();
      this.collections[collection] = this.collections[collection].map((item) => {
        if (!matchesFilter(item, filter)) return item;
        modifiedCount += 1;
        const next = { ...clone(item), ...(patch.$set ? clone(patch.$set) : clone(patch)), updatedAt: now };
        return next;
      });
      if (modifiedCount > 0) {
        await this.#persist();
      }
      return { modifiedCount };
    });
  }

  async deleteById(collection, id) {
    return this.#withWriteLock(async () => {
      const list = this.collections[collection];
      const idx = list.findIndex((item) => item.id === id);
      if (idx === -1) return false;
      list.splice(idx, 1);
      await this.#persist();
      return true;
    });
  }

  async deleteMany(collection, filter = {}) {
    return this.#withWriteLock(async () => {
      const before = this.collections[collection].length;
      this.collections[collection] = this.collections[collection].filter(
        (item) => !matchesFilter(item, filter),
      );
      const deletedCount = before - this.collections[collection].length;
      if (deletedCount > 0) {
        await this.#persist();
      }
      return { deletedCount };
    });
  }

  /**
   * Executes a callback with snapshot-based rollback on failure, mirroring
   * MongoDB's session.withTransaction semantics for atomic multi-collection writes.
   */
  async withTransaction(fn) {
    await this.init();
    const snapshot = clone(this.collections);
    try {
      return await fn(null);
    } catch (err) {
      this.collections = snapshot;
      await this.#persist();
      throw err;
    }
  }
}
