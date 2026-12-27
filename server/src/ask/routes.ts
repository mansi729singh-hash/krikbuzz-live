import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { AskService } from '../ai/ask.js';
import { verifyAuthToken } from '../auth/service.js';
import type { AppConfig } from '../config.js';
import { AppError } from '../lib/errors.js';
import type { MatchSimulator } from '../sim/runner.js';

const askBodySchema = z.object({
  question: z.string().trim().min(1, 'Question cannot be empty').max(200, 'Question cannot exceed 200 characters')
});

export function createAskRouter(opts: {
  config: AppConfig;
  simulators: Map<string, MatchSimulator>;
  askService: AskService;
}): Router {
  const { config, simulators, askService } = opts;
  const router = Router({ mergeParams: true });

  const askLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const auth = req.headers.authorization;
      if (auth?.startsWith('Bearer ')) {
        try {
          const payload = verifyAuthToken(auth.slice(7).trim(), config.JWT_SECRET);
          return `user:${payload.sub}`;
        } catch {
          // Fall back to IP
        }
      }
      return `ip:${req.ip}`;
    },
    handler: (_req, res) => {
      res.status(429).json({
        error: { code: 'RATE_LIMITED', message: 'Too many questions, please try again in a minute' }
      });
    }
  });

  router.post('/:id/ask', askLimiter, async (req, res, next) => {
    try {
      const matchId = String(req.params.id);
      const sim = simulators.get(matchId);
      if (!sim) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      }

      const parsed = askBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid question');
      }

      const result = await askService.answerQuestion(parsed.data.question, sim.getState());
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
