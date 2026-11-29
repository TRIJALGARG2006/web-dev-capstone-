import { asyncHandler } from '../middleware/errorHandler.js';

export const createDlqController = ({ deadLetterService }) => ({
  getDeadLetter: asyncHandler(async (req, res) => {
    const item = await deadLetterService.getDeadLetter(req.user, req.params.dlqId);
    res.status(200).json({ success: true, data: { deadLetter: item } });
  }),

  replayDeadLetter: asyncHandler(async (req, res) => {
    const result = await deadLetterService.replayDeadLetter(
      req.user,
      req.params.dlqId,
    );
    res.status(202).json({ success: true, data: result });
  }),

  bulkReplay: asyncHandler(async (req, res) => {
    const result = await deadLetterService.bulkReplay(
      req.user,
      req.params.projectId,
      req.body || {},
    );
    res.status(202).json({ success: true, data: result });
  }),

  discardDeadLetter: asyncHandler(async (req, res) => {
    const deadLetter = await deadLetterService.discardDeadLetter(
      req.user,
      req.params.dlqId,
    );
    res.status(200).json({ success: true, data: { deadLetter } });
  }),
});
