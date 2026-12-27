import crypto from 'node:crypto';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { CommentaryService } from '../ai/commentary.js';
import { getLeaderboard, settlePredictionsInTx, type SettlementEvent } from '../predictions/service.js';
import type { WsHub } from '../realtime/hub.js';
import {
  applyDelivery,
  createInitialMatchState,
  getNextPrediction,
  type AppliedBall,
  type MatchState
} from './engine.js';
import { generateOutcome } from './outcome.js';
import {
  DEMO_TEAM_A,
  DEMO_TEAM_B,
  PRACTICE_TEAM_A,
  PRACTICE_TEAM_B,
  type TeamDefinition
} from './teams.js';

export interface BallAfterState {
  striker: string;
  nonStriker: string;
  bowler: string;
  strikerStats: { runs: number; balls: number };
  nonStrikerStats: { runs: number; balls: number };
  bowlerStats: { overs: string; runs: number; wickets: number };
}

export interface BallWireMessage {
  type: 'ball';
  matchId: string;
  loopNo: number;
  seq: number;
  innings: 1 | 2;
  over: number;
  legalBall: number;
  overText: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extraType: string | null;
  extraRuns: number;
  totalRuns: number;
  wicket: string | null;
  isLegal: boolean;
  score: {
    runs: number;
    wickets: number;
    overs: string;
    runRate: number;
  };
  after?: BallAfterState;
  ts: string;
}

export function formatBallWire(
  matchId: string,
  ball: AppliedBall,
  ts: string,
  afterState?: MatchState
): BallWireMessage {
  let after: BallAfterState | undefined;
  if (afterState) {
    const inn = afterState.currentInnings === 1 ? afterState.innings1 : afterState.innings2!;
    const sStat = inn.batters[inn.striker];
    const nsStat = inn.batters[inn.nonStriker];
    const bStat = inn.bowlers[inn.currentBowler];
    after = {
      striker: inn.striker,
      nonStriker: inn.nonStriker,
      bowler: inn.currentBowler,
      strikerStats: { runs: sStat?.runs ?? 0, balls: sStat?.balls ?? 0 },
      nonStrikerStats: { runs: nsStat?.runs ?? 0, balls: nsStat?.balls ?? 0 },
      bowlerStats: {
        overs: bStat?.overs ?? '0.0',
        runs: bStat?.runs ?? 0,
        wickets: bStat?.wickets ?? 0
      }
    };
  }
  return {
    type: 'ball',
    matchId,
    loopNo: ball.loopNo,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    legalBall: ball.legalBall,
    overText: ball.overText,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsBat: ball.runsBat,
    extraType: ball.extraType,
    extraRuns: ball.extraRuns,
    totalRuns: ball.totalRuns,
    wicket: ball.wicket,
    isLegal: ball.isLegal,
    score: ball.scoreAfter,
    after,
    ts
  };
}

export async function seedMatches(pool: pg.Pool): Promise<void> {
  await pool.query(
    `INSERT INTO krik.matches (id, title, team_a, team_b, overs, status, always_live)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, 10, 'live', true)
     ON CONFLICT (id) DO NOTHING`,
    ['demo', 'Ganga Strikers vs Vindhya Tigers (T10)', JSON.stringify(DEMO_TEAM_A), JSON.stringify(DEMO_TEAM_B)]
  );

  await pool.query(
    `INSERT INTO krik.matches (id, title, team_a, team_b, overs, status, always_live)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, 10, 'idle', false)
     ON CONFLICT (id) DO NOTHING`,
    ['practice', 'Deccan Falcons vs Konkan Mariners (Practice T10)', JSON.stringify(PRACTICE_TEAM_A), JSON.stringify(PRACTICE_TEAM_B)]
  );
}

export class MatchSimulator {
  public readonly matchId: string;
  public readonly alwaysLive: boolean;
  private readonly teamA: TeamDefinition;
  private readonly teamB: TeamDefinition;
  private readonly pool: pg.Pool;
  private readonly hub: WsHub;
  private readonly logger: Logger;
  private readonly instanceId: string;
  private readonly tickMs: number;
  private readonly commentary?: CommentaryService;

  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private nextPlannedAt = 0;
  private mutex: Promise<void> = Promise.resolve();

  private loopNo = 1;
  private seed = '';
  private ballIndex = 0;
  private nextSeq = 1;
  private lastStartedGlobalOver = 0;
  private state: MatchState;

