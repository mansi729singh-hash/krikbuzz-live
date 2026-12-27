import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AskMatch } from '../components/AskMatch';
import { BallFeed } from '../components/BallFeed';
import { RefreshIcon } from '../components/Icons';
import { Leaderboard } from '../components/Leaderboard';
import { LiveChat } from '../components/LiveChat';
import { PredictionPanel } from '../components/PredictionPanel';
import { Scorecard } from '../components/Scorecard';
import { Scoreboard } from '../components/Scoreboard';
import { useMatchFeed } from '../hooks/useMatchFeed';
import type {
  ChatMessage,
  LeaderboardEntry,
  WsInningsSummaryMessage
} from '../types/api';
import './MatchPage.css';

type MobileTab = 'live' | 'scorecard' | 'chat' | 'ask';
type DesktopCenterTab = 'feed' | 'scorecard';

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  return isDesktop;
}

export function MatchPage() {
  const { id = 'demo' } = useParams<{ id: string }>();
  const isDesktop = useIsDesktop();

  const [mobileTab, setMobileTab] = useState<MobileTab>('live');
  const [desktopCenterTab, setDesktopCenterTab] = useState<DesktopCenterTab>('feed');

  const [latestChat, setLatestChat] = useState<ChatMessage | null>(null);
  const [liveLeaderboard, setLiveLeaderboard] = useState<LeaderboardEntry[] | null>(null);
  const [overResultNonce, setOverResultNonce] = useState(0);
  const [inningsSummary, setInningsSummary] = useState<WsInningsSummaryMessage | null>(null);

  const handleChatMessage = useCallback((msg: ChatMessage) => {
    setLatestChat(msg);
  }, []);

  const handleOverResult = useCallback(() => {
    setOverResultNonce((n) => n + 1);
  }, []);

  const handleLeaderboard = useCallback((entries: LeaderboardEntry[]) => {
    setLiveLeaderboard(entries);
  }, []);

  const handleInningsSummary = useCallback((summary: WsInningsSummaryMessage) => {
    setInningsSummary(summary);
  }, []);

  const feed = useMatchFeed(id, {
    onChatMessage: handleChatMessage,
    onOverResult: handleOverResult,
    onLeaderboard: handleLeaderboard,
    onInningsSummary: handleInningsSummary
  });

  if (feed.loading && !feed.match) {
    return (
      <main className="match-container" aria-busy="true" aria-label="Loading match">
        <div className="skeleton" style={{ height: 140, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 320 }} />
      </main>
    );
  }

  if (feed.notFound) {
    return (
      <main className="match-container">
        <div className="panel panel__body">
          <h1 style={{ marginTop: 0 }}>Match not found</h1>
          <p style={{ color: 'var(--color-ink-muted)' }}>
            No match exists with ID <code>{id}</code>.
          </p>
          <Link to="/" className="btn btn--primary">
            Back to Match Centre
          </Link>
        </div>
      </main>
    );
  }

  if (feed.error && !feed.match) {
    return (
      <main className="match-container">
        <div className="notice notice--error" role="alert">
          <span>{feed.error}</span>
          <button type="button" className="btn btn--sm" onClick={feed.retry}>
            <RefreshIcon />
            Retry
          </button>
        </div>
      </main>
    );
  }

  if (!feed.match) return null;

  return (
    <div className="match-shell">
      <Scoreboard
        match={feed.match}
        score={feed.score}
        innings={feed.innings}
        striker={feed.striker}
        nonStriker={feed.nonStriker}
        bowler={feed.bowler}
        target={feed.target}
        scorecard={feed.scorecard}
        balls={feed.balls}
        connectionState={feed.connectionState}
      />

      <main className="match-container">
        {inningsSummary && (
          <section className="innings-summary-banner" aria-label="Innings summary">
            <h2 className="innings-summary-banner__title">
              Innings {inningsSummary.innings} Summary
            </h2>
            {inningsSummary.summary.text && <p style={{ margin: 0 }}>{inningsSummary.summary.text}</p>}
            {inningsSummary.summary.lines &&
              inningsSummary.summary.lines.map((line, i) => (
                <p key={i} style={{ margin: '2px 0' }}>
                  {line}
                </p>
              ))}
            {inningsSummary.summary.highlights && inningsSummary.summary.highlights.length > 0 && (
              <ul className="innings-summary-banner__highlights">
                {inningsSummary.summary.highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            )}
          </section>
        )}

        {isDesktop ? (
          <div className="match-grid">
            <div className="match-col">
              <PredictionPanel
                matchId={id}
                loopNo={feed.scorecard?.loopNo ?? feed.match?.loopNo}
                nextPrediction={feed.nextPrediction}
                overResultNonce={overResultNonce}
                onPredictionSubmitted={() => setOverResultNonce((n) => n + 1)}
              />
              <Leaderboard
                matchId={id}
                liveEntries={liveLeaderboard}
                refreshNonce={overResultNonce}
              />
            </div>

            <div className="match-col">
              <div className="match-center-tabs" role="tablist" aria-label="Match view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={desktopCenterTab === 'feed'}
                  className="filter-btn"
                  onClick={() => setDesktopCenterTab('feed')}
                >
                  Ball-by-Ball
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={desktopCenterTab === 'scorecard'}
                  className="filter-btn"
                  onClick={() => setDesktopCenterTab('scorecard')}
                >
                  Full Scorecard
                </button>
              </div>

              {desktopCenterTab === 'feed' ? (
                <BallFeed
                  balls={feed.balls}
                  loading={feed.loading}
                  historyLoading={feed.historyLoading}
                  historyError={feed.historyError}
                  onRetryHistory={feed.retryHistory}
                />
              ) : (
                <Scorecard
                  scorecard={feed.scorecard}
                  loading={feed.loading}
                  onRetry={feed.retry}
                />
              )}
            </div>

            <div className="match-col">
              <LiveChat matchId={id} incomingMessage={latestChat} />
              <AskMatch matchId={id} />
            </div>
          </div>
        ) : (
          <div className="match-col">
            {mobileTab === 'live' && (
              <>
                <PredictionPanel
                  matchId={id}
                  loopNo={feed.scorecard?.loopNo ?? feed.match?.loopNo}
                  nextPrediction={feed.nextPrediction}
                  overResultNonce={overResultNonce}
                  onPredictionSubmitted={() => setOverResultNonce((n) => n + 1)}
                />
                <BallFeed
                  balls={feed.balls}
                  loading={feed.loading}
                  historyLoading={feed.historyLoading}
                  historyError={feed.historyError}
                  onRetryHistory={feed.retryHistory}
                />
                <Leaderboard
                  matchId={id}
                  liveEntries={liveLeaderboard}
                  refreshNonce={overResultNonce}
                />
              </>
            )}

            {mobileTab === 'scorecard' && (
              <Scorecard
                scorecard={feed.scorecard}
                loading={feed.loading}
                onRetry={feed.retry}
              />
            )}

            {mobileTab === 'chat' && (
              <LiveChat matchId={id} incomingMessage={latestChat} />
            )}

            {mobileTab === 'ask' && <AskMatch matchId={id} />}
          </div>
        )}
      </main>

      {!isDesktop && (
        <nav className="mobile-tabbar" role="tablist" aria-label="Match sections">
          {(
            [
              ['live', 'Live'],
              ['scorecard', 'Scorecard'],
              ['chat', 'Chat'],
              ['ask', 'Ask']
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={mobileTab === key}
              className="mobile-tabbar__btn"
              onClick={() => setMobileTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
