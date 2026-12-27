import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient, ApiClientError } from '../lib/api';
import type {
  BallEvent,
  ChatMessage,
  FeedConnectionState,
  LeaderboardEntry,
  MatchDetail,
  NextPrediction,
  ScorecardResponse,
  ScoreSummary,
  WsInningsSummaryMessage,
  WsOverResultMessage,
  WsServerMessage
} from '../types/api';

const MAX_BALLS_STORED = 150;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10000;

export interface MatchFeedCallbacks {
  onChatMessage?: (msg: ChatMessage) => void;
  onOverResult?: (res: WsOverResultMessage) => void;
  onLeaderboard?: (entries: LeaderboardEntry[]) => void;
  onInningsSummary?: (summary: WsInningsSummaryMessage) => void;
}

export interface UseMatchFeedResult {
  match: MatchDetail | null;
  scorecard: ScorecardResponse | null;
  balls: BallEvent[];
  score: ScoreSummary | null;
  innings: 1 | 2;
  striker: string | null;
  nonStriker: string | null;
  bowler: string | null;
  target: number | null;
  nextPrediction: NextPrediction | null;
  connectionState: FeedConnectionState;
  lastSeq: number;
  oldestSeq: number;
  loading: boolean;
  error: string | null;
  notFound: boolean;
  historyLoading: boolean;
  historyError: string | null;
  retry: () => void;
  retryHistory: () => void;
  refreshScorecard: () => Promise<void>;
}

export function computeBackoffMs(attempt: number, randomFn: () => number = Math.random): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, attempt));
  const jitterFactor = 0.75 + randomFn() * 0.5;
  return Math.round(exp * jitterFactor);
}

export function buildWsUrl(matchId: string, sinceSeq: number | null): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ matchId });
  if (sinceSeq !== null && sinceSeq > 0) {
    params.set('since', String(sinceSeq));
  }
  return `${proto}//${window.location.host}/ws?${params.toString()}`;
}

