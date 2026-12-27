import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { BrandBallIcon } from './Icons';

export function Header() {
  const { user, logout } = useAuth();
  const location = useLocation();

  return (
    <header className="app-header">
      <div className="app-header__inner">
        <Link to="/" className="brand-link">
          <span className="brand-mark">
            <BrandBallIcon />
          </span>
          <span>Krikbuzz Live</span>
        </Link>

        <nav className="header-nav" aria-label="Primary">
          <Link to="/match/demo" className="header-nav__link">
            Live Match
          </Link>
          {user?.role === 'admin' && (
            <Link to="/admin" className="header-nav__link">
              Admin
            </Link>
          )}
          {user ? (
            <div className="header-user">
              <span className="header-user__name" title={user.name}>
                {user.name}
              </span>
              <button
                type="button"
                className="btn btn--ghost-light"
                onClick={logout}
              >
                Log out
              </button>
            </div>
          ) : (
            <>
              <Link
                to="/login"
                state={{ from: location.pathname }}
                className="header-nav__link"
              >
                Log in
              </Link>
              <Link
                to="/signup"
                state={{ from: location.pathname }}
                className="header-nav__link header-nav__link--cta"
              >
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
