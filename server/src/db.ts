import pg from 'pg';
import type { Logger } from 'pino';

const { Pool } = pg;

export interface DbOptions {
  connectionString: string;
  ca?: string;
  rejectUnauthorized?: boolean;
  logger?: Logger;
}

export function buildPoolConfig(opts: DbOptions): pg.PoolConfig {
  const parsed = new URL(opts.connectionString);
  const hadSslMode = parsed.searchParams.has('sslmode');
  const sslMode = parsed.searchParams.get('sslmode');
  // Strip sslmode so pg does not override explicit ssl configuration
  parsed.searchParams.delete('sslmode');

  const isLocalHost =
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === 'localhost' ||
    parsed.hostname === '::1';

  let ssl: pg.PoolConfig['ssl'] = false;
  if (opts.ca && opts.ca.trim().length > 0) {
    ssl = {
      rejectUnauthorized: true,
      ca: opts.ca.replace(/\\n/g, '\n')
    };
  } else if (!isLocalHost || (hadSslMode && sslMode !== 'disable')) {
    ssl = {
      rejectUnauthorized: opts.rejectUnauthorized ?? true
    };
  }

  return {
    connectionString: parsed.toString(),
    max: 8,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl
  };
}

export function createPool(opts: DbOptions): pg.Pool {
  const pool = new Pool(buildPoolConfig(opts));
  pool.on('error', (err) => {
    if (opts.logger) {
      opts.logger.error({ err }, 'Unexpected PostgreSQL pool error');
    } else {
      console.error('Unexpected PostgreSQL pool error:', err.message);
    }
  });
  return pool;
}
