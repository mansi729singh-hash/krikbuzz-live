import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { apiClient } from '../lib/api';
import type { LeaderboardEntry } from '../types/api';
import { RefreshIcon } from './Icons';
import './Panels.css';

interface LeaderboardProps {
  matchId: string;
  liveEntries: LeaderboardEntry[] | null;
  refreshNonce: number;
}

export function Leaderboard({ matchId, liveEntries, refreshNonce }: LeaderboardProps) {
  const { user } = useAuth();
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getLeaderboard(matchId);
      setEntries(res.leaderboard ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Leaderboard temporarily unavailable.');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void loadLeaderboard();
  }, [loadLeaderboard, refreshNonce]);

  useEffect(() => {
    if (liveEntries) {
      setEntries(liveEntries);
      setError(null);
      setLoading(false);
    }
  }, [liveEntries]);

  return (
    <section className="panel" aria-label="Prediction leaderboard">
      <div className="panel__header">
        <h2 className="panel__title">Leaderboard</h2>
      </div>

      {loading && entries.length === 0 ? (
        <div className="panel__body" aria-busy="true">
          <div className="skeleton" style={{ height: 120 }} />
        </div>
      ) : error && entries.length === 0 ? (
        <div className="panel__body">
          <div className="notice notice--warn" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn--sm" onClick={() => void loadLeaderboard()}>
              <RefreshIcon />
              Retry
            </button>
          </div>
        </div>
      ) : entries.length === 0 ? (
        <div className="panel__body" style={{ color: 'var(--color-ink-muted)', fontSize: 14 }}>
          No settled predictions yet. Lock a prediction to climb the board.
        </div>
      ) : (
        <ol className="lb-list">
          {entries.slice(0, 15).map((entry) => {
            const isMe =
              Boolean(entry.isMe) || Boolean(user && entry.userId && entry.userId === user.id);
            return (
              <li
                key={`${entry.rank}-${entry.name}`}
                className={`lb-row${isMe ? ' lb-row--me' : ''}`}
              >
                <span className="lb-row__rank">#{entry.rank}</span>
                <span className="lb-row__name">
                  {entry.name}
                  {isMe ? ' (You)' : ''}
                </span>
                <span className="lb-row__pts">{entry.points} pts</span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
