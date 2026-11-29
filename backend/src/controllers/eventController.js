import { asyncHandler } from '../middleware/errorHandler.js';

export const createEventController = ({
  eventService,
  deliveryService,
  signatureService,
}) => ({
  ingestEvent: asyncHandler(async (req, res) => {
    const idempotencyKey =
      req.headers['idempotency-key'] || req.body.idempotencyKey || null;

    const result = await eventService.ingestEvent({
      project: req.project,
      apiKey: req.apiKey,
      type: req.body.type,
      payload: req.body.payload,
      idempotencyKey,
      source: req.body.source || 'api',
    });

    res.status(result.deduplicated ? 200 : 202).json({
      success: true,
      data: result,
    });
  }),

  getEvent: asyncHandler(async (req, res) => {
    const result = await eventService.getEvent(req.user, req.params.eventId);
    res.status(200).json({ success: true, data: result });
  }),

  getDeliveryDetails: asyncHandler(async (req, res) => {
    const result = await deliveryService.getDeliveryDetails(
      req.user,
      req.params.deliveryId,
    );
    res.status(200).json({ success: true, data: result });
  }),

  verifySignature: asyncHandler(async (req, res) => {
    const result = signatureService.verifySignature({
      signatureHeader: req.body.signatureHeader,
      rawPayload: req.body.rawPayload,
      secrets: [req.body.secret],
      toleranceSeconds: req.body.toleranceSeconds,
    });
    res.status(result.valid ? 200 : 400).json({
      success: result.valid,
      data: result,
    });
  }),
});
