import type { DeliveryOutcome, ExtraType, WicketType } from './outcome.js';
import type { TeamDefinition } from './teams.js';

export interface BatterStat {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlerStat {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
}

export interface FallOfWicket {
  wicket: number;
  score: number;
  overText: string;
  batter: string;
}

export interface InningsState {
  inningsNumber: 1 | 2;
  battingTeamCode: string;
  battingTeamName: string;
  bowlingTeamCode: string;
  bowlingTeamName: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overRuns: number[]; // index 0 = over 1 runs, etc.
  extras: {
    wide: number;
    noBall: number;
    bye: number;
    legBye: number;
    total: number;
  };
  batters: Record<string, BatterStat>;
  battingOrder: string[];
  bowlers: Record<string, BowlerStat>;
  bowlingOrder: string[];
  striker: string;
  nonStriker: string;
  nextBatterIndex: number;
  currentBowler: string;
  lastBowler: string | null;
  fallOfWickets: FallOfWicket[];
  completed: boolean;
}

export interface ScoreSummary {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
}

export interface MatchState {
  matchId: string;
  loopNo: number;
  oversPerInnings: number;
  teamA: TeamDefinition;
  teamB: TeamDefinition;
  currentInnings: 1 | 2;
  innings1: InningsState;
  innings2: InningsState | null;
  target: number | null;
  matchCompleted: boolean;
  resultText: string | null;
}

export interface AppliedBall {
  seq: number;
  loopNo: number;
  innings: 1 | 2;
  over: number;
  legalBall: number;
  overText: string;
  striker: string;
  nonStriker: string;
  bowler: string;
  runsBat: number;
  extraType: ExtraType;
  extraRuns: number;
  totalRuns: number;
  wicket: WicketType;
  playerOut: string | null;
  isLegal: boolean;
  scoreAfter: ScoreSummary;
  overCompleted: boolean;
  inningsCompleted: boolean;
  matchCompleted: boolean;
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

function createInningsState(
  inningsNumber: 1 | 2,
  battingTeam: TeamDefinition,
  bowlingTeam: TeamDefinition
): InningsState {
  const striker = battingTeam.players[0];
  const nonStriker = battingTeam.players[1];
  const firstBowler = bowlingTeam.players[bowlingTeam.bowlerIndices[0]];

  const batters: Record<string, BatterStat> = {};
  for (const p of battingTeam.players) {
    batters[p] = {
      name: p,
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      out: false,
      dismissal: null
    };
  }

  const bowlers: Record<string, BowlerStat> = {};
  for (const idx of bowlingTeam.bowlerIndices) {
    const bName = bowlingTeam.players[idx];
    bowlers[bName] = {
      name: bName,
      legalBalls: 0,
      overs: '0.0',
      runs: 0,
      wickets: 0
    };
  }

  return {
    inningsNumber,
    battingTeamCode: battingTeam.code,
    battingTeamName: battingTeam.name,
    bowlingTeamCode: bowlingTeam.code,
    bowlingTeamName: bowlingTeam.name,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overRuns: [],
    extras: {
      wide: 0,
      noBall: 0,
      bye: 0,
      legBye: 0,
      total: 0
    },
    batters,
    battingOrder: [striker, nonStriker],
    bowlers,
    bowlingOrder: [firstBowler],
    striker,
    nonStriker,
    nextBatterIndex: 2,
    currentBowler: firstBowler,
    lastBowler: null,
    fallOfWickets: [],
    completed: false
  };
}

export function createInitialMatchState(
  matchId: string,
  loopNo: number,
  teamA: TeamDefinition,
  teamB: TeamDefinition,
  oversPerInnings = 10
): MatchState {
  return {
    matchId,
    loopNo,
    oversPerInnings,
    teamA,
    teamB,
    currentInnings: 1,
    innings1: createInningsState(1, teamA, teamB),
    innings2: null,
    target: null,
    matchCompleted: false,
    resultText: null
  };
}

function selectNextBowler(
  innings: InningsState,
  bowlingTeam: TeamDefinition,
  oversPerInnings: number
): string {
  const maxBallsPerBowler = Math.max(6, Math.floor((oversPerInnings * 6) / 5)); // 12 legal balls (2 overs) in T10
  const candidates = bowlingTeam.bowlerIndices
    .map((idx) => bowlingTeam.players[idx])
    .filter((name) => {
      const stat = innings.bowlers[name];
      return name !== innings.currentBowler && stat && stat.legalBalls < maxBallsPerBowler;
    });

  if (candidates.length === 0) {
    // Fallback if somehow all other bowlers are maxed (should not happen with >=5 bowlers)
    const fallback = bowlingTeam.bowlerIndices
      .map((idx) => bowlingTeam.players[idx])
      .find((name) => name !== innings.currentBowler);
    return fallback ?? innings.currentBowler;
  }

  // Rotate evenly: pick bowler with fewest legal balls bowled so far
  candidates.sort((a, b) => innings.bowlers[a].legalBalls - innings.bowlers[b].legalBalls);
  return candidates[0];
}

function cloneState(state: MatchState): MatchState {
  return structuredClone(state);
}

/**
 * Pure deterministic cricket scoring reducer.
 * Returns the next immutable MatchState and the AppliedBall event.
 */
export function applyDelivery(
  prevState: MatchState,
  seq: number,
  rawOutcome: DeliveryOutcome
): { state: MatchState; ball: AppliedBall } {
  if (prevState.matchCompleted) {
    throw new Error('Cannot apply delivery to a completed match');
  }

  const state = cloneState(prevState);

  // If innings 1 just completed and innings 2 hasn't started yet, start innings 2
  if (state.currentInnings === 1 && state.innings1.completed) {
    state.currentInnings = 2;
    state.target = state.innings1.runs + 1;
    state.innings2 = createInningsState(2, state.teamB, state.teamA);
  }

  const inn = state.currentInnings === 1 ? state.innings1 : state.innings2!;
  const battingTeam = state.currentInnings === 1 ? state.teamA : state.teamB;
  const bowlingTeam = state.currentInnings === 1 ? state.teamB : state.teamA;

  // Normalize outcome rules: on a no-ball, only run_out is possible
  let wicketType: WicketType = rawOutcome.wicketType;
  if (rawOutcome.extraType === 'no_ball' && wicketType && wicketType !== 'run_out') {
    wicketType = null;
  }
  if (rawOutcome.extraType === 'wide' && wicketType && wicketType !== 'run_out' && wicketType !== 'stumped') {
    wicketType = null;
  }

  const isWide = rawOutcome.extraType === 'wide';
  const isNoBall = rawOutcome.extraType === 'no_ball';
  const isBye = rawOutcome.extraType === 'bye';
  const isLegBye = rawOutcome.extraType === 'leg_bye';
  const isLegal = !isWide && !isNoBall;

  // 1-based over index before this legal ball increments
  const overIndex = Math.floor(inn.legalBalls / 6); // 0-based
  const overNumber = overIndex + 1; // 1-based
  const strikerBefore = inn.striker;
  const nonStrikerBefore = inn.nonStriker;
  const bowlerBefore = inn.currentBowler;

  const runsBat = isWide || isBye || isLegBye ? 0 : rawOutcome.runsBat;
  let extraRuns = 0;
  if (isWide) {
    extraRuns = Math.max(1, rawOutcome.extraRuns || 1);
    inn.extras.wide += extraRuns;
  } else if (isNoBall) {
    extraRuns = Math.max(1, rawOutcome.extraRuns || 1);
    inn.extras.noBall += extraRuns;
  } else if (isBye) {
    extraRuns = rawOutcome.extraRuns;
    inn.extras.bye += extraRuns;
  } else if (isLegBye) {
    extraRuns = rawOutcome.extraRuns;
    inn.extras.legBye += extraRuns;
  }
  inn.extras.total += extraRuns;

  const totalRuns = runsBat + extraRuns;
  inn.runs += totalRuns;

  while (inn.overRuns.length <= overIndex) {
    inn.overRuns.push(0);
  }
  inn.overRuns[overIndex] += totalRuns;

  // Batter stats
  const strikerStat = inn.batters[strikerBefore];
  if (!isWide) {
    strikerStat.balls += 1;
  }
  if (runsBat > 0) {
    strikerStat.runs += runsBat;
    if (runsBat === 4) strikerStat.fours += 1;
    if (runsBat === 6) strikerStat.sixes += 1;
  }

  // Bowler stats
  const bowlerStat = inn.bowlers[bowlerBefore];
  if (!inn.bowlingOrder.includes(bowlerBefore)) {
    inn.bowlingOrder.push(bowlerBefore);
  }
  if (isLegal) {
    bowlerStat.legalBalls += 1;
    bowlerStat.overs = formatOvers(bowlerStat.legalBalls);
    inn.legalBalls += 1;
  }
  // Byes and leg byes are not charged to the bowler
  const runsChargedToBowler = runsBat + (isWide || isNoBall ? extraRuns : 0);
  bowlerStat.runs += runsChargedToBowler;

  // Wicket handling
  let playerOut: string | null = null;
  if (wicketType) {
    inn.wickets += 1;
    const outBatter =
      wicketType === 'run_out' && rawOutcome.runOutEnd === 'non_striker'
        ? nonStrikerBefore
        : strikerBefore;
    playerOut = outBatter;
    const outStat = inn.batters[outBatter];
    outStat.out = true;
    outStat.dismissal =
      wicketType === 'run_out' ? 'run out' : `${wicketType} b ${bowlerBefore}`;

    if (wicketType !== 'run_out') {
      bowlerStat.wickets += 1;
    }

    const overTextAtWicket = formatOvers(inn.legalBalls);
    inn.fallOfWickets.push({
      wicket: inn.wickets,
      score: inn.runs,
      overText: overTextAtWicket,
      batter: outBatter
    });

    if (inn.wickets < 10 && inn.nextBatterIndex < battingTeam.players.length) {
      const nextBatter = battingTeam.players[inn.nextBatterIndex];
      inn.nextBatterIndex += 1;
      inn.battingOrder.push(nextBatter);
      if (outBatter === strikerBefore) {
        inn.striker = nextBatter;
      } else {
        inn.nonStriker = nextBatter;
      }
    }
  }

  // Strike rotation on odd runs (bat runs + running extras like byes/leg-byes; wides/no-balls only if bat runs or extra > 1)
  const runningRuns = isWide
    ? Math.max(0, extraRuns - 1)
    : isNoBall
      ? runsBat
      : runsBat + extraRuns;
  if (runningRuns % 2 === 1) {
    const tmp = inn.striker;
    inn.striker = inn.nonStriker;
    inn.nonStriker = tmp;
  }

  const legalBallInOver = isLegal ? ((inn.legalBalls - 1) % 6) + 1 : inn.legalBalls % 6;
  const overCompleted = isLegal && inn.legalBalls > 0 && inn.legalBalls % 6 === 0;

  // Check innings completion
  const targetReached = state.currentInnings === 2 && state.target !== null && inn.runs >= state.target;
  const allOut = inn.wickets >= 10;
  const oversFinished = inn.legalBalls >= state.oversPerInnings * 6;
  const inningsCompleted = targetReached || allOut || oversFinished;

  if (inningsCompleted) {
    inn.completed = true;
    if (state.currentInnings === 2) {
      state.matchCompleted = true;
      if (state.target !== null && inn.runs >= state.target) {
        const wicketsLeft = 10 - inn.wickets;
        state.resultText = `${inn.battingTeamName} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
      } else if (inn.runs === state.innings1.runs) {
        state.resultText = 'Match tied';
      } else {
        const margin = state.innings1.runs - inn.runs;
        state.resultText = `${state.innings1.battingTeamName} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
    }
  } else if (overCompleted) {
    // Rotate strike at end of over
    const tmp = inn.striker;
    inn.striker = inn.nonStriker;
    inn.nonStriker = tmp;
    inn.lastBowler = inn.currentBowler;
    inn.currentBowler = selectNextBowler(inn, bowlingTeam, state.oversPerInnings);
  }

  const overText = formatOvers(inn.legalBalls);
  const scoreAfter: ScoreSummary = {
    runs: inn.runs,
    wickets: inn.wickets,
    overs: overText,
    runRate: computeRunRate(inn.runs, inn.legalBalls)
  };

  const ball: AppliedBall = {
    seq,
    loopNo: state.loopNo,
    innings: state.currentInnings,
    over: overNumber,
    legalBall: legalBallInOver,
    overText,
    striker: strikerBefore,
    nonStriker: nonStrikerBefore,
    bowler: bowlerBefore,
    runsBat,
    extraType: rawOutcome.extraType,
    extraRuns,
    totalRuns,
    wicket: wicketType,
    playerOut,
    isLegal,
    scoreAfter,
    overCompleted,
    inningsCompleted,
    matchCompleted: state.matchCompleted
  };

  return { state, ball };
}

/**
 * Computes the next unstarted over eligible for prediction.
 * Uses actual committed delivery state (overRuns.length / lastStartedOver),
 * NOT legalBalls alone, so a wide/no-ball on ball 1 immediately locks that over.
 */
export function getNextPrediction(
  state: MatchState,
  lastStartedGlobalOver?: number
): { innings: 1 | 2; over: number } | null {
  if (state.matchCompleted) {
    return null;
  }

  const oversPerInnings = state.oversPerInnings;
  if (state.currentInnings === 1) {
    if (state.innings1.completed) {
      return { innings: 2, over: 1 };
    }
    const startedInInn1 = Math.max(
      state.innings1.overRuns.length,
      Math.min(oversPerInnings, lastStartedGlobalOver ?? 0)
    );
    const nextOver = startedInInn1 + 1;
    if (nextOver <= oversPerInnings) {
      return { innings: 1, over: nextOver };
    }
    return { innings: 2, over: 1 };
  }

  // currentInnings === 2
  const inn2 = state.innings2;
  if (!inn2 || inn2.completed) {
    return null;
  }
  const inn2GlobalStart =
    lastStartedGlobalOver !== undefined && lastStartedGlobalOver > oversPerInnings
      ? lastStartedGlobalOver - oversPerInnings
      : 0;
  const startedInInn2 = Math.max(inn2.overRuns.length, inn2GlobalStart);
  const nextOver = startedInInn2 + 1;
  if (nextOver <= oversPerInnings) {
    return { innings: 2, over: nextOver };
  }
  return null;
}
