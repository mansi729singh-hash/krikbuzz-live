import { Router } from 'express';
import type pg from 'pg';
import { verifyAuthToken } from '../auth/service.js';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';
import { getLeaderboard } from '../predictions/service.js';

export function createLeaderboardRouter(pool: pg.Pool, config: AppConfig): Router {
  const router = Router({ mergeParams: true });

  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const matchRes = await pool.query('SELECT 1 FROM krik.matches WHERE id = $1', [matchId]);
      if (matchRes.rowCount === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      const entries = await getLeaderboard(pool, matchId, 50);

      let currentUserId: string | null = null;
      const auth = req.headers.authorization;
      if (auth?.startsWith('Bearer ')) {
        try {
          currentUserId = verifyAuthToken(auth.slice(7).trim(), config.JWT_SECRET).sub;
        } catch {
          currentUserId = null;
        }
      }

      res.status(200).json({
        leaderboard: entries.map((e) => ({
          rank: e.rank,
          name: e.name,
          points: e.points,
          predictions: e.predictions,
          isMe: currentUserId !== null && e.userId === currentUserId
        }))
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
