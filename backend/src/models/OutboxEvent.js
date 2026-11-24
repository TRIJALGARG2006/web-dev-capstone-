import mongoose from 'mongoose';

const outboxEventSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    aggregateType: { type: String, required: true, default: 'Delivery' },
    aggregateId: { type: String, required: true, index: true },
    topic: { type: String, required: true, default: 'webhook.deliver' },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ['PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED'],
      default: 'PENDING',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    lockedAt: { type: Date, default: null },
    publishedAt: { type: Date, default: null },
    lastError: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

outboxEventSchema.index({ status: 1, createdAt: 1 });

export const OutboxEventModel =
  mongoose.models.OutboxEvent ||
  mongoose.model('OutboxEvent', outboxEventSchema, 'outbox_events');
