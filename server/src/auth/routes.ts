import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type pg from 'pg';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';
import { hashPassword, signAuthToken, verifyAuthToken, verifyPassword, type PublicUser } from './service.js';

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const signupSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(80),
  password: z.string().min(6).max(128)
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128)
});

export function createRequireAuth(config: AppConfig) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    const token = auth.slice(7).trim();
    if (!token) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    try {
      const payload = verifyAuthToken(token, config.JWT_SECRET);
      req.userId = payload.sub;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function createRequireAdmin(pool: pg.Pool) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.userId) {
        next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
        return;
      }
      const res = await pool.query<{ role: string }>(
        'SELECT role FROM krik.users WHERE id = $1',
        [req.userId]
      );
      if (res.rowCount === 0) {
        next(new AppError(401, 'UNAUTHORIZED', 'User not found'));
        return;
      }
      if (res.rows[0].role !== 'admin') {
        next(new AppError(403, 'FORBIDDEN', 'Admin role required'));
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function createAuthRouter(pool: pg.Pool, config: AppConfig): Router {
  const router = Router();
  const requireAuth = createRequireAuth(config);

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      return `${req.ip}:${email}`;
    },
    handler: (_req, res) => {
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many failed login attempts, please try again later' }
      });
    }
  });

  router.post('/signup', async (req, res, next) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid input');
      }

      const email = parsed.data.email.toLowerCase();
      const passwordHash = await hashPassword(parsed.data.password);

      try {
        const result = await pool.query<PublicUser>(
          `INSERT INTO krik.users (email, name, password_hash, role)
           VALUES ($1, $2, $3, 'fan')
           RETURNING id, email, name, role`,
          [email, parsed.data.name, passwordHash]
        );
        const user = result.rows[0];
        const token = signAuthToken(user, config.JWT_SECRET);
        res.status(201).json({ token, user });
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23505') {
          throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
        }
        throw err;
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', loginLimiter, async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid input');
      }

      const email = parsed.data.email.toLowerCase();
      const result = await pool.query<{
        id: string;
        email: string;
        name: string;
        role: 'fan' | 'admin';
        password_hash: string;
      }>(
        'SELECT id, email, name, role, password_hash FROM krik.users WHERE email = $1',
        [email]
      );

      if (result.rowCount === 0) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const row = result.rows[0];
      const ok = await verifyPassword(parsed.data.password, row.password_hash);
      if (!ok) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const user: PublicUser = {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role
      };
      const token = signAuthToken(user, config.JWT_SECRET);
      res.status(200).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const result = await pool.query<PublicUser>(
        'SELECT id, email, name, role FROM krik.users WHERE id = $1',
        [req.userId]
      );
      if (result.rowCount === 0) {
        throw new AppError(401, 'UNAUTHORIZED', 'User not found');
      }
      res.status(200).json({ user: result.rows[0] });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
