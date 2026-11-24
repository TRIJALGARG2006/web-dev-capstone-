import mongoose from 'mongoose';
import { MODELS } from '../models/index.js';
import { createPrefixedId } from '../utils/ids.js';

const toPlain = (doc) => {
  if (!doc) return null;
  if (typeof doc.toObject === 'function') {
    const obj = doc.toObject({ virtuals: false });
    delete obj._id;
    return obj;
  }
  const copy = { ...doc };
  delete copy._id;
  return copy;
};

/**
 * Mongoose-backed MongoDB repository supporting ACID replica-set transactions,
 * atomic findOneAndUpdate, pagination, and aggregation pipelines.
 */
export class MongoStore {
  constructor({ uri, logger = null } = {}) {
    this.driver = 'mongo';
    this.uri = uri;
    this.logger = logger;
    this.connected = false;
  }

  async init() {
    if (this.connected) return;
    await mongoose.connect(this.uri, {
      serverSelectionTimeoutMS: 3000,
    });
    this.connected = true;
  }

  async close() {
    if (this.connected) {
      await mongoose.disconnect();
      this.connected = false;
    }
  }

  async ping() {
    await mongoose.connection.db.admin().ping();
    return { ok: true, driver: 'mongo' };
  }

  #model(collection) {
    const model = MODELS[collection];
    if (!model) {
      throw new Error(`Unknown collection "${collection}"`);
    }
    return model;
  }

  async create(collection, doc, session = null) {
    const Model = this.#model(collection);
    const payload = {
      id: doc.id || createPrefixedId(collection.slice(0, 3)),
      ...doc,
    };
    const [created] = await Model.create([payload], session ? { session } : {});
    return toPlain(created);
  }

  async insertMany(collection, docs, session = null) {
    const Model = this.#model(collection);
    const prepared = docs.map((d) => ({
      id: d.id || createPrefixedId(collection.slice(0, 3)),
      ...d,
    }));
    const created = await Model.insertMany(prepared, session ? { session } : {});
    return created.map(toPlain);
  }

  async findById(collection, id) {
    const Model = this.#model(collection);
    const doc = await Model.findOne({ id }).lean();
    return toPlain(doc);
  }

  async findOne(collection, filter = {}) {
    const Model = this.#model(collection);
    const doc = await Model.findOne(filter).lean();
    return toPlain(doc);
  }

  async findMany(
    collection,
    filter = {},
    { sort = { createdAt: -1 }, page = 1, limit = 50 } = {},
  ) {
    const Model = this.#model(collection);
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    const safePage = Math.max(1, Number(page) || 1);
    const skip = (safePage - 1) * safeLimit;

    const [items, total] = await Promise.all([
      Model.find(filter).sort(sort).skip(skip).limit(safeLimit).lean(),
      Model.countDocuments(filter),
    ]);

    return {
      items: items.map(toPlain),
      pagination: {
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      },
    };
  }

  async count(collection, filter = {}) {
    return this.#model(collection).countDocuments(filter);
  }

  async updateById(collection, id, patch, session = null) {
    return this.findOneAndUpdate(collection, { id }, patch, session);
  }

  async findOneAndUpdate(collection, filter, patch, session = null) {
    const Model = this.#model(collection);
    const hasOperator = Object.keys(patch).some((k) => k.startsWith('$'));
    const updateDoc = hasOperator ? patch : { $set: patch };
    const doc = await Model.findOneAndUpdate(filter, updateDoc, {
      new: true,
      ...(session ? { session } : {}),
    }).lean();
    return toPlain(doc);
  }

  async updateMany(collection, filter, patch) {
    const Model = this.#model(collection);
    const hasOperator = Object.keys(patch).some((k) => k.startsWith('$'));
    const result = await Model.updateMany(filter, hasOperator ? patch : { $set: patch });
    return { modifiedCount: result.modifiedCount || 0 };
  }

  async deleteById(collection, id) {
    const result = await this.#model(collection).deleteOne({ id });
    return (result.deletedCount || 0) > 0;
  }

  async deleteMany(collection, filter = {}) {
    const result = await this.#model(collection).deleteMany(filter);
    return { deletedCount: result.deletedCount || 0 };
  }

  async aggregate(collection, pipeline) {
    return this.#model(collection).aggregate(pipeline);
  }

  async withTransaction(fn) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await fn(session);
      });
      return result;
    } catch (err) {
      // Fallback for standalone MongoDB instances without replica set enabled
      if (
        err?.message?.includes('Transaction numbers are only allowed on a replica set')
      ) {
        return fn(null);
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }
}
