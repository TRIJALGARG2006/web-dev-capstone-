import { AuthenticationError, AuthorizationError } from '../core/AppError.js';
import { asyncHandler } from './errorHandler.js';

export const createAuthMiddleware = ({ authService, apiKeyService }) => {
  const requireJwtAuth = asyncHandler(async (req, _res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const { user, claims } = await authService.verifyToken(token);
    req.user = user;
    req.jwtClaims = claims;
    next();
  });

  const requireRoles = (...allowedRoles) => (req, _res, next) => {
    if (!req.user) {
      return next(new AuthenticationError('Authentication required'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AuthorizationError(
          `Role "${req.user.role}" is not permitted for this action`,
        ),
      );
    }
    return next();
  };

  const requireApiKeyAuth = asyncHandler(async (req, _res, next) => {
    const rawKey =
      req.headers['x-api-key'] ||
      (req.headers.authorization?.startsWith('ApiKey ')
        ? req.headers.authorization.slice(7).trim()
        : '');
    const { apiKey, project } = await apiKeyService.authenticateRawKey(rawKey);
    req.apiKey = apiKey;
    req.project = project;
    next();
  });

  return { requireJwtAuth, requireRoles, requireApiKeyAuth };
};
