import mongoose from 'mongoose';

const revokedTokenSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    jti: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true, versionKey: false },
);

export const RevokedTokenModel =
  mongoose.models.RevokedToken ||
  mongoose.model('RevokedToken', revokedTokenSchema, 'revoked_tokens');
