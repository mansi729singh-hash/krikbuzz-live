import { useEffect, useState } from 'react';

interface MatchSummary {
  id: string;
  title: string;
  status: string;
  score?: {
    runs: number;
    wickets: number;
    overs: string;
    runRate: number;
  } | null;
}

export function App() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/matches')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => setMatches(data.matches ?? []))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Failed to load'));
  }, []);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 720, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>Krikbuzz Live</h1>
      <p>Backend core status check (P1 minimal shell).</p>
      {error && <p style={{ color: '#b3122a' }}>Error: {error}</p>}
      <ul>
        {matches.map((m) => (
          <li key={m.id}>
            <strong>{m.title}</strong> ({m.status})
            {m.score ? ` — ${m.score.runs}/${m.score.wickets} (${m.score.overs} ov, CRR ${m.score.runRate.toFixed(2)})` : ''}
          </li>
        ))}
      </ul>
    </main>
  );
}
