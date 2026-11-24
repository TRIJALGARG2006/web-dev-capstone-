import mongoose from 'mongoose';

const deadLetterSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    deliveryId: { type: String, required: true, unique: true, index: true },
    eventId: { type: String, required: true, ref: 'Event', index: true },
    endpointId: { type: String, required: true, ref: 'Endpoint', index: true },
    eventType: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    endpointUrl: { type: String, required: true },
    failureReason: { type: String, required: true },
    lastStatusCode: { type: Number, default: null },
    attemptHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
    status: {
      type: String,
      enum: ['PENDING_REPLAY', 'REPLAYING', 'REPLAYED', 'DISCARDED'],
      default: 'PENDING_REPLAY',
      index: true,
    },
    replayedDeliveryId: { type: String, default: null },
    replayedAt: { type: Date, default: null },
    discardedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

export const DeadLetterModel =
  mongoose.models.DeadLetter ||
  mongoose.model('DeadLetter', deadLetterSchema, 'dead_letters');
