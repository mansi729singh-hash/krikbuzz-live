import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AskService } from './ai/ask.js';
import { AiClient, type AiTransportFn } from './ai/client.js';
import { CommentaryService } from './ai/commentary.js';
import { ModerationService } from './ai/moderation.js';
import { createApp } from './app.js';
import { seedAdminUser } from './auth/service.js';
import { loadConfig, type AppConfig } from './config.js';
import { createPool } from './db.js';
import { createLogger } from './lib/logger.js';
import { runMigrations } from './migrate.js';
import { WsHub, type HubDataSource } from './realtime/hub.js';
import { formatBallWire, MatchSimulator, seedMatches } from './sim/runner.js';
import { DEMO_TEAM_A, DEMO_TEAM_B, PRACTICE_TEAM_A, PRACTICE_TEAM_B } from './sim/teams.js';

export interface RunningServer {
  httpServer: http.Server;
  port: number;
  simulators: Map<string, MatchSimulator>;
  hub: WsHub;
  shutdown: () => Promise<void>;
}

export async function startServer(
  overrideConfig?: Partial<AppConfig>,
  opts?: { autoStartDemo?: boolean; aiTransport?: AiTransportFn }
): Promise<RunningServer> {
  const baseConfig = loadConfig();
  const config: AppConfig = { ...baseConfig, ...overrideConfig };
  const logger = createLogger(config.NODE_ENV === 'test' ? 'silent' : undefined);
  const pool = createPool({
    connectionString: config.DATABASE_URL,
    ca: config.DATABASE_CA,
    rejectUnauthorized: config.DATABASE_SSL_REJECT_UNAUTHORIZED,
    logger
  });

  await runMigrations(pool);
  await seedMatches(pool);
  await seedAdminUser(pool, config);

  const simulators = new Map<string, MatchSimulator>();

  const hubDataSource: HubDataSource = {
    matchExists: async (matchId: string) => {
      const r = await pool.query('SELECT 1 FROM krik.matches WHERE id = $1', [matchId]);
      return (r.rowCount ?? 0) > 0;
    },
    getSnapshot: async (matchId: string) => {
      const sim = simulators.get(matchId);
      return sim ? sim.getSnapshotPayload() : null;
    },
    getLatestSeq: async (matchId: string) => {
      const r = await pool.query<{ max_seq: number | null }>(
        'SELECT MAX(seq) AS max_seq FROM krik.balls WHERE match_id = $1',
        [matchId]
      );
      return r.rows[0]?.max_seq ?? 0;
    },
    getBallsAfter: async (matchId: string, sinceSeq: number, limit: number) => {
      const r = await pool.query<{
        seq: number;
        innings: 1 | 2;
        over: number;
        legal_ball: number;
        striker: string;
        bowler: string;
        runs_bat: number;
        extra_type: string | null;
        extra_runs: number;
        total_runs: number;
        wicket_type: string | null;
        is_legal: boolean;
        score_after: { runs: number; wickets: number; overs: string; runRate: number };
        created_at: Date;
      }>(
        `SELECT seq, innings, over, legal_ball, striker, bowler,
                runs_bat, extra_type, extra_runs, total_runs, wicket_type,
                is_legal, score_after, created_at
         FROM krik.balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC
         LIMIT $3`,
        [matchId, sinceSeq, limit]
      );
      return r.rows.map((row) => ({
        seq: row.seq,
        json: JSON.stringify(
          formatBallWire(
            matchId,
            {
              seq: row.seq,
              loopNo: 1,
              innings: row.innings,
              over: row.over,
              legalBall: row.legal_ball,
              overText: row.score_after.overs,
              striker: row.striker,
              nonStriker: '',
              bowler: row.bowler,
              runsBat: row.runs_bat,
              extraType: row.extra_type as never,
              extraRuns: row.extra_runs,
              totalRuns: row.total_runs,
              wicket: row.wicket_type as never,
              playerOut: null,
              isLegal: row.is_legal,
              scoreAfter: row.score_after,
              overCompleted: false,
              inningsCompleted: false,
              matchCompleted: false
            },
            row.created_at.toISOString()
          )
        )
      }));
    }
  };

  const hub = new WsHub(hubDataSource, logger);
  const aiClient = new AiClient({ pool, config, logger, transport: opts?.aiTransport });
  const moderation = new ModerationService(aiClient);
  const commentary = new CommentaryService({ pool, aiClient, hub, logger });
  const askService = new AskService(aiClient);
  await commentary.warmFromDb();

  const instanceId = `inst-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

  const demoSim = new MatchSimulator({
    matchId: 'demo',
    alwaysLive: true,
    teamA: DEMO_TEAM_A,
    teamB: DEMO_TEAM_B,
    pool,
    hub,
    logger,
    instanceId,
    tickMs: config.SIM_TICK_MS,
    commentary
  });

  const practiceSim = new MatchSimulator({
    matchId: 'practice',
    alwaysLive: false,
    teamA: PRACTICE_TEAM_A,
    teamB: PRACTICE_TEAM_B,
    pool,
    hub,
    logger,
    instanceId,
    tickMs: config.SIM_TICK_MS,
    commentary
  });

  simulators.set('demo', demoSim);
  simulators.set('practice', practiceSim);

  await demoSim.init();
  await practiceSim.init();

  if (opts?.autoStartDemo !== false) {
    demoSim.start();
  }

  const app = createApp({
    pool,
    config,
    logger,
    simulators,
    hub,
    moderation,
    commentary,
    askService
  });
  const httpServer = http.createServer(app);

  httpServer.on('upgrade', (req, socket, head) => {
    void hub.handleUpgrade(req, socket, head);
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(config.PORT, config.HOST, () => resolve());
  });

  const address = httpServer.address();
  const actualPort = typeof address === 'object' && address ? address.port : config.PORT;

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await demoSim.stop();
    await practiceSim.stop();
    await hub.closeAll();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    await pool.end();
  };

  return { httpServer, port: actualPort, simulators, hub, shutdown };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer()
    .then((srv) => {
      console.log(`Krikbuzz Live server listening on port ${srv.port}`);
      const onSignal = () => {
        void srv.shutdown().then(() => process.exit(0));
      };
      process.on('SIGTERM', onSignal);
      process.on('SIGINT', onSignal);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
