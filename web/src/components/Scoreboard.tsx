import { useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  FeedConnectionState,
  MatchDetail,
  ScorecardResponse,
  ScoreSummary
} from '../types/api';
import './Scoreboard.css';

interface ScoreboardProps {
  match: MatchDetail;
  score: ScoreSummary | null;
  innings: 1 | 2;
  striker: string | null;
  nonStriker: string | null;
  bowler: string | null;
  target: number | null;
  scorecard: ScorecardResponse | null;
  balls: BallEvent[];
  connectionState: FeedConnectionState;
}

function DigitFlipText({ value }: { value: string }) {
  const prevRef = useRef<string>(value);
  const [flipIndices, setFlipIndices] = useState<Set<number>>(new Set());

  useEffect(() => {
    const prev = prevRef.current;
    if (prev !== value) {
      const changed = new Set<number>();
      for (let i = 0; i < value.length; i += 1) {
        if (prev[i] !== value[i]) {
          changed.add(i);
        }
      }
      prevRef.current = value;
      setFlipIndices(changed);
      const timer = window.setTimeout(() => setFlipIndices(new Set()), 240);
      return () => window.clearTimeout(timer);
    }
  }, [value]);

  return (
    <span className="scoreboard__digits" aria-label={value}>
      {value.split('').map((ch, idx) => (
        <span
          key={`${idx}-${ch}`}
          className={`digit-tile${flipIndices.has(idx) ? ' digit-tile--flip' : ''}`}
        >
          {ch}
        </span>
      ))}
    </span>
  );
}

function formatBallChipLabel(ball: BallEvent): string {
  if (ball.wicket) return 'W';
  if (ball.extraType === 'wide') {
    return ball.extraRuns > 1 ? `${ball.extraRuns}Wd` : 'Wd';
  }
  if (ball.extraType === 'no-ball' || ball.extraType === 'noball' || ball.extraType === 'no_ball') {
    return ball.runsBat > 0 ? `${ball.runsBat}Nb` : 'Nb';
  }
  if (ball.extraType === 'bye') return `${ball.extraRuns}B`;
  if (ball.extraType === 'leg-bye' || ball.extraType === 'legbye' || ball.extraType === 'leg_bye') {
    return `${ball.extraRuns}Lb`;
  }
  if (ball.totalRuns === 0) return '·';
  return String(ball.totalRuns);
}

function getBallChipClass(ball: BallEvent): string {
  const classes = ['ball-chip'];
  if (!ball.isLegal) classes.push('ball-chip--extra');
  if (ball.wicket) classes.push('ball-chip--wicket');
  else if (ball.runsBat === 4) classes.push('ball-chip--four');
  else if (ball.runsBat === 6) classes.push('ball-chip--six');
  return classes.join(' ');
}

const CONNECTION_LABELS: Record<FeedConnectionState, string> = {
  connecting: 'Connecting',
  live: 'Live',
  'catching-up': 'Catching up',
  reconnecting: 'Reconnecting',
  offline: 'Offline'
};

