import mongoose from 'mongoose';

const endpointSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    url: { type: String, required: true, trim: true },
    description: { type: String, default: '', maxlength: 500 },
    eventTypes: { type: [String], default: ['*'] },
    isActive: { type: Boolean, default: true, index: true },
    customHeaders: { type: mongoose.Schema.Types.Mixed, default: {} },
    timeoutMs: { type: Number, default: 5000, min: 200, max: 60000 },
    retryPolicyId: { type: String, ref: 'RetryPolicy', default: null },
    circuitThreshold: { type: Number, default: 3, min: 1, max: 100 },
    circuitCooldownMs: { type: Number, default: 15000, min: 500, max: 600000 },
  },
  { timestamps: true, versionKey: false },
);

endpointSchema.index({ projectId: 1, isActive: 1 });

export const EndpointModel =
  mongoose.models.Endpoint ||
  mongoose.model('Endpoint', endpointSchema, 'endpoints');
