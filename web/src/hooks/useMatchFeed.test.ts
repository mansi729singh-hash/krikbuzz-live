// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWsUrl, computeBackoffMs, useMatchFeed } from './useMatchFeed';
import { apiClient } from '../lib/api';
import type { BallEvent, MatchDetail, ScorecardResponse } from '../types/api';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  public readyState = MockWebSocket.CONNECTING;
  public url: string;
  public onopen: ((ev: Event) => void) | null = null;
  public onmessage: ((ev: MessageEvent) => void) | null = null;
  public onerror: ((ev: Event) => void) | null = null;
  public onclose: ((ev: CloseEvent) => void) | null = null;
  public closeCalls = 0;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitMessage(data: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
  }

  close() {
    this.closeCalls += 1;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close'));
  }
}

function makeBall(seq: number, runs: number): BallEvent {
  return {
    type: 'ball',
    matchId: 'demo',
    seq,
    innings: 1,
    over: 1,
    legalBall: seq,
    overText: `0.${seq}`,
    striker: 'R. Meher',
    bowler: 'K. Dutta',
    runsBat: runs,
    extraType: null,
    extraRuns: 0,
    totalRuns: runs,
    wicket: null,
    isLegal: true,
    score: {
      runs: 10 + seq,
      wickets: 0,
      overs: `0.${seq}`,
      runRate: 8.5
    },
    ts: '2026-12-27T16:00:00.000Z'
  };
}

const mockMatch: MatchDetail = {
  id: 'demo',
  title: 'Ganga Strikers vs Vindhya Tigers',
  teamA: { code: 'GAN', name: 'Ganga Strikers' },
  teamB: { code: 'VIN', name: 'Vindhya Tigers' },
  overs: 10,
  status: 'live',
  alwaysLive: true,
  innings: 1,
  score: { runs: 11, wickets: 0, overs: '0.1', runRate: 11.0 },
  striker: 'R. Meher',
  nonStriker: 'A. Nair',
  bowler: 'K. Dutta',
  target: null,
  nextPrediction: { innings: 1, over: 2 }
};

const mockScorecard: ScorecardResponse = {
  matchId: 'demo',
  loopNo: 1,
  currentInnings: 1,
  target: null,
  matchCompleted: false,
  resultText: null,
  innings1: {
    inningsNumber: 1,
    battingTeamCode: 'GAN',
    battingTeamName: 'Ganga Strikers',
    bowlingTeamCode: 'VIN',
    bowlingTeamName: 'Vindhya Tigers',
    runs: 11,
    wickets: 0,
    legalBalls: 1,
    overRuns: [11],
    extras: { wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 },
    batters: {},
    battingOrder: [],
    bowlers: {},
    bowlingOrder: [],
    striker: 'R. Meher',
    nonStriker: 'A. Nair',
    nextBatterIndex: 2,
    currentBowler: 'K. Dutta',
    lastBowler: null,
    fallOfWickets: [],
    completed: false
  },
  innings2: null
};

describe('useMatchFeed helpers', () => {
  it('computes exponential backoff with jitter capped at 10s', () => {
    expect(computeBackoffMs(0, () => 0.5)).toBe(500);
    expect(computeBackoffMs(1, () => 0.5)).toBe(1000);
    expect(computeBackoffMs(10, () => 0.5)).toBe(10000);
    const min = computeBackoffMs(2, () => 0);
    const max = computeBackoffMs(2, () => 1);
    expect(min).toBe(1500);
    expect(max).toBe(2500);
  });

  it('builds same-origin ws/wss URLs', () => {
    const url = buildWsUrl('demo', 42);
    expect(url).toContain('/ws?matchId=demo&since=42');
    expect(url.startsWith('ws://') || url.startsWith('wss://')).toBe(true);
  });
});

