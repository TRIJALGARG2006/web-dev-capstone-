import mongoose from 'mongoose';

const projectSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    slug: { type: String, required: true, trim: true, lowercase: true },
    description: { type: String, default: '', maxlength: 500 },
    environment: {
      type: String,
      enum: ['development', 'staging', 'production'],
      default: 'development',
    },
    ownerId: { type: String, required: true, ref: 'User', index: true },
    memberIds: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false },
);

projectSchema.index({ ownerId: 1, slug: 1 }, { unique: true });

export const ProjectModel =
  mongoose.models.Project || mongoose.model('Project', projectSchema, 'projects');
