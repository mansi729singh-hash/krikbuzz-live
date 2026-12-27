import { describe, expect, it } from 'vitest';
import { applyDelivery, createInitialMatchState } from '../src/sim/engine.js';
import { generateOutcome, type DeliveryOutcome } from '../src/sim/outcome.js';
import type { TeamDefinition } from '../src/sim/teams.js';

const GOLDEN_TEAM_A: TeamDefinition = {
  code: 'TA',
  name: 'Team A',
  players: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11'],
  bowlerIndices: [5, 6, 7, 8, 9, 10]
};

const GOLDEN_TEAM_B: TeamDefinition = {
  code: 'TB',
  name: 'Team B',
  players: ['X1', 'X2', 'X3', 'X4', 'X5', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6'],
  bowlerIndices: [5, 6, 7, 8, 9, 10]
};

describe('Cricket Scoring Engine', () => {
  it('T1: matches the exact golden vector from roadmap section 11', () => {
    let state = createInitialMatchState('golden', 1, GOLDEN_TEAM_A, GOLDEN_TEAM_B, 10);

    const deliveries: DeliveryOutcome[] = [
      { runsBat: 1, extraType: null, extraRuns: 0, wicketType: null }, // 1: 1 run
      { runsBat: 0, extraType: 'wide', extraRuns: 1, wicketType: null }, // 2: wide
      { runsBat: 4, extraType: null, extraRuns: 0, wicketType: null }, // 3: 4 runs
      { runsBat: 2, extraType: 'no_ball', extraRuns: 1, wicketType: null }, // 4: no-ball, 2 off bat
      { runsBat: 0, extraType: 'bye', extraRuns: 1, wicketType: null }, // 5: 1 bye
      { runsBat: 0, extraType: null, extraRuns: 0, wicketType: 'caught' }, // 6: caught
      { runsBat: 0, extraType: null, extraRuns: 0, wicketType: null }, // 7: dot
      { runsBat: 6, extraType: null, extraRuns: 0, wicketType: null }, // 8: 6 runs
      { runsBat: 0, extraType: 'leg_bye', extraRuns: 2, wicketType: null }, // 9: 2 leg byes
      { runsBat: 0, extraType: null, extraRuns: 0, wicketType: 'run_out', runOutEnd: 'striker' }, // 10: run out
      { runsBat: 3, extraType: null, extraRuns: 0, wicketType: null }, // 11: 3 runs
      { runsBat: 1, extraType: null, extraRuns: 0, wicketType: null } // 12: 1 run
    ];

    let lastBall;
    for (let i = 0; i < deliveries.length; i++) {
      const res = applyDelivery(state, i + 1, deliveries[i]);
      state = res.state;
      lastBall = res.ball;
    }

    const inn = state.innings1;
    expect(inn.runs).toBe(22);
    expect(inn.wickets).toBe(2);
    expect(inn.legalBalls).toBe(10);
    expect(lastBall?.scoreAfter).toEqual({
      runs: 22,
      wickets: 2,
      overs: '1.4',
      runRate: 13.2
    });

    // Over totals
    expect(inn.overRuns[0]).toBe(16);
    expect(inn.overRuns[1]).toBe(6);

    // Batting stats
    expect(inn.batters['A1']).toMatchObject({ runs: 1, balls: 2, out: true });
    expect(inn.batters['A2']).toMatchObject({ runs: 6, balls: 5, out: true });
    expect(inn.batters['A3']).toMatchObject({ runs: 7, balls: 3, out: false });
    expect(inn.batters['A4']).toMatchObject({ runs: 3, balls: 1, out: false });

    // Extras
    expect(inn.extras).toEqual({
      wide: 1,
      noBall: 1,
      bye: 1,
      legBye: 2,
      total: 5
    });

    // Bowling stats
    expect(inn.bowlers['B1']).toMatchObject({ overs: '1.0', runs: 15, wickets: 1 });
    expect(inn.bowlers['B2']).toMatchObject({ overs: '0.4', runs: 4, wickets: 0 });

    // Crease positions
    expect(inn.striker).toBe('A4');
    expect(inn.nonStriker).toBe('A3');
  });

  it('T2: simulates 500 matches with valid invariants and deterministic seeding', () => {
    for (let m = 0; m < 500; m++) {
      const seed = `seed-match-${m}`;
      let state = createInitialMatchState('sim', m + 1, GOLDEN_TEAM_A, GOLDEN_TEAM_B, 10);
      let ballIdx = 0;
      let seq = 0;
      let prevBowlerInn1: string | null = null;
      let prevOverInn1 = 1;

      while (!state.matchCompleted) {
        seq += 1;
        const outcome = generateOutcome(seed, ballIdx++);
        const res = applyDelivery(state, seq, outcome);
        state = res.state;

        if (res.ball.innings === 1) {
          if (res.ball.over > prevOverInn1) {
            expect(res.ball.bowler).not.toBe(prevBowlerInn1);
            prevOverInn1 = res.ball.over;
          }
          if (res.ball.overCompleted) {
            prevBowlerInn1 = res.ball.bowler;
          }
        }
        if (seq > 400) {
          throw new Error(`Match ${m} exceeded 400 balls without completing`);
        }
      }

      for (const inn of [state.innings1, state.innings2!]) {
        expect(inn).toBeTruthy();
        const batterRuns = Object.values(inn.batters).reduce((sum, b) => sum + b.runs, 0);
        expect(batterRuns + inn.extras.total).toBe(inn.runs);
        expect(inn.wickets).toBeGreaterThanOrEqual(0);
        expect(inn.wickets).toBeLessThanOrEqual(10);
        expect(inn.legalBalls).toBeGreaterThanOrEqual(0);
        expect(inn.legalBalls).toBeLessThanOrEqual(60);

        for (const bowler of Object.values(inn.bowlers)) {
          expect(bowler.legalBalls).toBeLessThanOrEqual(12); // max 2 overs in T10
        }

        const expectedRr = inn.legalBalls === 0 ? 0 : Number(((inn.runs * 6) / inn.legalBalls).toFixed(2));
        expect(expectedRr).toBeGreaterThanOrEqual(0);
      }

      // Verify determinism on first 10 matches
      if (m < 10) {
        let replay = createInitialMatchState('sim', m + 1, GOLDEN_TEAM_A, GOLDEN_TEAM_B, 10);
        for (let i = 0; i < ballIdx; i++) {
          replay = applyDelivery(replay, i + 1, generateOutcome(seed, i)).state;
        }
        expect(replay.innings1.runs).toBe(state.innings1.runs);
        expect(replay.innings2?.runs).toBe(state.innings2?.runs);
      }
    }
  });
});