  constructor(opts: {
    matchId: string;
    alwaysLive: boolean;
    teamA: TeamDefinition;
    teamB: TeamDefinition;
    pool: pg.Pool;
    hub: WsHub;
    logger: Logger;
    instanceId: string;
    tickMs: number;
    commentary?: CommentaryService;
  }) {
    this.matchId = opts.matchId;
    this.alwaysLive = opts.alwaysLive;
    this.teamA = opts.teamA;
    this.teamB = opts.teamB;
    this.pool = opts.pool;
    this.hub = opts.hub;
    this.logger = opts.logger;
    this.instanceId = opts.instanceId;
    this.tickMs = opts.tickMs;
    this.commentary = opts.commentary;
    this.state = createInitialMatchState(this.matchId, 1, this.teamA, this.teamB, 10);
  }

  private withMutex<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutex.then(fn, fn);
    this.mutex = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  async init(): Promise<void> {
    await this.recoverFromDb();

    // Warm ring buffer with newest 1000 balls from DB
    const { rows } = await this.pool.query<{
      seq: number;
      loop_no: number;
      innings: 1 | 2;
      over: number;
      legal_ball: number;
      striker: string;
      non_striker: string;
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
      `SELECT seq, loop_no, innings, over, legal_ball, striker, non_striker, bowler, runs_bat,
              extra_type, extra_runs, total_runs, wicket_type, is_legal,
              score_after, created_at
       FROM (
         SELECT * FROM krik.balls
         WHERE match_id = $1
         ORDER BY seq DESC
         LIMIT 1000
       ) sub
       ORDER BY seq ASC`,
      [this.matchId]
    );

    const entries = rows.map((r) => {
      const completedOvers = Math.floor((r.over - 1) * 6 + r.legal_ball);
      const overText = r.score_after?.overs ?? `${Math.floor(completedOvers / 6)}.${completedOvers % 6}`;
      const wire: BallWireMessage = {
        type: 'ball',
        matchId: this.matchId,
        loopNo: r.loop_no,
        seq: r.seq,
        innings: r.innings,
        over: r.over,
        legalBall: r.legal_ball,
        overText,
        striker: r.striker,
        nonStriker: r.non_striker,
        bowler: r.bowler,
        runsBat: r.runs_bat,
        extraType: r.extra_type,
        extraRuns: r.extra_runs,
        totalRuns: r.total_runs,
        wicket: r.wicket_type,
        isLegal: r.is_legal,
        score: r.score_after,
        ts: r.created_at.toISOString()
      };
      return { seq: r.seq, json: JSON.stringify(wire) };
    });

    this.hub.warmRing(this.matchId, entries);
  }

  private async recoverFromDb(): Promise<void> {
    const seqRes = await this.pool.query<{ max_seq: number | null }>(
      'SELECT MAX(seq) AS max_seq FROM krik.balls WHERE match_id = $1',
      [this.matchId]
    );
    this.nextSeq = (seqRes.rows[0]?.max_seq ?? 0) + 1;

    const loopRes = await this.pool.query<{
      loop_no: number;
      seed: string;
      status: string;
      last_started_over: number;
    }>(
      `SELECT loop_no, seed, status, last_started_over
       FROM krik.match_loops
       WHERE match_id = $1
       ORDER BY loop_no DESC
       LIMIT 1`,
      [this.matchId]
    );

    if (loopRes.rowCount === 0) {
      this.loopNo = 1;
      this.seed = crypto.randomUUID();
      this.lastStartedGlobalOver = 0;
      await this.pool.query(
        `INSERT INTO krik.match_loops (match_id, loop_no, seed, status, innings, last_started_over)
         VALUES ($1, $2, $3, 'live', 1, 0)
         ON CONFLICT (match_id, loop_no) DO NOTHING`,
        [this.matchId, this.loopNo, this.seed]
      );
      this.state = createInitialMatchState(this.matchId, this.loopNo, this.teamA, this.teamB, 10);
      this.ballIndex = 0;
      return;
    }

    const latestLoop = loopRes.rows[0];
    this.loopNo = latestLoop.loop_no;
    this.seed = latestLoop.seed;
    this.lastStartedGlobalOver = latestLoop.last_started_over;

    const ballsRes = await this.pool.query<{ seq: number }>(
      `SELECT seq FROM krik.balls
       WHERE match_id = $1 AND loop_no = $2
       ORDER BY seq ASC`,
      [this.matchId, this.loopNo]
    );

    let rebuilt = createInitialMatchState(this.matchId, this.loopNo, this.teamA, this.teamB, 10);
    let idx = 0;
    for (const row of ballsRes.rows) {
      if (rebuilt.matchCompleted) break;
      const outcome = generateOutcome(this.seed, idx++);
      rebuilt = applyDelivery(rebuilt, row.seq, outcome).state;
    }

    this.state = rebuilt;
    this.ballIndex = idx;
  }

