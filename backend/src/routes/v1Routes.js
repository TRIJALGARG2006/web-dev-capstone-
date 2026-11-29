import { Router } from 'express';
import { validate } from '../middleware/validate.js';
import {
  askAiSchema,
  bulkReplaySchema,
  createApiKeySchema,
  createEndpointSchema,
  createProjectSchema,
  createRetryPolicySchema,
  ingestEventSchema,
  loginSchema,
  registerSchema,
  rotateSecretSchema,
  testEndpointSchema,
  updateEndpointSchema,
  updateProfileSchema,
  updateProjectSchema,
  updateRetryPolicySchema,
  verifySignatureSchema,
} from '../utils/validators.js';
import { createAuthController } from '../controllers/authController.js';
import { createProjectController } from '../controllers/projectController.js';
import { createEndpointController } from '../controllers/endpointController.js';
import { createEventController } from '../controllers/eventController.js';
import { createDlqController } from '../controllers/dlqController.js';
import { createAiController } from '../controllers/aiController.js';

export const createV1Router = ({ services, authMiddleware, rateLimiters }) => {
  const router = Router();
  const { requireJwtAuth, requireRoles, requireApiKeyAuth } = authMiddleware;
  const { authLimiter } = rateLimiters;

  const authCtrl = createAuthController(services);
  const projectCtrl = createProjectController(services);
  const endpointCtrl = createEndpointController(services);
  const eventCtrl = createEventController(services);
  const dlqCtrl = createDlqController(services);
  const aiCtrl = createAiController(services);

  // Auth routes
  router.post('/auth/register', authLimiter, validate({ body: registerSchema }), authCtrl.register);
  router.post('/auth/login', authLimiter, validate({ body: loginSchema }), authCtrl.login);
  router.post('/auth/logout', requireJwtAuth, authCtrl.logout);
  router.get('/auth/me', requireJwtAuth, authCtrl.me);
  router.patch('/auth/me', requireJwtAuth, validate({ body: updateProfileSchema }), authCtrl.updateMe);

  // Project CRUD & nested resources
  router.post(
    '/projects',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: createProjectSchema }),
    projectCtrl.createProject,
  );
  router.get('/projects', requireJwtAuth, projectCtrl.listProjects);
  router.get('/projects/:projectId', requireJwtAuth, projectCtrl.getProject);
  router.patch(
    '/projects/:projectId',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: updateProjectSchema }),
    projectCtrl.updateProject,
  );
  router.delete(
    '/projects/:projectId',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    projectCtrl.deleteProject,
  );

  // API Keys
  router.post(
    '/projects/:projectId/api-keys',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: createApiKeySchema }),
    projectCtrl.createApiKey,
  );
  router.get('/projects/:projectId/api-keys', requireJwtAuth, projectCtrl.listApiKeys);
  router.delete(
    '/api-keys/:keyId',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    projectCtrl.revokeApiKey,
  );

  // Endpoints (nested list/create + direct get/update/delete/rotate/test/circuit)
  router.post(
    '/projects/:projectId/endpoints',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: createEndpointSchema }),
    projectCtrl.createEndpoint,
  );
  router.get('/projects/:projectId/endpoints', requireJwtAuth, projectCtrl.listEndpoints);
  router.get('/endpoints/:endpointId', requireJwtAuth, endpointCtrl.getEndpoint);
  router.patch(
    '/endpoints/:endpointId',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: updateEndpointSchema }),
    endpointCtrl.updateEndpoint,
  );
  router.delete(
    '/endpoints/:endpointId',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    endpointCtrl.deleteEndpoint,
  );
  router.post(
    '/endpoints/:endpointId/rotate-secret',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: rotateSecretSchema }),
    endpointCtrl.rotateSecret,
  );
  router.post(
    '/endpoints/:endpointId/test',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: testEndpointSchema }),
    endpointCtrl.sendTestPing,
  );
  router.get('/endpoints/:endpointId/circuit', requireJwtAuth, endpointCtrl.getCircuitState);
  router.post(
    '/endpoints/:endpointId/circuit/reset',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    endpointCtrl.resetCircuit,
  );

  // Retry Policies
  router.post(
    '/projects/:projectId/retry-policies',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: createRetryPolicySchema }),
    projectCtrl.createRetryPolicy,
  );
  router.get('/projects/:projectId/retry-policies', requireJwtAuth, projectCtrl.listRetryPolicies);
  router.patch(
    '/retry-policies/:policyId',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: updateRetryPolicySchema }),
    projectCtrl.updateRetryPolicy,
  );

  // Events & Deliveries
  router.post(
    '/events',
    requireApiKeyAuth,
    validate({ body: ingestEventSchema }),
    eventCtrl.ingestEvent,
  );
  router.get('/projects/:projectId/events', requireJwtAuth, projectCtrl.listEvents);
  router.get('/events/:eventId', requireJwtAuth, eventCtrl.getEvent);
  router.get('/projects/:projectId/deliveries', requireJwtAuth, projectCtrl.listDeliveries);
  router.get('/deliveries/:deliveryId', requireJwtAuth, eventCtrl.getDeliveryDetails);

  // Signature verification helper
  router.post(
    '/signatures/verify',
    validate({ body: verifySignatureSchema }),
    eventCtrl.verifySignature,
  );

  // Dead Letter Queue
  router.get('/projects/:projectId/dlq', requireJwtAuth, projectCtrl.listDeadLetters);
  router.get('/dlq/:dlqId', requireJwtAuth, dlqCtrl.getDeadLetter);
  router.post(
    '/dlq/:dlqId/replay',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    dlqCtrl.replayDeadLetter,
  );
  router.post(
    '/projects/:projectId/dlq/bulk-replay',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    validate({ body: bulkReplaySchema }),
    dlqCtrl.bulkReplay,
  );
  router.delete(
    '/dlq/:dlqId',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    dlqCtrl.discardDeadLetter,
  );

  // Analytics & Audit Logs
  router.get('/projects/:projectId/analytics', requireJwtAuth, projectCtrl.getAnalytics);
  router.get('/projects/:projectId/audit-logs', requireJwtAuth, projectCtrl.listAuditLogs);

  // AI RAG Troubleshooting Assistant
  router.post('/ai/ask', requireJwtAuth, validate({ body: askAiSchema }), aiCtrl.ask);
  router.post(
    '/ai/reindex',
    requireJwtAuth,
    requireRoles('admin', 'developer'),
    aiCtrl.reindex,
  );

  return router;
};
