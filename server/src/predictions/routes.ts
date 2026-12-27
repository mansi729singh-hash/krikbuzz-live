import { Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { createRequireAuth } from '../auth/routes.js';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';

const createPredictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(10),
  bucket: z.enum(['0-5', '6-10', '11+'])
});

export function createPredictionsRouter(pool: pg.Pool, config: AppConfig): Router {
  const router = Router({ mergeParams: true });
  const requireAuth = createRequireAuth(config);

  router.post('/:id/predictions', requireAuth, async (req, res, next) => {
    const matchId = String(req.params.id);
    const parsed = createPredictionSchema.safeParse(req.body);
    if (!parsed.success) {
      next(new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid prediction'));
      return;
    }

    const { innings, over, bucket } = parsed.data;
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const matchRes = await client.query('SELECT 1 FROM krik.matches WHERE id = $1', [matchId]);
      if (matchRes.rowCount === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      // Lock the shared match_loops row so concurrent over-start commits serialize cleanly
      const loopRes = await client.query<{
        id: string;
        loop_no: number;
        status: string;
        last_started_over: number;
      }>(
        `SELECT id, loop_no, status, last_started_over
         FROM krik.match_loops
         WHERE match_id = $1
         ORDER BY loop_no DESC
         LIMIT 1
         FOR UPDATE`,
        [matchId]
      );

      if (loopRes.rowCount === 0) {
        throw new AppError(409, 'OVER_LOCKED', 'Match loop is not active');
      }

      const loop = loopRes.rows[0];
      if (loop.status !== 'live') {
        throw new AppError(409, 'OVER_LOCKED', 'Current match loop has completed');
      }

      const requestedGlobalOver = (innings - 1) * 10 + over;
      if (requestedGlobalOver <= loop.last_started_over) {
        throw new AppError(409, 'OVER_LOCKED', 'Predictions for this over are already locked');
      }

      try {
        const insertRes = await client.query<{
          id: string;
          match_id: string;
          loop_no: number;
          innings: number;
          over: number;
          bucket: string;
          status: string;
          points: number;
          created_at: Date;
        }>(
          `INSERT INTO krik.predictions (user_id, match_id, loop_no, innings, over, bucket)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, match_id, loop_no, innings, over, bucket, status, points, created_at`,
          [req.userId, matchId, loop.loop_no, innings, over, bucket]
        );

        await client.query('COMMIT');
        const row = insertRes.rows[0];
        res.status(201).json({
          prediction: {
            id: Number(row.id),
            matchId: row.match_id,
            loopNo: row.loop_no,
            innings: row.innings,
            over: row.over,
            bucket: row.bucket,
            status: row.status,
            points: row.points,
            createdAt: row.created_at.toISOString()
          }
        });
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23505') {
          throw new AppError(409, 'ALREADY_PREDICTED', 'You have already predicted this over');
        }
        throw err;
      }
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      next(err);
    } finally {
      client.release();
    }
  });

  router.get('/:id/predictions/me', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const matchRes = await pool.query('SELECT 1 FROM krik.matches WHERE id = $1', [matchId]);
      if (matchRes.rowCount === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      const predRes = await pool.query<{
        id: string;
        loop_no: number;
        innings: number;
        over: number;
        bucket: string;
        status: string;
        points: number;
        created_at: Date;
      }>(
        `SELECT id, loop_no, innings, over, bucket, status, points, created_at
         FROM krik.predictions
         WHERE user_id = $1 AND match_id = $2
         ORDER BY loop_no DESC, innings DESC, over DESC
         LIMIT 50`,
        [req.userId, matchId]
      );

      const totalRes = await pool.query<{ total_points: number }>(
        `SELECT COALESCE(SUM(points), 0)::int AS total_points
         FROM krik.predictions
         WHERE user_id = $1 AND match_id = $2 AND status = 'settled'`,
        [req.userId, matchId]
      );

      res.status(200).json({
        totalPoints: totalRes.rows[0]?.total_points ?? 0,
        predictions: predRes.rows.map((r) => ({
          id: Number(r.id),
          loopNo: r.loop_no,
          innings: r.innings,
          over: r.over,
          bucket: r.bucket,
          status: r.status,
          points: r.points,
          createdAt: r.created_at.toISOString()
        }))
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