describe('useMatchFeed hook', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.spyOn(apiClient, 'getMatch').mockResolvedValue(mockMatch);
    vi.spyOn(apiClient, 'getScorecard').mockResolvedValue(mockScorecard);
    vi.spyOn(apiClient, 'getBalls').mockResolvedValue({
      balls: [makeBall(1, 4)],
      oldestSeq: 1,
      latestSeq: 1
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('loads initial state, connects WS with since=lastSeq, suppresses duplicates, and orders newest first', async () => {
    const { result } = renderHook(() => useMatchFeed('demo'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(MockWebSocket.instances.length).toBe(1);
    const ws = MockWebSocket.instances[0];
    expect(ws.url).toContain('matchId=demo&since=1');

    act(() => {
      ws.open();
      ws.emitMessage({ type: 'replay_done', matchId: 'demo', lastSeq: 1 });
    });

    expect(result.current.connectionState).toBe('live');

    // Duplicate seq=1 should be ignored
    act(() => {
      ws.emitMessage(makeBall(1, 4));
      ws.emitMessage(makeBall(2, 6));
      ws.emitMessage(makeBall(2, 6));
    });

    expect(result.current.balls.map((b) => b.seq)).toEqual([2, 1]);
    expect(result.current.lastSeq).toBe(2);
    expect(result.current.score?.runs).toBe(12);
  });

  it('recovers missing sequence gap via REST /balls?since=', async () => {
    const getBallsSpy = vi.spyOn(apiClient, 'getBalls');
    const { result } = renderHook(() => useMatchFeed('demo'));

    await waitFor(() => expect(result.current.loading).toBe(false));
    const ws = MockWebSocket.instances[0];
    act(() => {
      ws.open();
      ws.emitMessage({ type: 'replay_done', matchId: 'demo', lastSeq: 1 });
    });

    getBallsSpy.mockResolvedValueOnce({
      balls: [makeBall(2, 1), makeBall(3, 4)],
      oldestSeq: 1,
      latestSeq: 3
    });

    // Receive seq=3 skipping seq=2 -> triggers gap catch-up
    await act(async () => {
      ws.emitMessage(makeBall(3, 4));
    });

    await waitFor(() => {
      expect(result.current.balls.map((b) => b.seq)).toEqual([3, 2, 1]);
    });
    expect(getBallsSpy).toHaveBeenCalledWith('demo', 1, expect.any(AbortSignal));
  });

  it('handles offline/online and cleans up socket on unmount', async () => {
    const { result, unmount } = renderHook(() => useMatchFeed('demo'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const ws1 = MockWebSocket.instances[0];
    act(() => {
      ws1.open();
      ws1.emitMessage({ type: 'replay_done', matchId: 'demo', lastSeq: 1 });
    });
    expect(result.current.connectionState).toBe('live');

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(result.current.connectionState).toBe('offline');
    expect(ws1.closeCalls).toBe(1);

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(MockWebSocket.instances.length).toBe(2);

    const ws2 = MockWebSocket.instances[1];
    unmount();
    expect(ws2.closeCalls).toBe(1);
  });

  it('updates striker, nonStriker, bowler, and nextPrediction from post-delivery after state', async () => {
    const { result } = renderHook(() => useMatchFeed('demo'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const ws = MockWebSocket.instances[0];
    act(() => {
      ws.open();
      ws.emitMessage({ type: 'replay_done', matchId: 'demo', lastSeq: 1 });
    });

    await act(async () => {
      ws.emitMessage({
        ...makeBall(2, 1),
        over: 4,
        legalBall: 3,
        overText: '3.3',
        striker: 'R. Meher',
        nonStriker: 'S. Varma',
        bowler: 'M. Khan',
        after: {
          striker: 'S. Varma',
          nonStriker: 'R. Meher',
          bowler: 'M. Khan',
          strikerStats: { runs: 4, balls: 1 },
          nonStrikerStats: { runs: 12, balls: 8 },
          bowlerStats: { overs: '0.3', runs: 7, wickets: 0 }
        }
      });
    });

    expect(result.current.striker).toBe('S. Varma');
    expect(result.current.nonStriker).toBe('R. Meher');
    expect(result.current.striker).not.toBe(result.current.nonStriker);
    expect(result.current.nextPrediction).toEqual({ innings: 1, over: 5 });
  });
});
