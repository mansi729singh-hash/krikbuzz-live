import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { EyeIcon, EyeOffIcon } from '../components/Icons';
import { useAuth } from '../context/AuthContext';
import { ApiClientError } from '../lib/api';

function AuthCard({
  title,
  subtitle,
  children
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <main style={{ maxWidth: 420, margin: '32px auto', padding: '0 16px' }}>
      <div className="panel">
        <div className="panel__header">
          <h1 className="panel__title" style={{ fontSize: 22 }}>
            {title}
          </h1>
        </div>
        <div className="panel__body">
          <p style={{ margin: '0 0 16px', fontSize: 14, color: 'var(--color-ink-muted)' }}>
            {subtitle}
          </p>
          {children}
        </div>
      </div>
    </main>
  );
}

export function LoginPage() {
  const { login, sessionExpired, clearSessionExpired } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/match/demo';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearSessionExpired();
    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await login(email.trim(), password);
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Login failed. Please check your connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCard
      title="Log In"
      subtitle="Sign in to submit over predictions and join live match chat."
    >
      {sessionExpired && (
        <div className="notice notice--warn" role="status" style={{ marginBottom: 14 }}>
          <span>Your session expired. Please log in again.</span>
        </div>
      )}

      {error && (
        <div className="notice notice--error" role="alert" style={{ marginBottom: 14 }}>
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate style={{ display: 'grid', gap: 14 }}>
        <div>
          <label htmlFor="login-email" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
            Email
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            className="text-input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div>
          <label htmlFor="login-password" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
            Password
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              required
              className="text-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
            />
            <button
              type="button"
              className="btn"
              onClick={() => setShowPassword((s) => !s)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              style={{ padding: '0 10px' }}
            >
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
        </div>

        <button type="submit" className="btn btn--primary" disabled={submitting}>
          {submitting ? 'Logging in...' : 'Log in'}
        </button>
      </form>

      <p style={{ margin: '16px 0 0', fontSize: 14, color: 'var(--color-ink-muted)' }}>
        New to Krikbuzz Live?{' '}
        <Link to="/signup" state={{ from }} style={{ fontWeight: 600, color: 'var(--color-board)' }}>
          Create an account
        </Link>
      </p>
    </AuthCard>
  );
}

export function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? '/match/demo';

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    if (!trimmedName) {
      setError('Please enter your display name.');
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await signup(trimmedEmail, trimmedName, password);
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Signup failed. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCard
      title="Create Account"
      subtitle="Join Krikbuzz Live to predict overs and climb the match leaderboard."
    >
      {error && (
        <div className="notice notice--error" role="alert" style={{ marginBottom: 14 }}>
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} noValidate style={{ display: 'grid', gap: 14 }}>
        <div>
          <label htmlFor="signup-name" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
            Display Name
          </label>
          <input
            id="signup-name"
            type="text"
            autoComplete="name"
            required
            maxLength={80}
            className="text-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div>
          <label htmlFor="signup-email" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
            Email
          </label>
          <input
            id="signup-email"
            type="email"
            autoComplete="email"
            required
            className="text-input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div>
          <label htmlFor="signup-password" style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>
            Password (min 6 characters)
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              id="signup-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={6}
              className="text-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
            />
            <button
              type="button"
              className="btn"
              onClick={() => setShowPassword((s) => !s)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              style={{ padding: '0 10px' }}
            >
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
        </div>

        <button type="submit" className="btn btn--primary" disabled={submitting}>
          {submitting ? 'Creating account...' : 'Sign up'}
        </button>
      </form>

      <p style={{ margin: '16px 0 0', fontSize: 14, color: 'var(--color-ink-muted)' }}>
        Already have an account?{' '}
        <Link to="/login" state={{ from }} style={{ fontWeight: 600, color: 'var(--color-board)' }}>
          Log in
        </Link>
      </p>
    </AuthCard>
  );
}