export function useMatchFeed(
  matchId: string,
  callbacks?: MatchFeedCallbacks
): UseMatchFeedResult {
  const [match, setMatch] = useState<MatchDetail | null>(null);
  const [scorecard, setScorecard] = useState<ScorecardResponse | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [score, setScore] = useState<ScoreSummary | null>(null);
  const [innings, setInnings] = useState<1 | 2>(1);
  const [striker, setStriker] = useState<string | null>(null);
  const [nonStriker, setNonStriker] = useState<string | null>(null);
  const [bowler, setBowler] = useState<string | null>(null);
  const [target, setTarget] = useState<number | null>(null);
  const [nextPrediction, setNextPrediction] = useState<NextPrediction | null>(null);
  const [connectionState, setConnectionState] = useState<FeedConnectionState>('connecting');
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [oldestSeq, setOldestSeq] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState<boolean>(false);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState<number>(0);

  const callbacksRef = useRef<MatchFeedCallbacks | undefined>(callbacks);
  callbacksRef.current = callbacks;

  const lastSeqRef = useRef<number>(0);
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const commentaryCacheRef = useRef<Map<number, { text: string; source: 'ai' | 'template' }>>(
    new Map()
  );
  const scorecardRefreshTimerRef = useRef<number | null>(null);

  const mergeBalls = useCallback((incoming: BallEvent[]) => {
    if (incoming.length === 0) return;

    let newestBall: BallEvent | null = null;
    for (const b of incoming) {
      if (!newestBall || b.seq > newestBall.seq) {
        newestBall = b;
      }
    }

    setBalls((prev) => {
      const bySeq = new Map<number, BallEvent>();
      for (const item of prev) {
        bySeq.set(item.seq, item);
      }
      for (const item of incoming) {
        const cachedComm = commentaryCacheRef.current.get(item.seq);
        const enriched =
          !item.commentary && cachedComm ? { ...item, commentary: cachedComm } : item;
        bySeq.set(item.seq, enriched);
        seenSeqsRef.current.add(item.seq);
      }
      const sorted = Array.from(bySeq.values()).sort((a, b) => b.seq - a.seq);
      return sorted.slice(0, MAX_BALLS_STORED);
    });

    if (newestBall && newestBall.seq > lastSeqRef.current) {
      lastSeqRef.current = newestBall.seq;
      setLastSeq(newestBall.seq);
      setScore(newestBall.score);
      setInnings(newestBall.innings);

      if (newestBall.after) {
        const after = newestBall.after;
        setStriker(after.striker);
        setNonStriker(after.nonStriker);
        setBowler(after.bowler);

        // Patch active innings batters & bowlers in-place from authoritative post-delivery state
        setScorecard((prevSc) => {
          if (!prevSc) return prevSc;
          const targetInnKey = newestBall.innings === 1 ? 'innings1' : 'innings2';
          const inn = prevSc[targetInnKey];
          if (!inn) return prevSc;
          const nextBatters = { ...inn.batters };
          if (nextBatters[after.striker]) {
            nextBatters[after.striker] = {
              ...nextBatters[after.striker],
              runs: after.strikerStats.runs,
              balls: after.strikerStats.balls
            };
          }
          if (nextBatters[after.nonStriker]) {
            nextBatters[after.nonStriker] = {
              ...nextBatters[after.nonStriker],
              runs: after.nonStrikerStats.runs,
              balls: after.nonStrikerStats.balls
            };
          }
          const nextBowlers = { ...inn.bowlers };
          if (nextBowlers[after.bowler]) {
            nextBowlers[after.bowler] = {
              ...nextBowlers[after.bowler],
              overs: after.bowlerStats.overs,
              runs: after.bowlerStats.runs,
              wickets: after.bowlerStats.wickets
            };
          }
          return {
            ...prevSc,
            loopNo: newestBall.loopNo ?? prevSc.loopNo,
            currentInnings: newestBall.innings,
            [targetInnKey]: {
              ...inn,
              runs: newestBall.score.runs,
              wickets: newestBall.score.wickets,
              striker: after.striker,
              nonStriker: after.nonStriker,
              currentBowler: after.bowler,
              batters: nextBatters,
              bowlers: nextBowlers
            }
          };
        });
      } else {
        setStriker(newestBall.striker);
        if (newestBall.nonStriker) {
          setNonStriker(newestBall.nonStriker);
        }
        setBowler(newestBall.bowler);
      }

      const oversPerInnings = 10;
      if (newestBall.innings === 1) {
        if (newestBall.over >= oversPerInnings && newestBall.legalBall >= 6 && newestBall.isLegal) {
          setNextPrediction({ innings: 2, over: 1 });
        } else if (newestBall.over < oversPerInnings) {
          setNextPrediction({ innings: 1, over: newestBall.over + 1 });
        } else {
          setNextPrediction({ innings: 2, over: 1 });
        }
      } else {
        const nextOver = newestBall.over + 1;
        setNextPrediction(nextOver <= oversPerInnings ? { innings: 2, over: nextOver } : null);
      }
    }
  }, []);

  const refreshScorecard = useCallback(async () => {
    try {
      const sc = await apiClient.getScorecard(matchId);
      setScorecard(sc);
      setTarget(sc.target);
      // Only update live score from scorecard if we have no balls yet
      if (lastSeqRef.current === 0) {
        const inn = sc.currentInnings === 1 ? sc.innings1 : sc.innings2;
        if (inn) {
          const completedOvers = Math.floor(inn.legalBalls / 6);
          setScore({
            runs: inn.runs,
            wickets: inn.wickets,
            overs: `${completedOvers}.${inn.legalBalls % 6}`,
            runRate:
              inn.legalBalls === 0
                ? 0
                : Number(((inn.runs * 6) / inn.legalBalls).toFixed(2))
          });
          setInnings(sc.currentInnings);
          setStriker(inn.striker);
          setNonStriker(inn.nonStriker);
          setBowler(inn.currentBowler);
        }
      }
    } catch {
      // Non-fatal background scorecard refresh error
    }
  }, [matchId]);

  const fetchHistorySince = useCallback(
    async (since: number) => {
      setHistoryLoading(true);
      setHistoryError(null);
      try {
        const res = await apiClient.getBalls(matchId, since);
        setOldestSeq(res.oldestSeq);
        const fresh = res.balls.filter((b) => !seenSeqsRef.current.has(b.seq));
        mergeBalls(fresh);
        if (res.latestSeq > lastSeqRef.current) {
          lastSeqRef.current = res.latestSeq;
          setLastSeq(res.latestSeq);
        }
      } catch (err) {
        setHistoryError(err instanceof Error ? err.message : 'Failed to load ball history');
      } finally {
        setHistoryLoading(false);
      }
    },
    [matchId, mergeBalls]
  );

  useEffect(() => {
    let disposed = false;
    const abortController = new AbortController();
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;
    let catchingUp = false;

    // Reset state for new matchId / manual retry
    lastSeqRef.current = 0;
    seenSeqsRef.current = new Set();
    commentaryCacheRef.current = new Map();
    setBalls([]);
    setLastSeq(0);
    setOldestSeq(0);
    setLoading(true);
    setError(null);
    setNotFound(false);
    setHistoryError(null);
    setConnectionState(navigator.onLine === false ? 'offline' : 'connecting');

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const closeSocket = () => {
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
        ws = null;
      }
    };

    const scheduleScorecardRefresh = () => {
      if (scorecardRefreshTimerRef.current !== null) return;
      scorecardRefreshTimerRef.current = window.setTimeout(() => {
        scorecardRefreshTimerRef.current = null;
        if (!disposed) {
          void refreshScorecard();
        }
      }, 250);
    };

    const performGapCatchUp = async (fromSeq: number) => {
      if (catchingUp || disposed) return;
      catchingUp = true;
      setConnectionState('catching-up');
      try {
        const res = await apiClient.getBalls(matchId, fromSeq, abortController.signal);
        if (disposed) return;
        setOldestSeq(res.oldestSeq);
        const fresh = res.balls.filter((b) => !seenSeqsRef.current.has(b.seq));
        mergeBalls(fresh);
      } catch {
        // Gap catch-up failed; next WS reconnect will recover via since
      } finally {
        catchingUp = false;
        if (!disposed && ws && ws.readyState === WebSocket.OPEN) {
          setConnectionState('live');
        }
      }
    };

    const connectWs = (isReconnect: boolean) => {
      if (disposed) return;
      if (navigator.onLine === false) {
        setConnectionState('offline');
        return;
      }
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }

      clearReconnectTimer();
      setConnectionState(isReconnect ? 'reconnecting' : 'connecting');

      const sinceArg = lastSeqRef.current > 0 ? lastSeqRef.current : null;
      const url = buildWsUrl(matchId, sinceArg);

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }
      ws = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) return;
        attempt = 0;
        setConnectionState(sinceArg !== null ? 'catching-up' : 'live');
      };

      socket.onmessage = (event) => {
        if (disposed || ws !== socket) return;
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'snapshot') {
          if (msg.latestSeq > lastSeqRef.current) {
            lastSeqRef.current = msg.latestSeq;
            setLastSeq(msg.latestSeq);
            if (msg.score) setScore(msg.score);
            if (msg.innings) setInnings(msg.innings);
            if (msg.striker) setStriker(msg.striker);
            if (msg.nonStriker) setNonStriker(msg.nonStriker);
            if (msg.bowler) setBowler(msg.bowler);
            if (msg.target !== undefined) setTarget(msg.target);
            if (msg.nextPrediction !== undefined) setNextPrediction(msg.nextPrediction);
          }
          setConnectionState('live');
          return;
        }

        if (msg.type === 'replay_done') {
          if (msg.lastSeq > lastSeqRef.current) {
            lastSeqRef.current = msg.lastSeq;
            setLastSeq(msg.lastSeq);
          }
          setConnectionState('live');
          scheduleScorecardRefresh();
          return;
        }

        if (msg.type === 'ball') {
          if (seenSeqsRef.current.has(msg.seq) || msg.seq <= lastSeqRef.current) {
            return;
          }
          const expectedNext = lastSeqRef.current + 1;
          if (lastSeqRef.current > 0 && msg.seq > expectedNext) {
            void performGapCatchUp(lastSeqRef.current);
          }
          mergeBalls([msg]);
          if (msg.wicket || msg.legalBall === 6 || msg.legalBall === 0) {
            scheduleScorecardRefresh();
          }
          return;
        }

        if (msg.type === 'commentary') {
          commentaryCacheRef.current.set(msg.seq, { text: msg.text, source: msg.source });
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq
                ? { ...b, commentary: { text: msg.text, source: msg.source } }
                : b
            )
          );
          return;
        }

        if (msg.type === 'chat') {
          const chatItem: ChatMessage = msg.message ?? {
            id: msg.id ?? `${Date.now()}-${Math.random()}`,
            userName: msg.userName ?? msg.name ?? 'Fan',
            text: msg.text ?? '',
            createdAt: msg.createdAt ?? msg.ts ?? new Date().toISOString()
          };
          if (chatItem.text) {
            callbacksRef.current?.onChatMessage?.(chatItem);
          }
          return;
        }

        if (msg.type === 'over_result') {
          callbacksRef.current?.onOverResult?.(msg);
          return;
        }

        if (msg.type === 'leaderboard') {
          callbacksRef.current?.onLeaderboard?.(msg.leaderboard);
          return;
        }

        if (msg.type === 'innings_summary') {
          callbacksRef.current?.onInningsSummary?.(msg);
          scheduleScorecardRefresh();
          return;
        }

        if (msg.type === 'match_start') {
          setNextPrediction({ innings: 1, over: 1 });
          scheduleScorecardRefresh();
        }
      };

      socket.onerror = () => {
        // onclose will handle reconnect
      };

      socket.onclose = () => {
        if (disposed || ws !== socket) return;
        ws = null;
        if (navigator.onLine === false) {
          setConnectionState('offline');
          return;
        }
        scheduleReconnect();
      };
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      clearReconnectTimer();
      setConnectionState('reconnecting');
      const delay = computeBackoffMs(attempt);
      attempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connectWs(true);
      }, delay);
    };

    const handleOnline = () => {
      if (disposed) return;
      attempt = 0;
      clearReconnectTimer();
      connectWs(true);
    };

    const handleOffline = () => {
      if (disposed) return;
      clearReconnectTimer();
      closeSocket();
      setConnectionState('offline');
    };

    const handleVisibilityChange = () => {
      if (disposed) return;
      if (document.visibilityState === 'visible') {
        if (navigator.onLine === false) {
          setConnectionState('offline');
          return;
        }
        if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
          attempt = 0;
          clearReconnectTimer();
          connectWs(true);
        }
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Initial REST load: match + scorecard + ball history
    (async () => {
      try {
        const [matchData, scorecardData, ballsData] = await Promise.all([
          apiClient.getMatch(matchId, abortController.signal),
          apiClient.getScorecard(matchId, abortController.signal),
          apiClient.getBalls(matchId, 0, abortController.signal)
        ]);

        if (disposed) return;

        setMatch(matchData);
        setScorecard(scorecardData);
        setOldestSeq(ballsData.oldestSeq);

        // Only apply REST score if WS hasn't already delivered a newer seq
        if (lastSeqRef.current === 0) {
          if (matchData.score) setScore(matchData.score);
          if (matchData.innings) setInnings(matchData.innings);
          if (matchData.striker) setStriker(matchData.striker);
          if (matchData.nonStriker) setNonStriker(matchData.nonStriker);
          if (matchData.bowler) setBowler(matchData.bowler);
          if (matchData.target !== undefined) setTarget(matchData.target);
          if (matchData.nextPrediction !== undefined) {
            setNextPrediction(matchData.nextPrediction);
          }
        }

        if (ballsData.balls.length > 0) {
          const fresh = ballsData.balls.filter((b) => !seenSeqsRef.current.has(b.seq));
          mergeBalls(fresh);
        } else if (ballsData.latestSeq > lastSeqRef.current) {
          lastSeqRef.current = ballsData.latestSeq;
          setLastSeq(ballsData.latestSeq);
        }

        setLoading(false);
        connectWs(false);
      } catch (err) {
        if (disposed || abortController.signal.aborted) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
        }
        setError(err instanceof Error ? err.message : 'Failed to load match');
        setLoading(false);
      }
    })();

    return () => {
      disposed = true;
      abortController.abort();
      clearReconnectTimer();
      if (scorecardRefreshTimerRef.current !== null) {
        window.clearTimeout(scorecardRefreshTimerRef.current);
        scorecardRefreshTimerRef.current = null;
      }
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      closeSocket();
    };
  }, [matchId, retryNonce, mergeBalls, refreshScorecard]);

  const retry = useCallback(() => {
    setRetryNonce((n) => n + 1);
  }, []);

  const retryHistory = useCallback(() => {
    void fetchHistorySince(lastSeqRef.current);
  }, [fetchHistorySince]);

  return {
    match,
    scorecard,
    balls,
    score,
    innings,
    striker,
    nonStriker,
    bowler,
    target,
    nextPrediction,
    connectionState,
    lastSeq,
    oldestSeq,
    loading,
    error,
    notFound,
    historyLoading,
    historyError,
    retry,
    retryHistory,
    refreshScorecard
  };
}
