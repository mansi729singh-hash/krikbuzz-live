import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <main style={{ maxWidth: 520, margin: '40px auto', padding: '0 16px' }}>
      <div className="panel panel__body">
        <h1
          style={{
            marginTop: 0,
            fontFamily: 'var(--font-display)',
            fontSize: 32,
            textTransform: 'uppercase'
          }}
        >
          404 — Page Not Found
        </h1>
        <p style={{ color: 'var(--color-ink-muted)' }}>
          The page you requested does not exist.
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <Link to="/" className="btn btn--primary">
            Match Centre
          </Link>
          <Link to="/match/demo" className="btn">
            Watch Live Match
          </Link>
        </div>
      </div>
    </main>
  );
}
