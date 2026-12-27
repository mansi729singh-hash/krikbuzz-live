import type {
  ApiErrorPayload,
  AskResponse,
  AuthResponse,
  BallsHistoryResponse,
  ChatHistoryResponse,
  ChatMessage,
  LeaderboardResponse,
  MatchDetail,
  MatchListItem,
  MyPredictionsResponse,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
  ScorecardResponse
} from '../types/api';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds: number | null = null
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const asNum = Number(header);
  if (Number.isFinite(asNum) && asNum > 0) {
    return Math.ceil(asNum);
  }
  const asDate = Date.parse(header);
  if (Number.isFinite(asDate)) {
    const diff = Math.ceil((asDate - Date.now()) / 1000);
    return diff > 0 ? diff : 1;
  }
  return null;
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = false, signal } = options;
  const headers: Record<string, string> = {};

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const token = getStoredToken();
  if (token && (auth || path.startsWith('/api/auth/me'))) {
    headers['Authorization'] = `Bearer ${token}`;
  } else if (auth && !token) {
    throw new ApiClientError(401, 'UNAUTHORIZED', 'Please log in to continue.');
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal
  });

  const retryAfterSeconds = res.status === 429 ? parseRetryAfter(res.headers.get('Retry-After')) : null;

  let json: unknown = null;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      json = await res.json();
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errBody = json as Partial<ApiErrorPayload> | null;
    const code = errBody?.error?.code ?? `HTTP_${res.status}`;
    const message =
      errBody?.error?.message ??
      (res.status === 404
        ? 'This feature is temporarily unavailable.'
        : res.status === 503 || res.status === 502
          ? 'Service temporarily unavailable. Please try again.'
          : `Request failed (HTTP ${res.status})`);

    if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/signup') {
      unauthorizedHandler?.();
    }

    throw new ApiClientError(res.status, code, message, retryAfterSeconds);
  }

  return json as T;
}

export const apiClient = {
  getMatches(signal?: AbortSignal): Promise<{ matches: MatchListItem[] }> {
    return request<{ matches: MatchListItem[] }>('/api/matches', { signal });
  },

  getMatch(matchId: string, signal?: AbortSignal): Promise<MatchDetail> {
    return request<MatchDetail>(`/api/matches/${encodeURIComponent(matchId)}`, { signal });
  },

  getScorecard(matchId: string, signal?: AbortSignal): Promise<ScorecardResponse> {
    return request<ScorecardResponse>(`/api/matches/${encodeURIComponent(matchId)}/scorecard`, {
      signal
    });
  },

  getBalls(matchId: string, since?: number, signal?: AbortSignal): Promise<BallsHistoryResponse> {
    const qs = since !== undefined ? `?since=${since}` : '';
    return request<BallsHistoryResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/balls${qs}`,
      { signal }
    );
  },

  signup(email: string, name: string, password: string): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/signup', {
      method: 'POST',
      body: { email, name, password }
    });
  },

  login(email: string, password: string): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: { email, password }
    });
  },

  getMe(signal?: AbortSignal): Promise<{ user: PublicUser }> {
    return request<{ user: PublicUser }>('/api/auth/me', { auth: true, signal });
  },

  submitPrediction(
    matchId: string,
    innings: 1 | 2,
    over: number,
    bucket: PredictionBucket
  ): Promise<{ prediction?: PredictionRecord }> {
    return request<{ prediction?: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        auth: true,
        body: { innings, over, bucket }
      }
    );
  },

  getMyPredictions(matchId: string, signal?: AbortSignal): Promise<MyPredictionsResponse> {
    return request<MyPredictionsResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
      { auth: true, signal }
    );
  },

  getLeaderboard(matchId: string, signal?: AbortSignal): Promise<LeaderboardResponse> {
    return request<LeaderboardResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
      { signal }
    );
  },

  getChat(matchId: string, signal?: AbortSignal): Promise<ChatHistoryResponse> {
    return request<ChatHistoryResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { signal }
    );
  },

  sendChat(
    matchId: string,
    text: string
  ): Promise<{ message?: ChatMessage }> {
    return request<{ message?: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        auth: true,
        body: { text }
      }
    );
  },

  askMatch(matchId: string, question: string): Promise<AskResponse> {
    return request<AskResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: { question }
    });
  },

  simulateMatch(
    matchId: string,
    action: 'start' | 'stop' | 'ball'
  ): Promise<{ matchId: string; action: string; running: boolean }> {
    return request<{ matchId: string; action: string; running: boolean }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        auth: true,
        body: { action }
      }
    );
  }
};
