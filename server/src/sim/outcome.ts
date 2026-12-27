export type ExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye' | null;
export type WicketType = 'bowled' | 'caught' | 'lbw' | 'run_out' | 'stumped' | null;

export interface DeliveryOutcome {
  runsBat: number;
  extraType: ExtraType;
  extraRuns: number;
  wicketType: WicketType;
  runOutEnd?: 'striker' | 'non_striker';
}

// FNV-1a + Mulberry32 deterministic PRNG from (seed, ballIndex)
function hashSeedBall(seed: string, ballIndex: number): number {
  let h = 2166136261 >>> 0;
  const input = `${seed}:${ballIndex}`;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let t = (h + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * Deterministic outcome generator f(seed, ballIndex).
 * Weighted for realistic T10 totals (~80 to 140 runs in 10 overs).
 */
export function generateOutcome(seed: string, ballIndex: number): DeliveryOutcome {
  const r = hashSeedBall(seed, ballIndex);

  // Cumulative probability table summing to 1.00
  if (r < 0.25) return { runsBat: 0, extraType: null, extraRuns: 0, wicketType: null }; // 25% dot
  if (r < 0.54) return { runsBat: 1, extraType: null, extraRuns: 0, wicketType: null }; // 29% single
  if (r < 0.65) return { runsBat: 2, extraType: null, extraRuns: 0, wicketType: null }; // 11% double
  if (r < 0.67) return { runsBat: 3, extraType: null, extraRuns: 0, wicketType: null }; // 2% triple
  if (r < 0.80) return { runsBat: 4, extraType: null, extraRuns: 0, wicketType: null }; // 13% four
  if (r < 0.88) return { runsBat: 6, extraType: null, extraRuns: 0, wicketType: null }; // 8% six
  if (r < 0.91) return { runsBat: 0, extraType: 'wide', extraRuns: 1, wicketType: null }; // 3% wide
  if (r < 0.925) return { runsBat: 1, extraType: 'no_ball', extraRuns: 1, wicketType: null }; // 1.5% no-ball + 1
  if (r < 0.935) return { runsBat: 0, extraType: 'bye', extraRuns: 1, wicketType: null }; // 1% bye
  if (r < 0.945) return { runsBat: 0, extraType: 'leg_bye', extraRuns: 1, wicketType: null }; // 1% leg bye
  if (r < 0.965) return { runsBat: 0, extraType: null, extraRuns: 0, wicketType: 'caught' }; // 2% caught
  if (r < 0.98) return { runsBat: 0, extraType: null, extraRuns: 0, wicketType: 'bowled' }; // 1.5% bowled
  if (r < 0.99) return { runsBat: 0, extraType: null, extraRuns: 0, wicketType: 'lbw' }; // 1% lbw
  return {
    runsBat: 0,
    extraType: null,
    extraRuns: 0,
    wicketType: 'run_out',
    runOutEnd: 'striker'
  }; // 1% run out
}
