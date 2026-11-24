import mongoose from 'mongoose';

const endpointSecretSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    endpointId: { type: String, required: true, ref: 'Endpoint', index: true },
    projectId: { type: String, required: true, ref: 'Project', index: true },
    version: { type: Number, required: true, default: 1 },
    secret: { type: String, required: true },
    isPrimary: { type: Boolean, default: true },
    expiresAt: { type: Date, default: null },
    rotatedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

endpointSecretSchema.index({ endpointId: 1, isPrimary: 1 });

export const EndpointSecretModel =
  mongoose.models.EndpointSecret ||
  mongoose.model('EndpointSecret', endpointSecretSchema, 'endpoint_secrets');