export function Scoreboard({
  match,
  score,
  innings,
  striker,
  nonStriker,
  bowler,
  target,
  scorecard,
  balls,
  connectionState
}: ScoreboardProps) {
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const lastAnnouncedKeyRef = useRef<string>('');

  const activeInningsState =
    innings === 1 ? scorecard?.innings1 : scorecard?.innings2 ?? scorecard?.innings1;
  const battingCode =
    activeInningsState?.battingTeamCode ?? (innings === 1 ? match.teamA.code : match.teamB.code);

  // Determine current over balls from newest balls in active loop + active innings
  const latestBall = balls[0] ?? null;
  const currentLoopNo = latestBall?.loopNo ?? scorecard?.loopNo ?? match.loopNo;
  const currentOverNumber = latestBall
    ? latestBall.innings === innings
      ? latestBall.over
      : 1
    : 1;

  const currentOverBalls = balls
    .filter(
      (b) =>
        b.innings === innings &&
        b.over === currentOverNumber &&
        (currentLoopNo === undefined || b.loopNo === undefined || b.loopNo === currentLoopNo)
    )
    .slice()
    .sort((a, b) => a.seq - b.seq);

  const legalCountInOver = currentOverBalls.filter((b) => b.isLegal).length;
  const emptySlots = Math.max(0, 6 - legalCountInOver);

  // Polite live region: announce once per completed over and on wickets
  useEffect(() => {
    if (!latestBall || !score) return;
    const isWicket = Boolean(latestBall.wicket);
    const isOverEnd = latestBall.isLegal && latestBall.legalBall === 6;
    if (!isWicket && !isOverEnd) return;

    const key = `${latestBall.seq}-${isWicket ? 'W' : 'O'}`;
    if (lastAnnouncedKeyRef.current === key) return;
    lastAnnouncedKeyRef.current = key;

    if (isWicket) {
      setLiveAnnouncement(
        `Wicket! ${battingCode} ${score.runs} for ${score.wickets} in ${score.overs} overs.`
      );
    } else if (isOverEnd) {
      setLiveAnnouncement(
        `End of over ${latestBall.over}. ${battingCode} ${score.runs} for ${score.wickets}, run rate ${score.runRate.toFixed(2)}.`
      );
    }
  }, [latestBall, score, battingCode]);

  const strikerStats = striker ? activeInningsState?.batters[striker] : undefined;
  const nonStrikerStats = nonStriker ? activeInningsState?.batters[nonStriker] : undefined;
  const bowlerStats = bowler ? activeInningsState?.bowlers[bowler] : undefined;

  const runsRequired =
    target !== null && score ? Math.max(0, target - score.runs) : null;
  const totalBalls = match.overs * 6;
  const ballsBowled = activeInningsState?.legalBalls ?? 0;
  const ballsRemaining = Math.max(0, totalBalls - ballsBowled);

  const scoreText = score ? `${score.runs}/${score.wickets}` : '--/-';

  return (
    <section className="scoreboard scoreboard--sticky" aria-label="Live scoreboard">
      <h1 className="sr-only">{match.title}</h1>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div className="scoreboard__inner">
        <div className="scoreboard__top">
          <div className="scoreboard__teams">
            <span>{match.teamA.code}</span>
            <span className="scoreboard__vs">vs</span>
            <span>{match.teamB.code}</span>
            <span className="scoreboard__innings-tag">
              {innings === 1 ? '1st Innings' : '2nd Innings'}
            </span>
          </div>

          <div
            className={`conn-pill conn-pill--${connectionState}`}
            role="status"
            aria-label={`Feed status: ${CONNECTION_LABELS[connectionState]}`}
          >
            <span className="conn-pill__dot" aria-hidden="true" />
            <span>{CONNECTION_LABELS[connectionState]}</span>
          </div>
        </div>

        <div className="scoreboard__main">
          <div className="scoreboard__score-group">
            <span className="scoreboard__batting-code">{battingCode}</span>
            <DigitFlipText value={scoreText} />
            <div className="scoreboard__meta">
              <span>{score ? `${score.overs} / ${match.overs} ov` : `-- / ${match.overs} ov`}</span>
              <span>CRR {score ? score.runRate.toFixed(2) : '0.00'}</span>
            </div>
          </div>

          {target !== null && (
            <div className="scoreboard__target">
              Target {target}
              {runsRequired !== null && runsRequired > 0 && ballsRemaining > 0
                ? ` · Need ${runsRequired} off ${ballsRemaining} balls`
                : ''}
            </div>
          )}
        </div>

        {scorecard?.matchCompleted && scorecard.resultText && (
          <div className="scoreboard__result">{scorecard.resultText}</div>
        )}

        <div className="scoreboard__bottom">
          <div className="over-strip" aria-label={`Over ${currentOverNumber} deliveries`}>
            <span className="over-strip__label">Over {currentOverNumber}</span>
            {currentOverBalls.map((b) => (
              <span
                key={b.seq}
                className={getBallChipClass(b)}
                title={`${b.overText}: ${formatBallChipLabel(b)}`}
              >
                {formatBallChipLabel(b)}
              </span>
            ))}
            {Array.from({ length: emptySlots }).map((_, idx) => (
              <span key={`empty-${idx}`} className="ball-chip ball-chip--empty" aria-hidden="true">
                ·
              </span>
            ))}
          </div>

          <div className="scoreboard__players">
            {striker && (
              <span className="scoreboard__player">
                <strong>{striker}*</strong>
                {strikerStats ? ` ${strikerStats.runs}(${strikerStats.balls})` : ''}
              </span>
            )}
            {nonStriker && nonStriker !== striker && (
              <span className="scoreboard__player">
                {nonStriker}
                {nonStrikerStats ? ` ${nonStrikerStats.runs}(${nonStrikerStats.balls})` : ''}
              </span>
            )}
            {bowler && (
              <span className="scoreboard__player">
                Bowl: <strong>{bowler}</strong>
                {bowlerStats
                  ? ` ${bowlerStats.overs}-${bowlerStats.runs}-${bowlerStats.wickets}`
                  : ''}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
