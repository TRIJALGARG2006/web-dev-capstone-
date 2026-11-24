import mongoose from 'mongoose';

const deliveryAttemptSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    deliveryId: { type: String, required: true, ref: 'Delivery', index: true },
    eventId: { type: String, required: true, ref: 'Event', index: true },
    endpointId: { type: String, required: true, ref: 'Endpoint', index: true },
    attemptNumber: { type: Number, required: true },
    requestUrl: { type: String, required: true },
    requestHeaders: { type: mongoose.Schema.Types.Mixed, default: {} },
    responseStatus: { type: Number, default: null },
    responseBodySnippet: { type: String, default: '' },
    latencyMs: { type: Number, required: true },
    success: { type: Boolean, required: true, index: true },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    retryAfterSeconds: { type: Number, default: null },
    attemptedAt: { type: Date, default: () => new Date(), index: true },
  },
  { timestamps: true, versionKey: false },
);

export const DeliveryAttemptModel =
  mongoose.models.DeliveryAttempt ||
  mongoose.model('DeliveryAttempt', deliveryAttemptSchema, 'delivery_attempts');
