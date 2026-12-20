// @ts-nocheck -- JWT request augmentation is narrowed by Auth route contracts.
import jwt from 'jsonwebtoken';

import { IS_PLATFORM } from '@/shared/utils.js';

import { userDb, appConfigDb } from '../database/index.js';

import { SHARED_CSRF_HEADER, SHARED_SESSION_COOKIE, constantTimeEquals, parseCookies } from './shared-instance/sessions.js';

// Use env var if set, otherwise auto-generate a unique secret per installation
const JWT_SECRET = process.env.JWT_SECRET || appConfigDb.getOrCreateJwtSecret();

// Optional API key middleware
const validateApiKey = (req, res, next) => {
  // Skip API key validation if not configured
  if (!process.env.API_KEY) {
    return next();
  }
  
  const apiKey = req.headers['x-api-key'];
  if (apiKey !== process.env.API_KEY) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
};

// JWT authentication middleware
const authenticateToken = async (req, res, next) => {
  // Shared-instance requests were resolved and authorized by the REST gate (MU-04);
  // a cookie/token Principal is not a JWT, so the legacy proof must not run again.
  if (req.sharedInstancePrincipal !== undefined) {
    const userId = Number(req.sharedInstancePrincipal.userId);
    req.user = userDb.getUserById(userId) ?? { id: userId, username: String(req.sharedInstancePrincipal.userId) };
    return next();
  }
  // Platform mode:  use single database user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (!user) {
        return res.status(500).json({ error: 'Platform mode: No user found in database' });
      }
      req.user = user;
      return next();
    } catch (error) {
      console.error('Platform mode error:', error);
      return res.status(500).json({ error: 'Platform mode: Failed to fetch user' });
    }
  }

  // Normal OSS JWT validation
  const authHeader = req.headers['authorization'];
  let token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  // Also check query param for SSE endpoints (EventSource can't set headers)
  if (!token && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Access denied. No token provided.',
      code: 'AUTH_TOKEN_INVALID',
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);

    // Verify user still exists and is active
    const user = userDb.getUserById(decoded.userId);
    if (!user) {
      // The one rejection that used to leave no server-side trace at all: record
      // reason + path + ip + ua (never the token) so a refusal can be told apart
      // after the fact from a request that never arrived.
      const ip = req.headers['cf-connecting-ip'] ?? req.socket?.remoteAddress ?? req.ip ?? '-';
      const userAgent = req.headers['user-agent'] ?? '-';
      console.warn(
        `Auth rejected: reason=user-not-found path=${req.originalUrl.split('?')[0]} ip=${String(ip)} ua="${String(userAgent)}"`,
      );
      res.setHeader('X-Auth-Error', 'invalid-token');
      return res.status(401).json({
        error: 'Invalid token. User not found.',
        code: 'AUTH_TOKEN_INVALID',
      });
    }

    // Auto-refresh: if token is past halfway through its lifetime, issue a new one
    if (decoded.exp && decoded.iat) {
      const now = Math.floor(Date.now() / 1000);
      const halfLife = (decoded.exp - decoded.iat) / 2;
      if (now > decoded.iat + halfLife) {
        const newToken = generateToken(user);
        res.setHeader('X-Refreshed-Token', newToken);
      }
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      res.setHeader('X-Auth-Error', 'session-expired');
      return res.status(401).json({
        error: 'Session expired. Please log in again.',
        code: 'AUTH_TOKEN_EXPIRED',
      });
    }

    console.warn(
      'Token verification failed:',
      error instanceof Error ? error.message : String(error),
    );
    res.setHeader('X-Auth-Error', 'invalid-token');
    return res.status(401).json({
      error: 'Invalid token',
      code: 'AUTH_TOKEN_INVALID',
    });
  }
};

// Generate JWT token
const generateToken = (user) => {
  return jwt.sign(
    {
      userId: user.id,
      username: user.username
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
};

// WebSocket authentication function
const authenticateWebSocket = (token) => {
  // Platform mode: bypass token validation, return first user
  if (IS_PLATFORM) {
    try {
      const user = userDb.getFirstUser();
      if (user) {
        return { id: user.id, userId: user.id, username: user.username };
      }
      return null;
    } catch (error) {
      console.error('Platform mode WebSocket error:', error);
      return null;
    }
  }

  // Normal OSS JWT validation
  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // Verify user actually exists in database (matches REST authenticateToken behavior)
    const user = userDb.getUserById(decoded.userId);
    if (!user) {
      return null;
    }
    return { userId: user.id, username: user.username };
  } catch (error) {
    if (!(error instanceof jwt.TokenExpiredError)) {
      console.warn(
        'WebSocket token verification failed:',
        error instanceof Error ? error.message : String(error),
      );
    }
    return null;
  }
};

export {
  validateApiKey,
  authenticateToken,
  generateToken,
  authenticateWebSocket,
  JWT_SECRET
};

/** Methods that never mutate state and therefore need no CSRF proof. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Shared-instance HTTP authorization (GOAL-067 / MU-03).
 *
 * `authenticate` resolves the session cookie OR the bearer token to the SAME
 * `Principal` the gate consumes and denies a missing/expired/revoked identity with
 * 401. `requireCsrf` then refuses an unsafe request that authenticates by cookie
 * without the matching `X-CSRF-Token`. A bearer token (CLI/MCP) is not ambient and
 * skips CSRF — it cannot be sent cross-site by a browser without CORS.
 *
 * MU-04 mounts this pair; the single-user app never does, which is why the default
 * install keeps its existing JWT behavior.
 */
export function createSharedInstanceAuth(dependencies) {
  const { sessions, tokens } = dependencies;

  function resolve(req) {
    const session = sessions.resolve(parseCookies(req.headers.cookie)[SHARED_SESSION_COOKIE]);
    if (session !== null) return { principal: session.principal, csrf: session.claims.csrf };
    const header = req.headers.authorization;
    const raw = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : undefined;
    const token = tokens.resolve(raw);
    if (token !== null) return { principal: token.principal, csrf: null };
    return null;
  }

  const authenticate = (req, res, next) => {
    const resolved = resolve(req);
    if (resolved === null) {
      res.status(401).json({
        success: false,
        error: { code: 'SHARED_INSTANCE_UNAUTHENTICATED', message: 'Authentication required' },
      });
      return;
    }
    req.sharedInstancePrincipal = resolved.principal;
    req.sharedInstanceCsrf = resolved.csrf;
    next();
  };

  const requireCsrf = (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }
    const principal = req.sharedInstancePrincipal;
    if (principal === undefined) {
      res.status(401).json({
        success: false,
        error: { code: 'SHARED_INSTANCE_UNAUTHENTICATED', message: 'Authentication required' },
      });
      return;
    }
    // A CLI/MCP token is an explicit header, not an ambient cookie: CSRF cannot apply.
    if (principal.authMethod !== 'session') {
      next();
      return;
    }
    const expected = req.sharedInstanceCsrf;
    const provided = req.headers[SHARED_CSRF_HEADER];
    if (typeof expected !== 'string' || typeof provided !== 'string' || !constantTimeEquals(expected, provided)) {
      res.status(403).json({
        success: false,
        error: { code: 'SHARED_INSTANCE_CSRF_INVALID', message: 'CSRF token required' },
      });
      return;
    }
    next();
  };

  return { authenticate, requireCsrf, resolve };
}

