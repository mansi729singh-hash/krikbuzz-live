import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import type pg from 'pg';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';

const BCRYPT_COST = 10;
const MAX_CONCURRENT_HASHES = 2;

class HashSemaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CONCURRENT_HASHES) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const hashSemaphore = new HashSemaphore();

export async function hashPassword(password: string): Promise<string> {
  return hashSemaphore.run(() => bcrypt.hash(password, BCRYPT_COST));
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return hashSemaphore.run(() => bcrypt.compare(password, hash));
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export function signAuthToken(user: PublicUser, secret: string): string {
  return jwt.sign({ sub: user.id, role: user.role }, secret, { expiresIn: '7d' });
}

export function verifyAuthToken(token: string, secret: string): { sub: string; role: string } {
  try {
    const decoded = jwt.verify(token, secret);
    if (typeof decoded === 'string' || !decoded.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid token');
    }
    return { sub: String(decoded.sub), role: String(decoded.role ?? 'fan') };
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token');
  }
}

export async function seedAdminUser(pool: pg.Pool, config: AppConfig): Promise<void> {
  const email = config.ADMIN_EMAIL.trim().toLowerCase();
  const existing = await pool.query<{ id: string }>(
    'SELECT id FROM krik.users WHERE email = $1',
    [email]
  );
  if ((existing.rowCount ?? 0) > 0) {
    return;
  }
  const passwordHash = await hashPassword(config.ADMIN_PASSWORD);
  await pool.query(
    `INSERT INTO krik.users (email, name, password_hash, role)
     VALUES ($1, 'Admin', $2, 'admin')
     ON CONFLICT (email) DO NOTHING`,
    [email, passwordHash]
  );
}
