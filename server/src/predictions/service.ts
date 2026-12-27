import type pg from 'pg';
import type { AppliedBall, MatchState } from '../sim/engine.js';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): number {
  if (predicted === actual) return 10;
  const order: PredictionBucket[] = ['0-5', '6-10', '11+'];
  const diff = Math.abs(order.indexOf(predicted) - order.indexOf(actual));
  return diff === 1 ? 3 : 0;
}

export interface SettlementEvent {
  loopNo: number;
  innings: 1 | 2;
  over: number;
  runs: number;
  bucket: PredictionBucket;
  settledCount: number;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
}

/**
 * Settles predictions inside the same DB transaction that commits the over-ending
 * or innings-ending ball. Uses status = 'open' guard so restarts never double-settle.
 */
export async function settlePredictionsInTx(
  client: pg.PoolClient,
  matchId: string,
  loopNo: number,
  ball: AppliedBall,
  state: MatchState
): Promise<SettlementEvent | null> {
  if (!ball.overCompleted && !ball.inningsCompleted) {
    return null;
  }

  const inn = ball.innings === 1 ? state.innings1 : state.innings2;
  const overRuns = inn?.overRuns[ball.over - 1] ?? 0;
  const actualBucket = runsToBucket(overRuns);

  const settledRes = await client.query<{ id: string }>(
    `UPDATE krik.predictions
     SET status = 'settled',
         points = CASE
           WHEN bucket = $5 THEN 10
           WHEN (bucket = '0-5' AND $5 = '6-10')
             OR (bucket = '6-10' AND $5 IN ('0-5', '11+'))
             OR (bucket = '11+' AND $5 = '6-10') THEN 3
           ELSE 0
         END
     WHERE match_id = $1
       AND loop_no = $2
       AND innings = $3
       AND over = $4
       AND status = 'open'
     RETURNING id`,
    [matchId, loopNo, ball.innings, ball.over, actualBucket]
  );

  // If the innings ended early (all out or target chased), void all remaining unbowled overs in that innings
  if (ball.inningsCompleted) {
    await client.query(
      `UPDATE krik.predictions
       SET status = 'void', points = 0
       WHERE match_id = $1
         AND loop_no = $2
         AND innings = $3
         AND over > $4
         AND status = 'open'`,
      [matchId, loopNo, ball.innings, ball.over]
    );
  }

  return {
    loopNo,
    innings: ball.innings,
    over: ball.over,
    runs: overRuns,
    bucket: actualBucket,
    settledCount: settledRes.rowCount ?? 0
  };
}

export async function getLeaderboard(
  pool: pg.Pool,
  matchId: string,
  limit = 50
): Promise<LeaderboardEntry[]> {
  const res = await pool.query<{
    user_id: string;
    name: string;
    points: number;
    predictions: number;
  }>(
    `SELECT p.user_id,
            u.name,
            COALESCE(SUM(p.points), 0)::int AS points,
            COUNT(*)::int AS predictions,
            MIN(p.created_at) AS first_at,
            MAX(p.created_at) AS last_at
     FROM krik.predictions p
     JOIN krik.users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.status = 'settled'
     GROUP BY p.user_id, u.name
     ORDER BY points DESC, last_at ASC, first_at ASC, u.name ASC
     LIMIT $2`,
    [matchId, limit]
  );

  return res.rows.map((r, idx) => ({
    rank: idx + 1,
    userId: r.user_id,
    name: r.name,
    points: r.points,
    predictions: r.predictions
  }));
}
