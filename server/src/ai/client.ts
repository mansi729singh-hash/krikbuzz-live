import type pg from 'pg';
import type { Logger } from 'pino';
import type { AppConfig } from '../config.js';

export type AiPurpose = 'commentary' | 'ask' | 'moderation' | 'summary';
export type AiProviderName = 'gemini' | 'groq';

export interface AiCompletionRequest {
  purpose: AiPurpose;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs: number;
  maxTokens?: number;
}

export interface AiCompletionResponse {
  content: string;
  provider: AiProviderName;
  model: string;
}

export type AiTransportFn = (opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs: number;
  maxTokens: number;
}) => Promise<{ status: number; content: string | null }>;

export async function defaultFetchTransport(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  timeoutMs: number;
  maxTokens: number;
}): Promise<{ status: number; content: string | null }> {
  const endpoint = opts.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${opts.apiKey}`
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: opts.maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: opts.systemPrompt },
          { role: 'user', content: opts.userPrompt }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      return { status: res.status, content: null };
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? null;
    return { status: res.status, content };
  } finally {
    clearTimeout(timer);
  }
}

export class AiClient {
  private readonly pool: pg.Pool;
  private readonly config: AppConfig;
  private readonly logger: Logger;
  private readonly transport: AiTransportFn;
  private readonly cooldownUntil = new Map<AiProviderName, number>();

  constructor(opts: {
    pool: pg.Pool;
    config: AppConfig;
    logger: Logger;
    transport?: AiTransportFn;
  }) {
    this.pool = opts.pool;
    this.config = opts.config;
    this.logger = opts.logger;
    this.transport = opts.transport ?? defaultFetchTransport;
  }

  private getDailyLimit(provider: AiProviderName, purpose: AiPurpose): number {
    if (provider === 'groq') {
      return this.config.GROQ_DAILY_LIMIT;
    }
    switch (purpose) {
      case 'commentary':
        return this.config.GEMINI_DAILY_LIMIT_COMMENTARY;
      case 'ask':
        return this.config.GEMINI_DAILY_LIMIT_ASK;
      case 'moderation':
        return this.config.GEMINI_DAILY_LIMIT_MODERATION;
      case 'summary':
        return this.config.GEMINI_DAILY_LIMIT_SUMMARY;
    }
  }

  private async tryConsumeBudget(provider: AiProviderName, purpose: AiPurpose): Promise<boolean> {
    const limit = this.getDailyLimit(provider, purpose);
    if (limit <= 0) return false;

    // Atomic upsert+increment in DB so restarts do not reset daily budget
    const res = await this.pool.query<{ calls: number }>(
      `INSERT INTO krik.ai_usage (day, provider, purpose, calls)
       VALUES (CURRENT_DATE, $1, $2, 1)
       ON CONFLICT (day, provider, purpose) DO UPDATE
         SET calls = krik.ai_usage.calls + 1
         WHERE krik.ai_usage.calls < $3
       RETURNING calls`,
      [provider, purpose, limit]
    );
    return (res.rowCount ?? 0) > 0;
  }

  private isInCooldown(provider: AiProviderName): boolean {
    const until = this.cooldownUntil.get(provider) ?? 0;
    return Date.now() < until;
  }

  private setCooldown(provider: AiProviderName, ms = 60000): void {
    this.cooldownUntil.set(provider, Date.now() + ms);
  }

  async completeJson(req: AiCompletionRequest): Promise<AiCompletionResponse | null> {
    const providers: Array<{
      name: AiProviderName;
      apiKey: string | undefined;
      baseUrl: string;
      model: string;
    }> = [
      {
        name: 'gemini',
        apiKey: this.config.GEMINI_API_KEY,
        baseUrl: this.config.GEMINI_BASE_URL,
        model: this.config.GEMINI_MODEL
      },
      {
        name: 'groq',
        apiKey: this.config.GROQ_API_KEY,
        baseUrl: this.config.GROQ_BASE_URL,
        model: this.config.GROQ_MODEL
      }
    ];

    for (const p of providers) {
      if (!p.apiKey || p.apiKey.trim().length === 0) {
        continue;
      }
      if (this.isInCooldown(p.name)) {
        continue;
      }

      const allowed = await this.tryConsumeBudget(p.name, req.purpose);
      if (!allowed) {
        continue;
      }

      try {
        const res = await this.transport({
          baseUrl: p.baseUrl,
          apiKey: p.apiKey,
          model: p.model,
          systemPrompt: req.systemPrompt,
          userPrompt: req.userPrompt,
          timeoutMs: req.timeoutMs,
          maxTokens: req.maxTokens ?? 400
        });

        if (res.status === 429) {
          this.logger.warn({ provider: p.name, purpose: req.purpose }, 'AI provider 429; entering cooldown');
          this.setCooldown(p.name, 60000);
          continue;
        }

        if (res.status < 200 || res.status >= 300 || !res.content) {
          this.logger.warn({ provider: p.name, status: res.status }, 'AI provider non-OK response');
          this.setCooldown(p.name, 15000);
          continue;
        }

        return {
          content: res.content,
          provider: p.name,
          model: p.model
        };
      } catch (err) {
        this.logger.warn({ err, provider: p.name }, 'AI provider request failed or timed out');
        this.setCooldown(p.name, 15000);
      }
    }

    return null;
  }
}