  private async tryAcquireLease(client: pg.PoolClient): Promise<boolean> {
    const res = await client.query<{ holder: string }>(
      `INSERT INTO krik.sim_lease (match_id, holder, expires_at)
       VALUES ($1, $2, now() + interval '8 seconds')
       ON CONFLICT (match_id) DO UPDATE
         SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
         WHERE krik.sim_lease.holder = EXCLUDED.holder
            OR krik.sim_lease.expires_at < now()
       RETURNING holder`,
      [this.matchId, this.instanceId]
    );
    return (res.rowCount ?? 0) > 0 && res.rows[0].holder === this.instanceId;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.nextPlannedAt = Date.now() + this.tickMs;
    this.scheduleNext();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.withMutex(async () => {
      await this.pool.query(
        'DELETE FROM krik.sim_lease WHERE match_id = $1 AND holder = $2',
        [this.matchId, this.instanceId]
      );
    });
  }

  isRunning(): boolean {
    return this.running;
  }

  private scheduleNext(): void {
    if (!this.running) return;
    const delay = Math.max(0, this.nextPlannedAt - Date.now());
    this.timer = setTimeout(() => {
      void this.onTick();
    }, delay);
    this.timer.unref();
  }

  private async onTick(): Promise<void> {
    if (!this.running) return;
    try {
      await this.stepOnce();
    } catch (err) {
      this.logger.error({ err, matchId: this.matchId }, 'Simulator tick error (will retry same seq)');
    }
    if (this.running) {
      this.nextPlannedAt += this.tickMs;
      // If system fell far behind (>3 ticks), reset planned clock to avoid tight catch-up burst
      if (Date.now() - this.nextPlannedAt > this.tickMs * 3) {
        this.nextPlannedAt = Date.now() + this.tickMs;
      }
      this.scheduleNext();
    }
  }

