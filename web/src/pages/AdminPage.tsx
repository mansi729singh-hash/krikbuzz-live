import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiClient, ApiClientError } from '../lib/api';

export function AdminPage() {
  const { user, loading } = useAuth();
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (loading) {
    return (
      <main style={{ maxWidth: 640, margin: '32px auto', padding: '0 16px' }}>
        <div className="skeleton" style={{ height: 140 }} />
      </main>
    );
  }

  if (!user) {
    return (
      <main style={{ maxWidth: 520, margin: '32px auto', padding: '0 16px' }}>
        <div className="panel panel__body">
          <h1 style={{ marginTop: 0 }}>Authentication Required</h1>
          <p>Please log in with an administrator account to control the practice match.</p>
          <Link to="/login" state={{ from: '/admin' }} className="btn btn--primary">
            Log in
          </Link>
        </div>
      </main>
    );
  }

  if (user.role !== 'admin') {
    return (
      <main style={{ maxWidth: 520, margin: '32px auto', padding: '0 16px' }}>
        <div className="panel panel__body">
          <h1 style={{ marginTop: 0 }}>403 — Forbidden</h1>
          <p style={{ color: 'var(--color-ink-muted)' }}>
            Practice match controls are restricted to administrators.
          </p>
          <Link to="/match/demo" className="btn btn--primary">
            Back to Live Match
          </Link>
        </div>
      </main>
    );
  }

  const runAction = async (action: 'start' | 'stop' | 'ball') => {
    setBusy(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiClient.simulateMatch('practice', action);
      setStatusMsg(
        `Action "${res.action}" succeeded. Practice match running: ${res.running ? 'Yes' : 'No'}.`
      );
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Failed to execute simulation action.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main style={{ maxWidth: 640, margin: '32px auto', padding: '0 16px' }}>
      <div className="panel">
        <div className="panel__header">
          <h1 className="panel__title" style={{ fontSize: 22 }}>
            Practice Match Admin
          </h1>
          <Link to="/match/practice" className="btn btn--sm">
            View Practice Match
          </Link>
        </div>
        <div className="panel__body" style={{ display: 'grid', gap: 16 }}>
          <p style={{ margin: 0, color: 'var(--color-ink-muted)', fontSize: 14 }}>
            Control the <code>practice</code> match simulator. The <code>demo</code> match is always live.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => void runAction('start')}
            >
              Start Simulator
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void runAction('ball')}
            >
              Step 1 Ball
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={() => void runAction('stop')}
            >
              Stop Simulator
            </button>
          </div>

          {statusMsg && (
            <div className="notice notice--ok" role="status">
              <span>{statusMsg}</span>
            </div>
          )}

          {errorMsg && (
            <div className="notice notice--error" role="alert">
              <span>{errorMsg}</span>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
