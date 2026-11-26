import { z } from 'zod';

export const registerSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email(),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'developer', 'viewer']).optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const updateProfileSchema = z.object({
  name: z.string().min(2).max(100),
});

export const createProjectSchema = z.object({
  name: z.string().min(2).max(120),
  description: z.string().max(500).optional(),
  environment: z.enum(['development', 'staging', 'production']).optional(),
  slug: z.string().min(2).max(80).optional(),
});

export const updateProjectSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  description: z.string().max(500).optional(),
  environment: z.enum(['development', 'staging', 'production']).optional(),
});

export const createApiKeySchema = z.object({
  name: z.string().min(2).max(100),
  scopes: z.array(z.string()).optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

export const createEndpointSchema = z.object({
  name: z.string().min(2).max(120),
  url: z.string().url(),
  description: z.string().max(500).optional(),
  eventTypes: z.array(z.string().min(1)).optional(),
  isActive: z.boolean().optional(),
  customHeaders: z.record(z.string()).optional(),
  timeoutMs: z.number().int().min(200).max(60000).optional(),
  retryPolicyId: z.string().nullable().optional(),
  circuitThreshold: z.number().int().min(1).max(100).optional(),
  circuitCooldownMs: z.number().int().min(500).max(600000).optional(),
});

export const updateEndpointSchema = createEndpointSchema.partial();

export const rotateSecretSchema = z.object({
  graceHours: z.number().int().min(0).max(168).optional(),
});

export const testEndpointSchema = z.object({
  eventType: z.string().min(1).max(120).optional(),
  payload: z.record(z.unknown()).optional(),
});

export const createRetryPolicySchema = z.object({
  name: z.string().min(2).max(100),
  isDefault: z.boolean().optional(),
  maxAttempts: z.number().int().min(1).max(12).optional(),
  backoffSeconds: z.array(z.number().int().min(0).max(86400)).min(1).optional(),
  jitterRatio: z.number().min(0).max(0.5).optional(),
  retryableStatusCodes: z.array(z.number().int().min(400).max(599)).optional(),
  respectRetryAfter: z.boolean().optional(),
});

export const updateRetryPolicySchema = createRetryPolicySchema.partial();

export const ingestEventSchema = z.object({
  type: z.string().min(1).max(150),
  payload: z.record(z.unknown()),
  idempotencyKey: z.string().min(1).max(150).optional(),
  source: z.string().max(100).optional(),
});

export const verifySignatureSchema = z.object({
  signatureHeader: z.string().min(1),
  rawPayload: z.string(),
  secret: z.string().min(1),
  toleranceSeconds: z.number().int().min(1).max(86400).optional(),
});

export const bulkReplaySchema = z.object({
  ids: z.array(z.string()).optional(),
  endpointId: z.string().optional(),
});

export const askAiSchema = z.object({
  question: z.string().min(3).max(2000),
  projectId: z.string().nullable().optional(),
  deliveryId: z.string().nullable().optional(),
  endpointId: z.string().nullable().optional(),
});
