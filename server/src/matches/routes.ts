import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import type { CommentaryService } from '../ai/commentary.js';
import { createRequireAdmin, createRequireAuth } from '../auth/routes.js';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';
import type { MatchSimulator } from '../sim/runner.js';

const simulateBodySchema = z
  .object({
    action: z.enum(['start', 'stop', 'ball']).default('start')
  })
  .optional()
  .transform((v) => v ?? { action: 'start' as const });

export function createMatchesRouter(
  pool: pg.Pool,
  config: AppConfig,
  simulators: Map<string, MatchSimulator>,
  commentary?: CommentaryService
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(config);
  const requireAdmin = createRequireAdmin(pool);

  router.get('/', async (_req, res, next) => {
    try {
      const rowsRes = await pool.query<{
        id: string;
        title: string;
        team_a: { code: string; name: string };
        team_b: { code: string; name: string };
        overs: number;
        status: string;
        always_live: boolean;
      }>('SELECT id, title, team_a, team_b, overs, status, always_live FROM krik.matches ORDER BY always_live DESC, id ASC');

      const matches = rowsRes.rows.map((m) => {
        const sim = simulators.get(m.id);
        const snap = sim ? sim.getSnapshotPayload() : null;
        return {
          id: m.id,
          title: m.title,
          teamA: { code: m.team_a.code, name: m.team_a.name },
          teamB: { code: m.team_b.code, name: m.team_b.name },
          overs: m.overs,
          status: m.status,
          alwaysLive: m.always_live,
          score: snap?.score ?? null,
          nextPrediction: snap?.nextPrediction ?? null
        };
      });

      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const matchRes = await pool.query<{
        id: string;
        title: string;
        team_a: { code: string; name: string };
        team_b: { code: string; name: string };
        overs: number;
        status: string;
        always_live: boolean;
      }>('SELECT id, title, team_a, team_b, overs, status, always_live FROM krik.matches WHERE id = $1', [
        matchId
      ]);

      if (matchRes.rowCount === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      const m = matchRes.rows[0];
      const sim = simulators.get(m.id);
      const snap = sim ? sim.getSnapshotPayload() : null;

      res.status(200).json({
        id: m.id,
        title: m.title,
        teamA: { code: m.team_a.code, name: m.team_a.name },
        teamB: { code: m.team_b.code, name: m.team_b.name },
        overs: m.overs,
        status: m.status,
        alwaysLive: m.always_live,
        ...snap
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/scorecard', async (req, res, next) => {
    try {
      const sim = simulators.get(String(req.params.id));
      if (!sim) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }
      const state = sim.getState();
      res.status(200).json({
        matchId: state.matchId,
        loopNo: state.loopNo,
        currentInnings: state.currentInnings,
        target: state.target,
        matchCompleted: state.matchCompleted,
        resultText: state.resultText,
        innings1: state.innings1,
        innings2: state.innings2
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const exists = await pool.query('SELECT 1 FROM krik.matches WHERE id = $1', [matchId]);
      if (exists.rowCount === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      let since = 0;
      if (req.query.since !== undefined) {
        const raw = String(req.query.since);
        if (!/^\d+$/.test(raw)) {
          throw new AppError(400, 'INVALID_SINCE', 'Query parameter since must be a non-negative integer');
        }
        since = Number(raw);
        if (!Number.isSafeInteger(since) || since < 0) {
          throw new AppError(400, 'INVALID_SINCE', 'Query parameter since must be a non-negative integer');
        }
      }

      const boundsRes = await pool.query<{ oldest_seq: number | null; latest_seq: number | null }>(
        'SELECT MIN(seq) AS oldest_seq, MAX(seq) AS latest_seq FROM krik.balls WHERE match_id = $1',
        [matchId]
      );
      const oldestSeq = boundsRes.rows[0]?.oldest_seq ?? 0;
      const latestSeq = boundsRes.rows[0]?.latest_seq ?? 0;

      const ballsRes = await pool.query<{
        seq: number;
        loop_no: number;
        innings: number;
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
        `SELECT seq, loop_no, innings, over, legal_ball, striker, non_striker, bowler,
                runs_bat, extra_type, extra_runs, total_runs, wicket_type,
                is_legal, score_after, created_at
         FROM krik.balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC
         LIMIT 500`,
        [matchId, since]
      );

      const balls = ballsRes.rows.map((r) => {
        const comm = commentary?.getCachedOrTemplate({
          striker: r.striker,
          bowler: r.bowler,
          runsBat: r.runs_bat,
          extraType: r.extra_type,
          extraRuns: r.extra_runs,
          wicket: r.wicket_type
        });
        return {
          type: 'ball' as const,
          matchId,
          loopNo: r.loop_no,
          seq: r.seq,
          innings: r.innings,
          over: r.over,
          legalBall: r.legal_ball,
          overText: r.score_after.overs,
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
          commentary: comm ? { text: comm.text, source: comm.source } : undefined,
          ts: r.created_at.toISOString()
        };
      });

      res.status(200).json({ balls, oldestSeq, latestSeq });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const sim = simulators.get(matchId);
      if (!sim) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      const parsed = simulateBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid simulation action');
      }

      const { action } = parsed.data;
      if (action === 'stop') {
        if (sim.alwaysLive) {
          throw new AppError(409, 'ALWAYS_LIVE', 'Cannot stop an always-live match');
        }
        await sim.stop();
        await pool.query("UPDATE krik.matches SET status = 'idle' WHERE id = $1", [matchId]);
        res.status(200).json({ matchId, action, running: false });
        return;
      }

      if (action === 'start') {
        sim.start();
        await pool.query("UPDATE krik.matches SET status = 'live' WHERE id = $1", [matchId]);
        res.status(200).json({ matchId, action, running: true });
        return;
      }

      // action === 'ball'
      const ball = await sim.stepOnce();
      res.status(200).json({ matchId, action, running: sim.isRunning(), ball });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
