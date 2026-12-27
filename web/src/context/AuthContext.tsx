import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  apiClient,
  getStoredToken,
  setStoredToken,
  setUnauthorizedHandler
} from '../lib/api';
import type { PublicUser } from '../types/api';

interface AuthContextValue {
  user: PublicUser | null;
  loading: boolean;
  sessionExpired: boolean;
  clearSessionExpired: () => void;
  login: (email: string, password: string) => Promise<PublicUser>;
  signup: (email: string, name: string, password: string) => Promise<PublicUser>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(getStoredToken()));
  const [sessionExpired, setSessionExpired] = useState(false);

  const handleUnauthorized = useCallback(() => {
    const hadToken = Boolean(getStoredToken());
    setStoredToken(null);
    setUser(null);
    if (hadToken) {
      setSessionExpired(true);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized);
    return () => setUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    apiClient
      .getMe(controller.signal)
      .then((res) => {
        setUser(res.user);
        setSessionExpired(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setStoredToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiClient.login(email, password);
    setStoredToken(res.token);
    setUser(res.user);
    setSessionExpired(false);
    return res.user;
  }, []);

  const signup = useCallback(async (email: string, name: string, password: string) => {
    const res = await apiClient.signup(email, name, password);
    setStoredToken(res.token);
    setUser(res.user);
    setSessionExpired(false);
    return res.user;
  }, []);

  const logout = useCallback(() => {
    setStoredToken(null);
    setUser(null);
    setSessionExpired(false);
  }, []);

  const clearSessionExpired = useCallback(() => {
    setSessionExpired(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        sessionExpired,
        clearSessionExpired,
        login,
        signup,
        logout
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
