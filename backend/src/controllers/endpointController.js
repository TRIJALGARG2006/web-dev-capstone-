import { asyncHandler } from '../middleware/errorHandler.js';

export const createEndpointController = ({
  endpointService,
  circuitBreaker,
  eventService,
  projectService,
  auditService,
}) => ({
  getEndpoint: asyncHandler(async (req, res) => {
    const endpoint = await endpointService.getEndpoint(
      req.user,
      req.params.endpointId,
    );
    const circuit = await circuitBreaker.getState(endpoint.id);
    res.status(200).json({ success: true, data: { endpoint, circuit } });
  }),

  updateEndpoint: asyncHandler(async (req, res) => {
    const endpoint = await endpointService.updateEndpoint(
      req.user,
      req.params.endpointId,
      req.body,
    );
    res.status(200).json({ success: true, data: { endpoint } });
  }),

  deleteEndpoint: asyncHandler(async (req, res) => {
    const result = await endpointService.deleteEndpoint(
      req.user,
      req.params.endpointId,
    );
    res.status(200).json({ success: true, data: result });
  }),

  rotateSecret: asyncHandler(async (req, res) => {
    const result = await endpointService.rotateSecret(
      req.user,
      req.params.endpointId,
      req.body?.graceHours ?? 24,
    );
    res.status(200).json({ success: true, data: result });
  }),

  sendTestPing: asyncHandler(async (req, res) => {
    const endpoint = await endpointService.getEndpoint(
      req.user,
      req.params.endpointId,
    );
    const project = await projectService.getProject(req.user, endpoint.projectId);
    const result = await eventService.ingestEvent({
      project,
      type: req.body?.eventType || 'hookforge.ping',
      payload: req.body?.payload || {
        message: 'HookForge synthetic endpoint verification ping',
        triggeredBy: req.user.email,
        timestamp: new Date().toISOString(),
      },
      source: 'test_ping',
    });
    res.status(202).json({ success: true, data: result });
  }),

  getCircuitState: asyncHandler(async (req, res) => {
    const endpoint = await endpointService.getEndpoint(
      req.user,
      req.params.endpointId,
    );
    const circuit = await circuitBreaker.getState(endpoint.id);
    res.status(200).json({ success: true, data: { circuit } });
  }),

  resetCircuit: asyncHandler(async (req, res) => {
    const endpoint = await endpointService.getEndpoint(
      req.user,
      req.params.endpointId,
    );
    const circuit = await circuitBreaker.reset(endpoint.id);
    await auditService?.record({
      projectId: endpoint.projectId,
      actorId: req.user.id,
      action: 'circuit_breaker.reset',
      resourceType: 'Endpoint',
      resourceId: endpoint.id,
    });
    res.status(200).json({ success: true, data: { circuit } });
  }),
});
