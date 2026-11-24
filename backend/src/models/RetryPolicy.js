import mongoose from 'mongoose';

const retryPolicySchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    isDefault: { type: Boolean, default: false },
    maxAttempts: { type: Number, default: 8, min: 1, max: 12 },
    backoffSeconds: {
      type: [Number],
      default: [0, 5, 15, 45, 120, 300, 900, 1800],
    },
    jitterRatio: { type: Number, default: 0.15, min: 0, max: 0.5 },
    retryableStatusCodes: {
      type: [Number],
      default: [408, 429, 500, 502, 503, 504],
    },
    respectRetryAfter: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);

export const RetryPolicyModel =
  mongoose.models.RetryPolicy ||
  mongoose.model('RetryPolicy', retryPolicySchema, 'retry_policies');
