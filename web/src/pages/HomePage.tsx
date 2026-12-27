import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiClient } from '../lib/api';
import type { MatchListItem } from '../types/api';
import { RefreshIcon } from '../components/Icons';

export function HomePage() {
  const [matches, setMatches] = useState<MatchListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMatches = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getMatches();
      setMatches(res.matches ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load matches.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMatches();
  }, [loadMatches]);

  return (
    <main style={{ maxWidth: 960, margin: '0 auto', padding: '24px 16px' }}>
      <div style={{ marginBottom: 20 }}>
        <h1
          style={{
            margin: 0,
            fontFamily: 'var(--font-display)',
            fontSize: 32,
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.02em'
          }}
        >
          Match Centre
        </h1>
        <p style={{ margin: '4px 0 0', color: 'var(--color-ink-muted)', fontSize: 15 }}>
          Live ball-by-ball scores, over predictions, fan chat, and grounded match Q&amp;A.
        </p>
      </div>

      {loading ? (
        <div style={{ display: 'grid', gap: 16 }} aria-busy="true" aria-label="Loading matches">
          <div className="panel" style={{ padding: 20 }}>
            <div className="skeleton" style={{ height: 84 }} />
          </div>
          <div className="panel" style={{ padding: 20 }}>
            <div className="skeleton" style={{ height: 84 }} />
          </div>
        </div>
      ) : error ? (
        <div className="notice notice--error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn--sm" onClick={() => void loadMatches()}>
            <RefreshIcon />
            Retry
          </button>
        </div>
      ) : matches.length === 0 ? (
        <div className="panel panel__body">No matches scheduled right now.</div>
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          {matches.map((m) => {
            const isLive = m.status === 'live' || m.alwaysLive;
            return (
              <article key={m.id} className="panel">
                <div className="panel__body" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
                  <div style={{ minWidth: 220, flex: '1 1 280px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                      <span
                        className="status-tag"
                        style={
                          isLive
                            ? {
                                backgroundColor: 'var(--color-ball-soft)',
                                borderColor: '#E3A7B0',
                                color: '#7D0A1B'
                              }
                            : undefined
                        }
                      >
                        {isLive ? 'Live' : m.status}
                      </span>
                      <span style={{ fontSize: 13, color: 'var(--color-ink-muted)' }}>
                        T{m.overs} Match
                      </span>
                    </div>

                    <h2
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-display)',
                        fontSize: 22,
                        fontWeight: 700,
                        letterSpacing: '0.01em'
                      }}
                    >
                      {m.teamA.name} ({m.teamA.code}) vs {m.teamB.name} ({m.teamB.code})
                    </h2>

                    {m.score ? (
                      <p
                        className="tabular"
                        style={{ margin: '8px 0 0', fontSize: 22, fontWeight: 700 }}
                      >
                        {m.score.runs}/{m.score.wickets}{' '}
                        <span style={{ fontSize: 16, fontWeight: 600, color: 'var(--color-ink-muted)' }}>
                          ({m.score.overs} ov · CRR {m.score.runRate.toFixed(2)})
                        </span>
                      </p>
                    ) : (
                      <p style={{ margin: '8px 0 0', fontSize: 14, color: 'var(--color-ink-muted)' }}>
                        Match idle — open to view details or start in Admin.
                      </p>
                    )}
                  </div>

                  <Link
                    to={`/match/${encodeURIComponent(m.id)}`}
                    className="btn btn--primary"
                  >
                    {isLive ? 'Watch Live' : 'Open Match'}
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
}