  async stepOnce(): Promise<BallWireMessage | null> {
    return this.withMutex(async () => {
      const client = await this.pool.connect();
      let committedBall: AppliedBall | null = null;
      let committedTs = '';
      let settlement: SettlementEvent | null = null;

      try {
        const hasLease = await this.tryAcquireLease(client);
        if (!hasLease) {
          return null;
        }

        // Sync nextSeq & loop state from DB in case another instance previously held lease
        const maxSeqRes = await client.query<{ max_seq: number | null }>(
          'SELECT MAX(seq) AS max_seq FROM krik.balls WHERE match_id = $1',
          [this.matchId]
        );
        const dbNextSeq = (maxSeqRes.rows[0]?.max_seq ?? 0) + 1;
        if (dbNextSeq > this.nextSeq) {
          await this.recoverFromDb();
        }

        await client.query('BEGIN');

        if (this.state.matchCompleted) {
          const nextLoopNo = this.loopNo + 1;
          const nextSeed = crypto.randomUUID();
          await client.query(
            `INSERT INTO krik.match_loops (match_id, loop_no, seed, status, innings, last_started_over)
             VALUES ($1, $2, $3, 'live', 1, 0)
             ON CONFLICT (match_id, loop_no) DO NOTHING`,
            [this.matchId, nextLoopNo, nextSeed]
          );
          this.loopNo = nextLoopNo;
          this.seed = nextSeed;
          this.ballIndex = 0;
          this.lastStartedGlobalOver = 0;
          this.state = createInitialMatchState(this.matchId, this.loopNo, this.teamA, this.teamB, 10);
        }

        const loopRow = await client.query<{ id: string; last_started_over: number }>(
          `SELECT id, last_started_over
           FROM krik.match_loops
           WHERE match_id = $1 AND loop_no = $2
           FOR UPDATE`,
          [this.matchId, this.loopNo]
        );

        const outcome = generateOutcome(this.seed, this.ballIndex);
        const { state: nextState, ball } = applyDelivery(this.state, this.nextSeq, outcome);
        const now = new Date();
        committedTs = now.toISOString();

        await client.query(
          `INSERT INTO krik.balls (
            match_id, seq, loop_no, innings, over, legal_ball,
            striker, non_striker, bowler, runs_bat, extra_type, extra_runs,
            total_runs, wicket_type, player_out, is_legal, score_after, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18)`,
          [
            this.matchId,
            ball.seq,
            ball.loopNo,
            ball.innings,
            ball.over,
            ball.legalBall,
            ball.striker,
            ball.nonStriker,
            ball.bowler,
            ball.runsBat,
            ball.extraType,
            ball.extraRuns,
            ball.totalRuns,
            ball.wicket,
            ball.playerOut,
            ball.isLegal,
            JSON.stringify(ball.scoreAfter),
            now
          ]
        );

        if ((loopRow.rowCount ?? 0) > 0) {
          const loopId = loopRow.rows[0].id;
          const prevLastOver = loopRow.rows[0].last_started_over;
          const currentOverGlobal = (ball.innings - 1) * 10 + ball.over;
          if (currentOverGlobal > prevLastOver) {
            await client.query(
              `UPDATE krik.match_loops
               SET last_started_over = $1, innings = $2
               WHERE id = $3`,
              [currentOverGlobal, ball.innings, loopId]
            );
            this.lastStartedGlobalOver = currentOverGlobal;
          }

          settlement = await settlePredictionsInTx(client, this.matchId, this.loopNo, ball, nextState);

          if (ball.matchCompleted) {
            await client.query(
              `UPDATE krik.match_loops
               SET status = 'completed', ended_at = now()
               WHERE id = $1`,
              [loopId]
            );

            // Prune old loops keeping newest 3000 balls per match
            await client.query(
              `DELETE FROM krik.balls
               WHERE match_id = $1
                 AND loop_no < $2
                 AND seq < COALESCE(
                   (SELECT seq FROM krik.balls WHERE match_id = $1 ORDER BY seq DESC OFFSET 2999 LIMIT 1),
                   0
                 )`,
              [this.matchId, this.loopNo]
            );
          }
        }

        await client.query('COMMIT');

        // Advance in-memory state only after DB commit succeeds
        this.state = nextState;
        this.nextSeq += 1;
        this.ballIndex += 1;
        committedBall = ball;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
        throw err;
      } finally {
        client.release();
      }

      if (committedBall) {
        const wire = formatBallWire(this.matchId, committedBall, committedTs, this.state);
        this.hub.publishBall(this.matchId, committedBall.seq, JSON.stringify(wire));

        if (settlement) {
          this.hub.broadcastJson(
            this.matchId,
            JSON.stringify({
              type: 'over_result',
              matchId: this.matchId,
              loopNo: settlement.loopNo,
              innings: settlement.innings,
              over: settlement.over,
              runs: settlement.runs,
              bucket: settlement.bucket
            })
          );
          if (settlement.settledCount > 0) {
            void getLeaderboard(this.pool, this.matchId, 50)
              .then((leaderboard) => {
                this.hub.broadcastJson(
                  this.matchId,
                  JSON.stringify({
                    type: 'leaderboard',
                    matchId: this.matchId,
                    leaderboard: leaderboard.map(({ rank, userId, name, points, predictions }) => ({
                      rank,
                      userId,
                      name,
                      points,
                      predictions
                    }))
                  })
                );
              })
              .catch((err) => this.logger.warn({ err }, 'Failed to broadcast leaderboard update'));
          }
        }

        if (this.commentary) {
          void this.commentary
            .handleCommittedBall(this.matchId, committedBall)
            .catch((err) => this.logger.warn({ err }, 'Commentary dispatch error'));
        }
        return wire;
      }
      return null;
    });
  }

  getState(): MatchState {
    return this.state;
  }

  getSnapshotPayload(): Record<string, unknown> {
    const inn = this.state.currentInnings === 1 ? this.state.innings1 : this.state.innings2!;
    const completedOvers = Math.floor(inn.legalBalls / 6);
    return {
      loopNo: this.loopNo,
      innings: this.state.currentInnings,
      score: {
        runs: inn.runs,
        wickets: inn.wickets,
        overs: `${completedOvers}.${inn.legalBalls % 6}`,
        runRate: inn.legalBalls === 0 ? 0 : Number(((inn.runs * 6) / inn.legalBalls).toFixed(2))
      },
      striker: inn.striker,
      nonStriker: inn.nonStriker,
      bowler: inn.currentBowler,
      target: this.state.target,
      nextPrediction: getNextPrediction(this.state, this.lastStartedGlobalOver)
    };
  }
}
