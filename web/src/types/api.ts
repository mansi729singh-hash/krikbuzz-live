export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
  };
}

export interface TeamInfo {
  code: string;
  name: string;
}

export interface ScoreSummary {
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
}

export interface NextPrediction {
  innings: 1 | 2;
  over: number;
}

export interface MatchListItem {
  id: string;
  title: string;
  teamA: TeamInfo;
  teamB: TeamInfo;
  overs: number;
  status: string;
  alwaysLive: boolean;
  score: ScoreSummary | null;
  nextPrediction: NextPrediction | null;
}

export interface MatchDetail extends MatchListItem {
  loopNo?: number;
  innings?: 1 | 2;
  striker?: string;
  nonStriker?: string;
  bowler?: string;
  target?: number | null;
}

export interface BatterStat {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlerStat {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
}

export interface FallOfWicket {
  wicket: number;
  score: number;
  overText: string;
  batter: string;
}

export interface InningsState {
  inningsNumber: 1 | 2;
  battingTeamCode: string;
  battingTeamName: string;
  bowlingTeamCode: string;
  bowlingTeamName: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overRuns: number[];
  extras: {
    wide: number;
    noBall: number;
    bye: number;
    legBye: number;
    total: number;
  };
  batters: Record<string, BatterStat>;
  battingOrder: string[];
  bowlers: Record<string, BowlerStat>;
  bowlingOrder: string[];
  striker: string;
  nonStriker: string;
  nextBatterIndex: number;
  currentBowler: string;
  lastBowler: string | null;
  fallOfWickets: FallOfWicket[];
  completed: boolean;
}

export interface ScorecardResponse {
  matchId: string;
  loopNo: number;
  currentInnings: 1 | 2;
  target: number | null;
  matchCompleted: boolean;
  resultText: string | null;
  innings1: InningsState;
  innings2: InningsState | null;
}

export interface BallAfterState {
  striker: string;
  nonStriker: string;
  bowler: string;
  strikerStats: { runs: number; balls: number };
  nonStrikerStats: { runs: number; balls: number };
  bowlerStats: { overs: string; runs: number; wickets: number };
}

export interface BallEvent {
  type: 'ball';
  matchId: string;
  loopNo?: number;
  seq: number;
  innings: 1 | 2;
  over: number;
  legalBall: number;
  overText: string;
  striker: string;
  nonStriker?: string;
  bowler: string;
  runsBat: number;
  extraType: string | null;
  extraRuns: number;
  totalRuns: number;
  wicket: string | null;
  isLegal: boolean;
  score: ScoreSummary;
  after?: BallAfterState;
  ts: string;
  commentary?: {
    text: string;
    source: 'ai' | 'template';
  };
}

export interface BallsHistoryResponse {
  balls: BallEvent[];
  oldestSeq: number;
  latestSeq: number;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface PredictionRecord {
  id?: string | number;
  matchId?: string;
  loopNo?: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: 'open' | 'settled' | 'void';
  points: number | null;
  actualRuns?: number | null;
  createdAt?: string;
}

export interface MyPredictionsResponse {
  predictions: PredictionRecord[];
  totalPoints?: number;
}

export interface LeaderboardEntry {
  rank: number;
  name: string;
  points: number;
  predictions: number;
  userId?: string;
  isMe?: boolean;
}

export interface LeaderboardResponse {
  leaderboard: LeaderboardEntry[];
}

export interface ChatMessage {
  id: string | number;
  matchId?: string;
  userId?: string;
  userName?: string;
  name?: string;
  text: string;
  createdAt?: string;
  ts?: string;
}

export interface ChatHistoryResponse {
  messages: ChatMessage[];
}

export interface AskFact {
  key: string;
  label?: string;
  value: string | number;
}

export interface AskResponse {
  answer: string;
  answerable: boolean;
  facts: AskFact[] | Record<string, string | number>;
  source: string;
}

export type FeedConnectionState =
  | 'connecting'
  | 'live'
  | 'catching-up'
  | 'reconnecting'
  | 'offline';

export interface WsSnapshotMessage {
  type: 'snapshot';
  matchId: string;
  latestSeq: number;
  loopNo?: number;
  innings?: 1 | 2;
  score?: ScoreSummary;
  striker?: string;
  nonStriker?: string;
  bowler?: string;
  target?: number | null;
  nextPrediction?: NextPrediction | null;
}

export interface WsCommentaryMessage {
  type: 'commentary';
  matchId?: string;
  seq: number;
  text: string;
  source: 'ai' | 'template';
}

export interface WsReplayDoneMessage {
  type: 'replay_done';
  matchId: string;
  lastSeq: number;
}

export interface WsChatMessage {
  type: 'chat';
  matchId?: string;
  id?: string | number;
  message?: ChatMessage;
  userName?: string;
  name?: string;
  text?: string;
  ts?: string;
  createdAt?: string;
}

export interface WsOverResultMessage {
  type: 'over_result';
  matchId?: string;
  loopNo?: number;
  innings: 1 | 2;
  over: number;
  runs?: number;
  actualRuns?: number;
  bucket?: PredictionBucket;
}

export interface WsLeaderboardMessage {
  type: 'leaderboard';
  matchId?: string;
  leaderboard: LeaderboardEntry[];
}

export interface WsInningsSummaryMessage {
  type: 'innings_summary';
  matchId?: string;
  innings: 1 | 2;
  summary: {
    lines?: string[];
    text?: string;
    highlights?: string[];
  };
  source?: string;
}

export interface WsMatchStartMessage {
  type: 'match_start';
  matchId: string;
  loopNo?: number;
}

export type WsServerMessage =
  | WsSnapshotMessage
  | BallEvent
  | WsReplayDoneMessage
  | WsCommentaryMessage
  | WsChatMessage
  | WsOverResultMessage
  | WsLeaderboardMessage
  | WsInningsSummaryMessage
  | WsMatchStartMessage
  | { type: 'pong'; ts: string };
