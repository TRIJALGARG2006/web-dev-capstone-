import { asyncHandler } from '../middleware/errorHandler.js';

export const createAuthController = ({ authService }) => ({
  register: asyncHandler(async (req, res) => {
    const result = await authService.register(req.body, req.ip);
    res.status(201).json({ success: true, data: result });
  }),

  login: asyncHandler(async (req, res) => {
    const result = await authService.login(req.body, req.ip);
    res.status(200).json({ success: true, data: result });
  }),

  logout: asyncHandler(async (req, res) => {
    const result = await authService.logout(req.jwtClaims, req.ip);
    res.status(200).json({ success: true, data: result });
  }),

  me: asyncHandler(async (req, res) => {
    const user = await authService.getProfile(req.user.id);
    res.status(200).json({ success: true, data: { user } });
  }),

  updateMe: asyncHandler(async (req, res) => {
    const user = await authService.updateProfile(req.user.id, req.body);
    res.status(200).json({ success: true, data: { user } });
  }),
});
