import { useEffect, useMemo, useRef, useState } from 'react';
import type { BallEvent } from '../types/api';
import { ArrowUpIcon, RefreshIcon } from './Icons';
import './BallFeed.css';

type BallFilter = 'all' | 'wickets' | 'boundaries';

interface BallFeedProps {
  balls: BallEvent[];
  loading: boolean;
  historyLoading: boolean;
  historyError: string | null;
  onRetryHistory: () => void;
}

function getBadgeInfo(ball: BallEvent): { label: string; className: string } {
  if (ball.wicket) {
    return { label: 'WICKET', className: 'ball-row__badge ball-row__badge--wicket' };
  }
  if (ball.runsBat === 6) {
    return { label: 'SIX', className: 'ball-row__badge ball-row__badge--six' };
  }
  if (ball.runsBat === 4) {
    return { label: 'FOUR', className: 'ball-row__badge ball-row__badge--four' };
  }
  if (ball.extraType === 'wide') {
    return { label: `${ball.extraRuns} WD`, className: 'ball-row__badge' };
  }
  if (ball.extraType === 'no-ball' || ball.extraType === 'noball' || ball.extraType === 'no_ball') {
    return { label: `${ball.totalRuns} NB`, className: 'ball-row__badge' };
  }
  if (ball.totalRuns === 0) {
    return { label: 'DOT', className: 'ball-row__badge' };
  }
  return {
    label: `${ball.totalRuns} ${ball.totalRuns === 1 ? 'RUN' : 'RUNS'}`,
    className: 'ball-row__badge'
  };
}

function describeDelivery(ball: BallEvent): string {
  const matchup = `${ball.bowler} to ${ball.striker}`;
  if (ball.wicket) {
    return `${matchup}, OUT (${ball.wicket})`;
  }
  if (ball.runsBat === 6) {
    return `${matchup}, SIX runs`;
  }
  if (ball.runsBat === 4) {
    return `${matchup}, FOUR runs`;
  }
  if (ball.extraType) {
    return `${matchup}, ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} (${ball.extraType})`;
  }
  if (ball.totalRuns === 0) {
    return `${matchup}, no run`;
  }
  return `${matchup}, ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}`;
}

export function BallFeed({
  balls,
  loading,
  historyLoading,
  historyError,
  onRetryHistory
}: BallFeedProps) {
  const [filter, setFilter] = useState<BallFilter>('all');
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const topAnchorRef = useRef<HTMLDivElement | null>(null);
  const prevTopSeqRef = useRef<number>(balls[0]?.seq ?? 0);

  // Track new balls arriving while user has scrolled past the feed top
  useEffect(() => {
    const newestSeq = balls[0]?.seq ?? 0;
    const prevTop = prevTopSeqRef.current;
    if (newestSeq > prevTop && prevTop > 0) {
      const topEl = topAnchorRef.current;
      const isScrolledPastTop = topEl ? topEl.getBoundingClientRect().top < 120 : window.scrollY > 180;
      if (isScrolledPastTop) {
        const added = balls.filter((b) => b.seq > prevTop).length;
        if (added > 0) {
          setPendingNewCount((c) => c + added);
        }
      }
    }
    prevTopSeqRef.current = newestSeq;
  }, [balls]);

  useEffect(() => {
    const onScroll = () => {
      const topEl = topAnchorRef.current;
      if (!topEl) return;
      if (topEl.getBoundingClientRect().top >= 120) {
        setPendingNewCount(0);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const filteredBalls = useMemo(() => {
    const capped = balls.slice(0, 150);
    if (filter === 'wickets') {
      return capped.filter((b) => Boolean(b.wicket));
    }
    if (filter === 'boundaries') {
      return capped.filter((b) => b.runsBat === 4 || b.runsBat === 6);
    }
    return capped;
  }, [balls, filter]);

  const jumpToLatest = () => {
    setPendingNewCount(0);
    topAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <section className="panel" aria-label="Ball-by-ball commentary">
      <div className="panel__header">
        <h2 className="panel__title">Ball-by-Ball</h2>
        <div className="ball-feed__controls" role="group" aria-label="Filter deliveries">
          <button
            type="button"
            className="filter-btn"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            All
          </button>
          <button
            type="button"
            className="filter-btn"
            aria-pressed={filter === 'wickets'}
            onClick={() => setFilter('wickets')}
          >
            Wickets
          </button>
          <button
            type="button"
            className="filter-btn"
            aria-pressed={filter === 'boundaries'}
            onClick={() => setFilter('boundaries')}
          >
            Boundaries
          </button>
        </div>
      </div>

      <div ref={topAnchorRef} />

      {pendingNewCount > 0 && (
        <div className="new-balls-bar">
          <button type="button" className="new-balls-btn" onClick={jumpToLatest}>
            <ArrowUpIcon />
            <span>
              {pendingNewCount} new {pendingNewCount === 1 ? 'ball' : 'balls'}
            </span>
          </button>
        </div>
      )}

      {historyError && (
        <div className="panel__body">
          <div className="notice notice--error" role="alert">
            <span>{historyError}</span>
            <button type="button" className="btn btn--sm" onClick={onRetryHistory}>
              <RefreshIcon />
              Retry
            </button>
          </div>
        </div>
      )}

      {loading || historyLoading ? (
        <div className="panel__body" aria-busy="true" aria-label="Loading deliveries">
          <div className="skeleton" style={{ height: 48, marginBottom: 12 }} />
          <div className="skeleton" style={{ height: 48, marginBottom: 12 }} />
          <div className="skeleton" style={{ height: 48 }} />
        </div>
      ) : filteredBalls.length === 0 ? (
        <div className="ball-feed__empty">
          {balls.length === 0
            ? 'Waiting for the first delivery of the match.'
            : 'No deliveries match this filter yet.'}
        </div>
      ) : (
        <ol className="ball-list">
          {filteredBalls.map((ball) => {
            const badge = getBadgeInfo(ball);
            const rowClass = ball.wicket
              ? 'ball-row ball-row--wicket'
              : ball.runsBat === 4 || ball.runsBat === 6
                ? 'ball-row ball-row--boundary'
                : 'ball-row';

            return (
              <li key={ball.seq} className={rowClass}>
                <div className="ball-row__over">
                  {Math.max(0, ball.over - 1)}.{ball.legalBall}
                </div>
                <div>
                  <span className={badge.className}>{badge.label}</span>
                </div>
                <div className="ball-row__content">
                  <div className="ball-row__headline">{describeDelivery(ball)}</div>
                  {ball.commentary && (
                    <p className="ball-row__commentary">
                      {ball.commentary.text}
                      <span className="ball-row__source">
                        {ball.commentary.source === 'ai' ? 'AI' : 'Template'}
                      </span>
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
