import mongoose from 'mongoose';

const eventSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    type: { type: String, required: true, trim: true, index: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    idempotencyKey: { type: String, default: null },
    source: { type: String, default: 'api' },
    createdByApiKeyId: { type: String, default: null },
    ingestedAt: { type: Date, default: () => new Date(), index: true },
  },
  { timestamps: true, versionKey: false },
);

eventSchema.index(
  { projectId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);

export const EventModel =
  mongoose.models.Event || mongoose.model('Event', eventSchema, 'events');
