import { asyncHandler } from '../middleware/errorHandler.js';

export const createAiController = ({ aiService }) => ({
  ask: asyncHandler(async (req, res) => {
    const result = await aiService.ask(req.user, req.body);
    res.status(200).json({ success: true, data: result });
  }),

  reindex: asyncHandler(async (_req, res) => {
    const result = await aiService.indexKnowledgeBase();
    res.status(200).json({ success: true, data: result });
  }),
});
