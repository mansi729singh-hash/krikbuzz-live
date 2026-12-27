import { Router } from 'express';
import type pg from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { ModerationService } from '../ai/moderation.js';
import { createRequireAuth } from '../auth/routes.js';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';
import type { WsHub } from '../realtime/hub.js';

const chatBodySchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty').max(280, 'Message cannot exceed 280 characters')
});

const WINDOW_MS = 10000;
const MAX_MESSAGES_PER_WINDOW = 5;

export function createChatRouter(opts: {
  pool: pg.Pool;
  config: AppConfig;
  hub: WsHub;
  moderation: ModerationService;
  logger: Logger;
}): Router {
  const { pool, config, hub, moderation, logger } = opts;
  const router = Router({ mergeParams: true });
  const requireAuth = createRequireAuth(config);

  // Per-user sliding window of timestamps (in-memory, counted BEFORE any await)
  const userWindows = new Map<string, number[]>();

  function checkAndRecordAttempt(userId: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - WINDOW_MS;
    const timestamps = (userWindows.get(userId) ?? []).filter((t) => t > cutoff);

    if (timestamps.length >= MAX_MESSAGES_PER_WINDOW) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(1000, oldest + WINDOW_MS - now);
      userWindows.set(userId, timestamps);
      return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) };
    }

    timestamps.push(now);
    userWindows.set(userId, timestamps);
    return { allowed: true, retryAfterSec: 0 };
  }

  router.get('/:id/chat', async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const exists = await pool.query('SELECT 1 FROM krik.matches WHERE id = $1', [matchId]);
      if (exists.rowCount === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      const msgRes = await pool.query<{
        id: string;
        user_id: string;
        name: string;
        text: string;
        moderation: string;
        created_at: Date;
      }>(
        `SELECT c.id, c.user_id, u.name, c.text, c.moderation, c.created_at
         FROM krik.chat_messages c
         JOIN krik.users u ON u.id = c.user_id
         WHERE c.match_id = $1
         ORDER BY c.id DESC
         LIMIT 50`,
        [matchId]
      );

      const messages = msgRes.rows.reverse().map((r) => ({
        id: Number(r.id),
        matchId,
        userId: r.user_id,
        name: r.name,
        text: r.text,
        moderation: r.moderation,
        createdAt: r.created_at.toISOString()
      }));

      res.status(200).json({ messages });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const parsed = chatBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid message');
      }

      const userId = req.userId!;
      // Count attempt BEFORE any await (blocked messages count toward rate limit)
      const rate = checkAndRecordAttempt(userId);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: `Too many messages. Please wait ${rate.retryAfterSec}s.`
          }
        });
        return;
      }

      const exists = await pool.query('SELECT 1 FROM krik.matches WHERE id = $1', [matchId]);
      if (exists.rowCount === 0) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      const verdict = await moderation.moderate(parsed.data.text);
      if (!verdict.allowed) {
        logger.info({ matchId, category: verdict.category, source: verdict.source }, 'Chat message blocked');
        throw new AppError(422, 'MESSAGE_BLOCKED', 'Message was blocked by moderation');
      }

      const insertRes = await pool.query<{ id: string; created_at: Date }>(
        `INSERT INTO krik.chat_messages (match_id, user_id, text, moderation)
         VALUES ($1, $2, $3, $4)
         RETURNING id, created_at`,
        [matchId, userId, parsed.data.text, verdict.source]
      );

      const userRes = await pool.query<{ name: string }>(
        'SELECT name FROM krik.users WHERE id = $1',
        [userId]
      );

      const message = {
        id: Number(insertRes.rows[0].id),
        matchId,
        userId,
        name: userRes.rows[0]?.name ?? 'Fan',
        text: parsed.data.text,
        moderation: verdict.source,
        createdAt: insertRes.rows[0].created_at.toISOString()
      };

      hub.broadcastJson(matchId, JSON.stringify({ type: 'chat', ...message }));
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
