import mongoose from 'mongoose';

const auditLogSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    projectId: { type: String, ref: 'Project', default: null, index: true },
    actorId: { type: String, required: true },
    actorType: {
      type: String,
      enum: ['user', 'api_key', 'system'],
      default: 'user',
    },
    action: { type: String, required: true, index: true },
    resourceType: { type: String, required: true },
    resourceId: { type: String, default: null },
    ipAddress: { type: String, default: null },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, versionKey: false },
);

auditLogSchema.index({ projectId: 1, createdAt: -1 });

export const AuditLogModel =
  mongoose.models.AuditLog ||
  mongoose.model('AuditLog', auditLogSchema, 'audit_logs');
