import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { BaseService } from '../core/BaseService.js';
import {
  AuthenticationError,
  ConflictError,
  NotFoundError,
} from '../core/AppError.js';
import { createPrefixedId } from '../utils/ids.js';

const BCRYPT_ROUNDS = 10;

const sanitizeUser = (user) => {
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
};

/**
 * Handles user registration, bcrypt authentication, JWT issuance/verification,
 * and secure logout token revocation.
 */
export class AuthService extends BaseService {
  constructor({ store, auditService, logger, eventBus, config }) {
    super({ name: 'AuthService', logger, eventBus, config });
    this.store = store;
    this.auditService = auditService;
  }

  async register({ name, email, password, role = 'developer' }, ipAddress = null) {
    return this.execute('register', async () => {
      const normalizedEmail = email.toLowerCase().trim();
      const existing = await this.store.findOne('users', {
        email: normalizedEmail,
      });
      if (existing) {
        throw new ConflictError('An account with this email already exists');
      }

      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
      const user = await this.store.create('users', {
        id: createPrefixedId('usr'),
        name: name.trim(),
        email: normalizedEmail,
        passwordHash,
        role,
        isActive: true,
        lastLoginAt: new Date().toISOString(),
      });

      await this.auditService?.record({
        actorId: user.id,
        action: 'auth.registered',
        resourceType: 'User',
        resourceId: user.id,
        ipAddress,
        metadata: { email: user.email, role: user.role },
      });

      const token = this.#signJwt(user);
      return { user: sanitizeUser(user), token };
    });
  }

  async login({ email, password }, ipAddress = null) {
    return this.execute('login', async () => {
      const normalizedEmail = email.toLowerCase().trim();
      const user = await this.store.findOne('users', {
        email: normalizedEmail,
      });
      if (!user || !user.isActive) {
        throw new AuthenticationError('Invalid email or password');
      }

      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) {
        throw new AuthenticationError('Invalid email or password');
      }

      const updated = await this.store.updateById('users', user.id, {
        lastLoginAt: new Date().toISOString(),
      });

      await this.auditService?.record({
        actorId: user.id,
        action: 'auth.logged_in',
        resourceType: 'User',
        resourceId: user.id,
        ipAddress,
      });

      const token = this.#signJwt(updated || user);
      return { user: sanitizeUser(updated || user), token };
    });
  }

  async verifyToken(rawToken) {
    if (!rawToken) {
      throw new AuthenticationError('Missing Bearer token');
    }

    let decoded;
    try {
      decoded = jwt.verify(rawToken, this.config.security.jwtSecret);
    } catch {
      throw new AuthenticationError('Invalid or expired JWT token');
    }

    if (decoded.jti) {
      const revoked = await this.store.findOne('revokedTokens', {
        jti: decoded.jti,
      });
      if (revoked) {
        throw new AuthenticationError('Token has been revoked via logout');
      }
    }

    const user = await this.store.findById('users', decoded.sub);
    if (!user || !user.isActive) {
      throw new AuthenticationError('Account is inactive or no longer exists');
    }

    return { user: sanitizeUser(user), claims: decoded };
  }

  async logout(claims, ipAddress = null) {
    return this.execute('logout', async () => {
      if (claims?.jti) {
        const expMs = claims.exp ? claims.exp * 1000 : Date.now() + 86400000;
        await this.store.create('revokedTokens', {
          id: createPrefixedId('rev'),
          jti: claims.jti,
          userId: claims.sub,
          expiresAt: new Date(expMs).toISOString(),
        });
      }

      await this.auditService?.record({
        actorId: claims?.sub || 'unknown',
        action: 'auth.logged_out',
        resourceType: 'User',
        resourceId: claims?.sub || null,
        ipAddress,
      });

      return { loggedOut: true };
    });
  }

  async getProfile(userId) {
    const user = await this.store.findById('users', userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    return sanitizeUser(user);
  }

  async updateProfile(userId, { name }) {
    const updated = await this.store.updateById('users', userId, {
      ...(name ? { name: name.trim() } : {}),
    });
    if (!updated) {
      throw new NotFoundError('User not found');
    }
    return sanitizeUser(updated);
  }

  #signJwt(user) {
    return jwt.sign(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        jti: crypto.randomUUID(),
      },
      this.config.security.jwtSecret,
      { expiresIn: this.config.security.jwtExpiresIn || '1d' },
    );
  }
}
