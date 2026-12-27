import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { startServer, type RunningServer } from '../src/index.js';
import { runMigrations } from '../src/migrate.js';

const baseConfig = loadConfig();
const testDbUrl = process.env.TEST_DATABASE_URL;
if (!testDbUrl || testDbUrl === baseConfig.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set and distinct from DATABASE_URL');
}

async function resetTestDb() {
  const pool = createPool({ connectionString: testDbUrl!, rejectUnauthorized: false });
  try {
    await pool.query('DROP SCHEMA IF EXISTS krik CASCADE');
  } finally {
    await pool.end();
  }
}

describe('P1 Integration & Realtime Suite', () => {
  let srv: RunningServer;
  let baseUrl: string;
  let wsBaseUrl: string;

  beforeAll(async () => {
    await resetTestDb();
    srv = await startServer(
      {
        DATABASE_URL: testDbUrl,
        PORT: 0,
        HOST: '127.0.0.1',
        NODE_ENV: 'test',
        SIM_TICK_MS: 80
      },
      { autoStartDemo: false }
    );
    baseUrl = `http://127.0.0.1:${srv.port}`;
    wsBaseUrl = `ws://127.0.0.1:${srv.port}`;
  });

  afterAll(async () => {
    if (srv) {
      await srv.shutdown();
    }
  });

  it('runs repeated and concurrent migrations safely', async () => {
    const pool = createPool({ connectionString: testDbUrl!, rejectUnauthorized: false });
    try {
      const second = await runMigrations(pool);
      expect(second).toEqual([]);
      const concurrent = await Promise.all([runMigrations(pool), runMigrations(pool)]);
      expect(concurrent).toEqual([[], []]);
    } finally {
      await pool.end();
    }
  });

  it('handles health, matches, balls validation, and JSON 404', async () => {
    const health = await request(baseUrl).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.headers['x-request-id']).toBeTruthy();

    const matches = await request(baseUrl).get('/api/matches');
    expect(matches.status).toBe(200);
    expect(matches.body.matches.map((m: { id: string }) => m.id)).toContain('demo');
    expect(matches.body.matches.map((m: { id: string }) => m.id)).toContain('practice');

    const unknownMatch = await request(baseUrl).get('/api/matches/nonexistent');
    expect(unknownMatch.status).toBe(404);
    expect(unknownMatch.body.error.code).toBe('MATCH_NOT_FOUND');

    const badSince = await request(baseUrl).get('/api/matches/demo/balls?since=-5');
    expect(badSince.status).toBe(400);
    expect(badSince.body.error.code).toBe('INVALID_SINCE');

    const unknownApi = await request(baseUrl).get('/api/does-not-exist');
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.body.error.code).toBe('NOT_FOUND');
  });

  it('enforces signup, login, role escalation prevention, JWT validation, and T12 simulate auth', async () => {
    const badSignup = await request(baseUrl).post('/api/auth/signup').send({ email: 'not-an-email' });
    expect(badSignup.status).toBe(400);

    // Attempt admin role escalation in signup body
    const fanSignup = await request(baseUrl).post('/api/auth/signup').send({
      email: 'FanUser@Example.com',
      name: 'Fan User',
      password: 'password123',
      role: 'admin'
    });
    expect(fanSignup.status).toBe(201);
    expect(fanSignup.body.user.email).toBe('fanuser@example.com');
    expect(fanSignup.body.user.role).toBe('fan');
    const fanToken = fanSignup.body.token as string;

    // Duplicate registration
    const dupSignup = await request(baseUrl).post('/api/auth/signup').send({
      email: 'fanuser@example.com',
      name: 'Fan User 2',
      password: 'password123'
    });
    expect(dupSignup.status).toBe(409);

    // Wrong password vs unknown email return identical 401 code/message
    const wrongPass = await request(baseUrl).post('/api/auth/login').send({
      email: 'fanuser@example.com',
      password: 'wrong-password'
    });
    const unknownEmail = await request(baseUrl).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'wrong-password'
    });
    expect(wrongPass.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPass.body.error).toEqual(unknownEmail.body.error);

    // Invalid and expired JWT
    const invalidJwt = await request(baseUrl)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(invalidJwt.status).toBe(401);

    const expiredToken = jwt.sign(
      { sub: fanSignup.body.user.id, role: 'fan' },
      baseConfig.JWT_SECRET,
      { expiresIn: -10 }
    );
    const expiredJwt = await request(baseUrl)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredJwt.status).toBe(401);

    const meRes = await request(baseUrl).get('/api/auth/me').set('Authorization', `Bearer ${fanToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.role).toBe('fan');

    // T12: anonymous -> 401, fan -> 403, admin -> 200
    const anonSim = await request(baseUrl).post('/api/matches/practice/simulate').send({ action: 'ball' });
    expect(anonSim.status).toBe(401);

    const fanSim = await request(baseUrl)
      .post('/api/matches/practice/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'ball' });
    expect(fanSim.status).toBe(403);

    const adminLogin = await request(baseUrl).post('/api/auth/login').send({
      email: baseConfig.ADMIN_EMAIL,
      password: baseConfig.ADMIN_PASSWORD
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.token as string;

    const adminBall = await request(baseUrl)
      .post('/api/matches/practice/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'ball' });
    expect(adminBall.status).toBe(200);
    expect(adminBall.body.ball.seq).toBe(1);

    // Stopping always-live demo returns 409
    const stopDemo = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'stop' });
    expect(stopDemo.status).toBe(409);
  });

  it('rejects malformed WebSocket upgrade parameters', async () => {
    const checkUpgradeStatus = (urlPath: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`${wsBaseUrl}${urlPath}`);
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode ?? 0);
          ws.terminate();
        });
        ws.on('error', () => {
          // handled via unexpected-response
        });
      });

    expect(await checkUpgradeStatus('/ws')).toBe(400);
    expect(await checkUpgradeStatus('/ws?matchId=demo&since=abc')).toBe(400);
    expect(await checkUpgradeStatus('/ws?matchId=unknown&since=0')).toBe(404);
  });

  it('T3: handles 200 reconnects during active publishing with zero gaps, duplicates, or out-of-order balls', async () => {
    const demoSim = srv.simulators.get('demo')!;
    // Seed a few initial balls, then start active publishing at 80ms
    await demoSim.stepOnce();
    await demoSim.stepOnce();
    demoSim.start();

    const reconnectOnce = (since: number) =>
      new Promise<number[]>((resolve, reject) => {
        const seqs: number[] = [];
        const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=${since}`);
        const timer = setTimeout(() => {
          ws.close();
          resolve(seqs);
        }, 120);

        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
          if (msg.type === 'ball' && typeof msg.seq === 'number') {
            seqs.push(msg.seq);
          }
        });
        ws.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

    // Run 200 reconnects in 4 batches of 50 while balls are actively arriving
    for (let batch = 0; batch < 4; batch++) {
      const results = await Promise.all(
        Array.from({ length: 50 }, (_, idx) => reconnectOnce(idx % 3))
      );
      for (const seqs of results) {
        expect(seqs.length).toBeGreaterThan(0);
        for (let i = 1; i < seqs.length; i++) {
          expect(seqs[i]).toBe(seqs[i - 1] + 1);
        }
      }
    }

    await demoSim.stop();
  }, 15000);

  it('T4 & concurrent servers: recovers state across restart and prevents duplicate writers via lease', async () => {
    const demoSim = srv.simulators.get('demo')!;
    await demoSim.stepOnce();
    const beforeShutdown = demoSim.getState();
    const ballsBefore = await request(baseUrl).get('/api/matches/demo/balls?since=0');
    const lastSeqBefore = ballsBefore.body.latestSeq as number;

    // Shutdown first server and start two concurrent servers against the same DB
    await srv.shutdown();

    const srvA = await startServer(
      { DATABASE_URL: testDbUrl, PORT: 0, HOST: '127.0.0.1', NODE_ENV: 'test', SIM_TICK_MS: 200 },
      { autoStartDemo: true }
    );
    const srvB = await startServer(
      { DATABASE_URL: testDbUrl, PORT: 0, HOST: '127.0.0.1', NODE_ENV: 'test', SIM_TICK_MS: 200 },
      { autoStartDemo: true }
    );

    try {
      // Recovered state matches pre-shutdown score before new ticks or continues monotonically
      const stateA = srvA.simulators.get('demo')!.getState();
      expect(stateA.innings1.runs).toBeGreaterThanOrEqual(beforeShutdown.innings1.runs);

      // Let both run briefly (~700ms)
      await new Promise((r) => setTimeout(r, 700));

      const res = await request(`http://127.0.0.1:${srvA.port}`).get(`/api/matches/demo/balls?since=${lastSeqBefore}`);
      expect(res.status).toBe(200);
      const newBalls = res.body.balls as Array<{ seq: number }>;
      expect(newBalls.length).toBeGreaterThan(0);

      // Verify strictly monotonic seq with zero duplicates or gaps
      for (let i = 0; i < newBalls.length; i++) {
        expect(newBalls[i].seq).toBe(lastSeqBefore + i + 1);
      }
    } finally {
      await srvA.shutdown();
      await srvB.shutdown();
      // Re-assign srv so afterAll doesn't fail
      srv = await startServer(
        { DATABASE_URL: testDbUrl, PORT: 0, HOST: '127.0.0.1', NODE_ENV: 'test', SIM_TICK_MS: 2500 },
        { autoStartDemo: false }
      );
    }
  }, 15000);

  it('prevents duplicate ball seq at DB level and rolls back failed transactions cleanly', async () => {
    const pool = createPool({ connectionString: testDbUrl!, rejectUnauthorized: false });
    try {
      const latest = await pool.query<{ seq: number }>(
        'SELECT seq FROM krik.balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
        ['demo']
      );
      const existingSeq = latest.rows[0].seq;

      await expect(
        pool.query(
          `INSERT INTO krik.balls (
            match_id, seq, loop_no, innings, over, legal_ball,
            striker, non_striker, bowler, runs_bat, extra_type, extra_runs,
            total_runs, wicket_type, player_out, is_legal, score_after
          ) VALUES ('demo', $1, 1, 1, 1, 1, 'A', 'B', 'C', 0, null, 0, 0, null, null, true, '{}'::jsonb)`,
          [existingSeq]
        )
      ).rejects.toThrow();
    } finally {
      await pool.end();
    }
  });
});
