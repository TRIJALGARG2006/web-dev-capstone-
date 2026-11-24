import mongoose from 'mongoose';

const apiKeySchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    keyPrefix: { type: String, required: true },
    keyHash: { type: String, required: true, unique: true, index: true },
    scopes: {
      type: [String],
      default: ['events:write', 'events:read', 'deliveries:read'],
    },
    createdBy: { type: String, required: true, ref: 'User' },
    lastUsedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

export const ApiKeyModel =
  mongoose.models.ApiKey || mongoose.model('ApiKey', apiKeySchema, 'api_keys');
