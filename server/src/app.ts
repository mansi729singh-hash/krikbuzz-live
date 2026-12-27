import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type pg from 'pg';
import type { Logger } from 'pino';
import type { AppConfig } from './config.js';
import type { AskService } from './ai/ask.js';
import type { CommentaryService } from './ai/commentary.js';
import type { ModerationService } from './ai/moderation.js';
import { createAskRouter } from './ask/routes.js';
import { createAuthRouter } from './auth/routes.js';
import { createChatRouter } from './chat/routes.js';
import { createLeaderboardRouter } from './leaderboard/routes.js';
import { AppError } from './lib/errors.js';
import { createMatchesRouter } from './matches/routes.js';
import { createPredictionsRouter } from './predictions/routes.js';
import type { WsHub } from './realtime/hub.js';
import type { MatchSimulator } from './sim/runner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(opts: {
  pool: pg.Pool;
  config: AppConfig;
  logger: Logger;
  simulators: Map<string, MatchSimulator>;
  hub: WsHub;
  moderation: ModerationService;
  commentary: CommentaryService;
  askService: AskService;
}): express.Express {
  const { pool, config, logger, simulators, hub, moderation, commentary, askService } = opts;
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '64kb' }));

  // Request ID & structured request logging
  app.use((req: Request, res: Response, next: NextFunction) => {
    const reqId = req.header('x-request-id') || crypto.randomUUID();
    res.setHeader('X-Request-Id', reqId);
    const start = Date.now();
    res.on('finish', () => {
      logger.info(
        {
          reqId,
          method: req.method,
          path: req.originalUrl,
          statusCode: res.statusCode,
          durationMs: Date.now() - start
        },
        'http_request'
      );
    });
    next();
  });

  app.get('/api/health', async (_req, res, next) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).json({
        status: 'ok',
        time: new Date().toISOString()
      });
    } catch (err) {
      next(err);
    }
  });

  app.use('/api/auth', createAuthRouter(pool, config));
  app.use('/api/matches', createMatchesRouter(pool, config, simulators, commentary));
  app.use('/api/matches', createPredictionsRouter(pool, config));
  app.use('/api/matches', createLeaderboardRouter(pool, config));
  app.use('/api/matches', createChatRouter({ pool, config, hub, moderation, logger }));
  app.use('/api/matches', createAskRouter({ config, simulators, askService }));

  // JSON 404 for unknown /api/* routes
  app.use('/api/*', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'API route not found'
      }
    });
  });

  // Serve built React SPA if web/dist exists
  const webDistDir = path.resolve(__dirname, '../../web/dist');
  const indexHtmlPath = path.join(webDistDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(webDistDir));
    app.get('*', (_req, res) => {
      res.sendFile(indexHtmlPath);
    });
  } else {
    app.get('*', (_req, res) => {
      res.status(200).json({
        name: 'Krikbuzz Live API',
        status: 'ok',
        note: 'Frontend bundle not built yet; run npm run build.'
      });
    });
  }

  // Central error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: { code: err.code, message: err.message }
      });
      return;
    }
    const syntaxErr = err as { type?: string; status?: number };
    if (syntaxErr?.type === 'entity.parse.failed') {
      res.status(400).json({
        error: { code: 'INVALID_JSON', message: 'Malformed JSON request body' }
      });
      return;
    }
    logger.error({ err }, 'Unhandled error');
    res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error' }
    });
  });

  return app;
}
