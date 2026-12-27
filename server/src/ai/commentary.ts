import type pg from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { WsHub } from '../realtime/hub.js';
import type { AppliedBall } from '../sim/engine.js';
import type { AiClient } from './client.js';

const batchCommentarySchema = z.object({
  lines: z.array(
    z.object({
      key: z.string(),
      text: z.string()
    })
  )
});

export function buildCommentaryKey(ball: {
  striker: string;
  bowler: string;
  runsBat: number;
  extraType: string | null;
  extraRuns: number;
  wicket: string | null;
}): string {
  let outcome = `${ball.runsBat}`;
  if (ball.wicket) {
    outcome = `wicket:${ball.wicket}`;
  } else if (ball.extraType) {
    outcome = `${ball.extraType}:${ball.extraRuns}+${ball.runsBat}`;
  } else if (ball.runsBat === 4) {
    outcome = 'four';
  } else if (ball.runsBat === 6) {
    outcome = 'six';
  } else if (ball.runsBat === 0) {
    outcome = 'dot';
  }
  return `${ball.striker}|${ball.bowler}|${outcome}`;
}

export function buildTemplateCommentary(ball: {
  striker: string;
  bowler: string;
  runsBat: number;
  extraType: string | null;
  wicket: string | null;
}): string {
  if (ball.wicket === 'run_out') {
    return `Direct hit! ${ball.striker} is run out after sharp fielding.`;
  }
  if (ball.wicket) {
    return `Wicket! ${ball.bowler} strikes, ${ball.striker} has to depart (${ball.wicket}).`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${ball.bowler}, extra run added to the total.`;
  }
  if (ball.extraType === 'no_ball') {
    return `No-ball by ${ball.bowler}! Free hit coming up after ${ball.striker} takes what's on offer.`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'leg_bye') {
    return `${ball.striker} sneaks through for extras off ${ball.bowler}.`;
  }
  if (ball.runsBat === 6) {
    return `Maximum! ${ball.striker} launches ${ball.bowler} high over the ropes!`;
  }
  if (ball.runsBat === 4) {
    return `Four runs! ${ball.striker} threads the gap off ${ball.bowler}.`;
  }
  if (ball.runsBat === 0) {
    return `Dot ball. ${ball.bowler} keeps ${ball.striker} quiet.`;
  }
  return `${ball.striker} works ${ball.bowler} away for quick running.`;
}

export function validateCommentaryLine(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 160) return false;
  // AI commentary must never contain digits
  if (/\d/.test(trimmed)) return false;
  return true;
}

export class CommentaryService {
  private readonly pool: pg.Pool;
  private readonly aiClient: AiClient;
  private readonly hub: WsHub;
  private readonly logger: Logger;
  private readonly memoryCache = new Map<string, string>();
  private readonly pendingKeys = new Map<
    string,
    { striker: string; bowler: string; outcome: string }
  >();
  private flushing = false;

  constructor(opts: {
    pool: pg.Pool;
    aiClient: AiClient;
    hub: WsHub;
    logger: Logger;
  }) {
    this.pool = opts.pool;
    this.aiClient = opts.aiClient;
    this.hub = opts.hub;
    this.logger = opts.logger;
  }

  async warmFromDb(): Promise<void> {
    const res = await this.pool.query<{ key: string; text: string }>(
      'SELECT key, text FROM krik.commentary_cache WHERE variant = 1 LIMIT 2000'
    );
    for (const row of res.rows) {
      this.memoryCache.set(row.key, row.text);
    }
  }

  getCachedOrTemplate(ball: {
    striker: string;
    bowler: string;
    runsBat: number;
    extraType: string | null;
    extraRuns: number;
    wicket: string | null;
  }): { text: string; source: 'ai' | 'template' } {
    const key = buildCommentaryKey(ball);
    const cached = this.memoryCache.get(key);
    if (cached) {
      return { text: cached, source: 'ai' };
    }
    return { text: buildTemplateCommentary(ball), source: 'template' };
  }

  async handleCommittedBall(matchId: string, ball: AppliedBall): Promise<void> {
    const key = buildCommentaryKey(ball);
    let text = this.memoryCache.get(key);
    let source: 'ai' | 'template' = 'ai';

    if (!text) {
      const dbRes = await this.pool.query<{ text: string }>(
        'SELECT text FROM krik.commentary_cache WHERE key = $1 AND variant = 1',
        [key]
      );
      if ((dbRes.rowCount ?? 0) > 0) {
        text = dbRes.rows[0].text;
        this.memoryCache.set(key, text);
      } else {
        text = buildTemplateCommentary(ball);
        source = 'template';
        this.queueKeyForBatch(key, ball);
      }
    }

    this.hub.broadcastJson(
      matchId,
      JSON.stringify({
        type: 'commentary',
        matchId,
        seq: ball.seq,
        text,
        source
      })
    );
  }

  private queueKeyForBatch(
    key: string,
    ball: { striker: string; bowler: string; runsBat: number; extraType: string | null; wicket: string | null }
  ): void {
    if (this.pendingKeys.has(key) || this.memoryCache.has(key)) return;
    const outcome = key.split('|')[2] ?? String(ball.runsBat);
    this.pendingKeys.set(key, { striker: ball.striker, bowler: ball.bowler, outcome });

    if (this.pendingKeys.size >= 10 && !this.flushing) {
      void this.flushBatch();
    }
  }

  async flushBatch(): Promise<void> {
    if (this.flushing || this.pendingKeys.size === 0) return;
    this.flushing = true;

    try {
      const batchEntries = Array.from(this.pendingKeys.entries()).slice(0, 25);
      for (const [k] of batchEntries) {
        this.pendingKeys.delete(k);
      }

      const items = batchEntries.map(([key, info]) => ({ key, ...info }));
      const aiRes = await this.aiClient.completeJson({
        purpose: 'commentary',
        timeoutMs: 6000,
        maxTokens: 1200,
        systemPrompt:
          'You write crisp one-line cricket commentary. ' +
          'NEVER include any digits (0-9) or numbers in your lines. Max 140 characters per line. ' +
          'Use only the striker and bowler names provided. ' +
          'Return JSON: {"lines": [{"key": "...", "text": "..."}]}.',
        userPrompt: JSON.stringify({ items })
      });

      if (!aiRes) return;

      const parsed = batchCommentarySchema.safeParse(JSON.parse(aiRes.content));
      if (!parsed.success) return;

      const allowedKeys = new Set(batchEntries.map(([k]) => k));
      for (const line of parsed.data.lines) {
        if (!allowedKeys.has(line.key)) continue;
        if (!validateCommentaryLine(line.text)) continue;

        const cleanText = line.text.trim();
        this.memoryCache.set(line.key, cleanText);
        await this.pool.query(
          `INSERT INTO krik.commentary_cache (key, variant, text, model)
           VALUES ($1, 1, $2, $3)
           ON CONFLICT (key, variant) DO NOTHING`,
          [line.key, cleanText, `${aiRes.provider}:${aiRes.model}`]
        );
      }
    } catch (err) {
      this.logger.warn({ err }, 'Commentary batch flush failed; template fallback remains active');
    } finally {
      this.flushing = false;
    }
  }
}
