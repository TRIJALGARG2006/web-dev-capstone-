import { asyncHandler } from '../middleware/errorHandler.js';

export const createProjectController = ({
  projectService,
  apiKeyService,
  endpointService,
  retryScheduler,
  eventService,
  deliveryService,
  deadLetterService,
  auditService,
}) => ({
  createProject: asyncHandler(async (req, res) => {
    const project = await projectService.createProject(req.user, req.body);
    res.status(201).json({ success: true, data: { project } });
  }),

  listProjects: asyncHandler(async (req, res) => {
    const result = await projectService.listProjects(req.user, req.query);
    res.status(200).json({ success: true, data: result });
  }),

  getProject: asyncHandler(async (req, res) => {
    const project = await projectService.getProject(req.user, req.params.projectId);
    res.status(200).json({ success: true, data: { project } });
  }),

  updateProject: asyncHandler(async (req, res) => {
    const project = await projectService.updateProject(
      req.user,
      req.params.projectId,
      req.body,
    );
    res.status(200).json({ success: true, data: { project } });
  }),

  deleteProject: asyncHandler(async (req, res) => {
    const result = await projectService.deleteProject(req.user, req.params.projectId);
    res.status(200).json({ success: true, data: result });
  }),

  createApiKey: asyncHandler(async (req, res) => {
    const result = await apiKeyService.createApiKey(
      req.user,
      req.params.projectId,
      req.body,
    );
    res.status(201).json({ success: true, data: result });
  }),

  listApiKeys: asyncHandler(async (req, res) => {
    const result = await apiKeyService.listApiKeys(
      req.user,
      req.params.projectId,
      req.query,
    );
    res.status(200).json({ success: true, data: result });
  }),

  revokeApiKey: asyncHandler(async (req, res) => {
    const apiKey = await apiKeyService.revokeApiKey(req.user, req.params.keyId);
    res.status(200).json({ success: true, data: { apiKey } });
  }),

  createEndpoint: asyncHandler(async (req, res) => {
    const result = await endpointService.createEndpoint(
      req.user,
      req.params.projectId,
      req.body,
    );
    res.status(201).json({ success: true, data: result });
  }),

  listEndpoints: asyncHandler(async (req, res) => {
    const result = await endpointService.listEndpoints(
      req.user,
      req.params.projectId,
      req.query,
    );
    res.status(200).json({ success: true, data: result });
  }),

  createRetryPolicy: asyncHandler(async (req, res) => {
    const policy = await retryScheduler.createPolicy(
      req.user,
      req.params.projectId,
      req.body,
    );
    res.status(201).json({ success: true, data: { policy } });
  }),

  listRetryPolicies: asyncHandler(async (req, res) => {
    const result = await retryScheduler.listPolicies(
      req.user,
      req.params.projectId,
      req.query,
    );
    res.status(200).json({ success: true, data: result });
  }),

  updateRetryPolicy: asyncHandler(async (req, res) => {
    const policy = await retryScheduler.updatePolicy(
      req.user,
      req.params.policyId,
      req.body,
    );
    res.status(200).json({ success: true, data: { policy } });
  }),

  listEvents: asyncHandler(async (req, res) => {
    const result = await eventService.listEvents(
      req.user,
      req.params.projectId,
      req.query,
    );
    res.status(200).json({ success: true, data: result });
  }),

  listDeliveries: asyncHandler(async (req, res) => {
    const result = await deliveryService.listDeliveries(
      req.user,
      req.params.projectId,
      req.query,
    );
    res.status(200).json({ success: true, data: result });
  }),

  listDeadLetters: asyncHandler(async (req, res) => {
    const result = await deadLetterService.listDeadLetters(
      req.user,
      req.params.projectId,
      req.query,
    );
    res.status(200).json({ success: true, data: result });
  }),

  getAnalytics: asyncHandler(async (req, res) => {
    const analytics = await deliveryService.getProjectAnalytics(
      req.user,
      req.params.projectId,
    );
    res.status(200).json({ success: true, data: analytics });
  }),

  listAuditLogs: asyncHandler(async (req, res) => {
    await projectService.getProject(req.user, req.params.projectId);
    const result = await auditService.listByProject(
      req.params.projectId,
      req.query,
    );
    res.status(200).json({ success: true, data: result });
  }),
});
