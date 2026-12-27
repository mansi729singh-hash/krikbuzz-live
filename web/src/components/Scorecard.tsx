import { useState } from 'react';
import type { InningsState, ScorecardResponse } from '../types/api';
import { RefreshIcon } from './Icons';
import './Scorecard.css';

interface ScorecardProps {
  scorecard: ScorecardResponse | null;
  loading: boolean;
  onRetry: () => void;
}

function InningsView({ inn }: { inn: InningsState }) {
  const batters = inn.battingOrder
    .map((name) => inn.batters[name])
    .filter((b): b is NonNullable<typeof b> => Boolean(b));

  const bowlers = inn.bowlingOrder
    .map((name) => inn.bowlers[name])
    .filter((b): b is NonNullable<typeof b> => Boolean(b));

  const completedOvers = Math.floor(inn.legalBalls / 6);
  const oversStr = `${completedOvers}.${inn.legalBalls % 6}`;
  const crr = inn.legalBalls > 0 ? ((inn.runs * 6) / inn.legalBalls).toFixed(2) : '0.00';

  return (
    <div className="scorecard-section">
      <div>
        <h3 className="scorecard-heading">{inn.battingTeamName} Batting</h3>
        <div className="table-scroll">
          <table className="stats-table">
            <caption className="sr-only">{inn.battingTeamName} batting scorecard</caption>
            <thead>
              <tr>
                <th scope="col">Batter</th>
                <th scope="col">Dismissal</th>
                <th scope="col">R</th>
                <th scope="col">B</th>
                <th scope="col">4s</th>
                <th scope="col">6s</th>
                <th scope="col">SR</th>
              </tr>
            </thead>
            <tbody>
              {batters.map((b) => {
                const isNotOut = !b.out;
                const isOnCrease = b.name === inn.striker || b.name === inn.nonStriker;
                const sr = b.balls > 0 ? ((b.runs / b.balls) * 100).toFixed(1) : '0.0';
                return (
                  <tr key={b.name}>
                    <td className="stats-table__batter">
                      {b.name}
                      {b.name === inn.striker ? '*' : ''}
                    </td>
                    <td className="stats-table__dismissal">
                      {b.out ? b.dismissal ?? 'out' : isOnCrease ? 'not out' : 'not out'}
                    </td>
                    <td className="stats-table__num">{b.runs}</td>
                    <td className="stats-table__num">{b.balls}</td>
                    <td className="stats-table__num">{b.fours}</td>
                    <td className="stats-table__num">{b.sixes}</td>
                    <td className="stats-table__num">{isNotOut && b.balls === 0 ? '0.0' : sr}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="scorecard-summary-row">
        <div>
          <strong>Extras:</strong> {inn.extras.total} (wd {inn.extras.wide}, nb {inn.extras.noBall}, b{' '}
          {inn.extras.bye}, lb {inn.extras.legBye})
        </div>
        <div className="tabular">
          <strong>
            Total: {inn.runs}/{inn.wickets}
          </strong>{' '}
          ({oversStr} ov, CRR {crr})
        </div>
      </div>

      {inn.fallOfWickets.length > 0 && (
        <div>
          <h3 className="scorecard-heading">Fall of Wickets</h3>
          <div className="fow-list">
            {inn.fallOfWickets.map((fow) => (
              <span key={`${fow.wicket}-${fow.overText}`} className="fow-item">
                <strong className="tabular">
                  {fow.wicket}-{fow.score}
                </strong>{' '}
                ({fow.batter}, {fow.overText} ov)
              </span>
            ))}
          </div>
        </div>
      )}

      <div>
        <h3 className="scorecard-heading">{inn.bowlingTeamName} Bowling</h3>
        <div className="table-scroll">
          <table className="stats-table">
            <caption className="sr-only">{inn.bowlingTeamName} bowling figures</caption>
            <thead>
              <tr>
                <th scope="col">Bowler</th>
                <th scope="col">O</th>
                <th scope="col">R</th>
                <th scope="col">W</th>
                <th scope="col">Econ</th>
              </tr>
            </thead>
            <tbody>
              {bowlers.map((bw) => {
                const econ =
                  bw.legalBalls > 0 ? ((bw.runs * 6) / bw.legalBalls).toFixed(2) : '0.00';
                return (
                  <tr key={bw.name}>
                    <td className="stats-table__batter">
                      {bw.name}
                      {bw.name === inn.currentBowler ? '*' : ''}
                    </td>
                    <td className="stats-table__num">{bw.overs}</td>
                    <td className="stats-table__num">{bw.runs}</td>
                    <td className="stats-table__num">{bw.wickets}</td>
                    <td className="stats-table__num">{econ}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function Scorecard({ scorecard, loading, onRetry }: ScorecardProps) {
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(1);

  if (loading) {
    return (
      <section className="panel" aria-label="Scorecard" aria-busy="true">
        <div className="panel__header">
          <h2 className="panel__title">Scorecard</h2>
        </div>
        <div className="panel__body">
          <div className="skeleton" style={{ height: 220 }} />
        </div>
      </section>
    );
  }

  if (!scorecard) {
    return (
      <section className="panel" aria-label="Scorecard">
        <div className="panel__header">
          <h2 className="panel__title">Scorecard</h2>
        </div>
        <div className="panel__body">
          <div className="notice notice--error" role="alert">
            <span>Scorecard is temporarily unavailable.</span>
            <button type="button" className="btn btn--sm" onClick={onRetry}>
              <RefreshIcon />
              Retry
            </button>
          </div>
        </div>
      </section>
    );
  }

  const activeTab = selectedInnings === 2 && scorecard.innings2 ? 2 : 1;
  const activeInnings = activeTab === 2 && scorecard.innings2 ? scorecard.innings2 : scorecard.innings1;

  return (
    <section className="panel" aria-label="Scorecard">
      <div className="panel__header">
        <h2 className="panel__title">Full Scorecard</h2>
      </div>

      <div className="scorecard-tabs" role="tablist" aria-label="Innings selector">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 1}
          className="filter-btn"
          aria-pressed={activeTab === 1}
          onClick={() => setSelectedInnings(1)}
        >
          1st Innings ({scorecard.innings1.battingTeamCode})
        </button>
        {scorecard.innings2 && (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 2}
            className="filter-btn"
            aria-pressed={activeTab === 2}
            onClick={() => setSelectedInnings(2)}
          >
            2nd Innings ({scorecard.innings2.battingTeamCode})
          </button>
        )}
      </div>

      <InningsView inn={activeInnings} />
    </section>
  );
}
