import mongoose from 'mongoose';

const deliverySchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    eventId: { type: String, required: true, ref: 'Event', index: true },
    endpointId: { type: String, required: true, ref: 'Endpoint', index: true },
    eventType: { type: String, required: true },
    status: {
      type: String,
      enum: [
        'PENDING',
        'PROCESSING',
        'SUCCEEDED',
        'RETRYING',
        'FAILED',
        'DEAD_LETTERED',
        'CIRCUIT_SKIPPED',
      ],
      default: 'PENDING',
      index: true,
    },
    attemptCount: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 8 },
    nextRetryAt: { type: Date, default: null },
    lastStatusCode: { type: Number, default: null },
    lastError: { type: String, default: null },
    lastLatencyMs: { type: Number, default: null },
    replayedFromDeliveryId: { type: String, default: null },
    deliveredAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

deliverySchema.index({ projectId: 1, status: 1, createdAt: -1 });
deliverySchema.index({ eventId: 1, endpointId: 1 });

export const DeliveryModel =
  mongoose.models.Delivery ||
  mongoose.model('Delivery', deliverySchema, 'deliveries');
