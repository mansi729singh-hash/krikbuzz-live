import { z } from 'zod';
import type { AiClient } from './client.js';

export interface ModerationVerdict {
  allowed: boolean;
  source: 'local' | 'ai' | 'cache';
  category?: string;
}

const llmModerationSchema = z.object({
  allowed: z.boolean(),
  category: z.string().optional()
});

// English, Hindi (transliterated + Devanagari), and Hinglish abusive terms
const BLOCKED_TERMS = [
  'fuck',
  'fucker',
  'fucking',
  'shit',
  'bitch',
  'asshole',
  'bastard',
  'cunt',
  'slut',
  'whore',
  'nigger',
  'faggot',
  'retard',
  'madarchod',
  'behenchod',
  'bhenchod',
  'bhosdike',
  'bhosdi',
  'chutiya',
  'chutiye',
  'gaandu',
  'gandu',
  'harami',
  'kamina',
  'kamine',
  'randi',
  'launda',
  'lund',
  'chut',
  'maachod',
  'tatti',
  'मादरचोद',
  'बहनचोद',
  'भोसड़ीके',
  'चूतिया',
  'गांडू',
  'हरामी',
  'रंडी'
];

// Legitimate cricket phrases / names that must never be false-positived
const SAFE_CRICKET_ALLOWLIST = [
  'dickson',
  'killer shot',
  'killed it',
  'smashed him',
  'smashed it',
  'massacre',
  'murdered that',
  'beaten'
];

const LEET_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i'
};

export function normalizeForModeration(input: string): {
  wordTokens: string[];
  collapsed: string;
} {
  // NFKC + strip combining diacritics + lowercase
  let text = input
    .normalize('NFKC')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Remove safe cricket phrases before aggressive de-spacing checks
  for (const safe of SAFE_CRICKET_ALLOWLIST) {
    text = text.replaceAll(safe, ' ');
  }

  // Map leetspeak
  let mapped = '';
  for (const ch of text) {
    mapped += LEET_MAP[ch] ?? ch;
  }

  // Collapse 3+ repeated characters to 1 (e.g. fuuuck -> fuck, chuuutiya -> chutiya)
  const deduped = mapped.replace(/([a-z\u0900-\u097f])\1{1,}/g, '$1');

  const wordTokens = deduped
    .split(/[^a-z0-9\u0900-\u097f]+/)
    .filter((t) => t.length > 0);

  // Also check space/punctuation-stripped string for spaced evasion like "f u c k" or "b e h e n c h o d"
  const collapsed = deduped.replace(/[^a-z0-9\u0900-\u097f]/g, '');

  return { wordTokens, collapsed };
}

export function checkLocalModeration(text: string): { blocked: boolean; category?: string } {
  const { wordTokens, collapsed } = normalizeForModeration(text);

  for (const term of BLOCKED_TERMS) {
    // Also collapse repeated chars in term for fair comparison
    const normTerm = term.replace(/([a-z\u0900-\u097f])\1{1,}/g, '$1');
    if (wordTokens.includes(normTerm) || wordTokens.includes(term)) {
      return { blocked: true, category: 'abuse_local_token' };
    }
    if (normTerm.length >= 4 && collapsed.includes(normTerm)) {
      return { blocked: true, category: 'abuse_local_collapsed' };
    }
  }

  return { blocked: false };
}

export class ModerationService {
  private readonly aiClient: AiClient;
  private readonly cache = new Map<string, { allowed: boolean; category?: string }>();

  constructor(aiClient: AiClient) {
    this.aiClient = aiClient;
  }

  async moderate(text: string): Promise<ModerationVerdict> {
    const local = checkLocalModeration(text);
    if (local.blocked) {
      return { allowed: false, source: 'local', category: local.category };
    }

    const cacheKey = text.trim().toLowerCase();
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return { allowed: cached.allowed, source: 'cache', category: cached.category };
    }

    const aiRes = await this.aiClient.completeJson({
      purpose: 'moderation',
      timeoutMs: 2500,
      maxTokens: 80,
      systemPrompt:
        'You are a cricket match chat moderator for English, Hindi, and Hinglish. ' +
        'Allow normal cricket banter ("killer shot", "smashed him", player names). ' +
        'Block hate speech, slurs, severe profanity, threats, and spam. ' +
        'Reply strictly with JSON: {"allowed": boolean, "category": string}.',
      userPrompt: `Message: ${JSON.stringify(text)}`
    });

    if (!aiRes) {
      return { allowed: true, source: 'local' };
    }

    try {
      const parsed = llmModerationSchema.safeParse(JSON.parse(aiRes.content));
      if (!parsed.success) {
        return { allowed: true, source: 'local' };
      }
      this.cache.set(cacheKey, parsed.data);
      if (this.cache.size > 1000) {
        const firstKey = this.cache.keys().next().value;
        if (firstKey) this.cache.delete(firstKey);
      }
      return {
        allowed: parsed.data.allowed,
        source: 'ai',
        category: parsed.data.category
      };
    } catch {
      return { allowed: true, source: 'local' };
    }
  }
}
