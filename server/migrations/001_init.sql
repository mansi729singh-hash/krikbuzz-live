CREATE SCHEMA IF NOT EXISTS krik;

CREATE TABLE IF NOT EXISTS krik.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS krik.matches (
  id text PRIMARY KEY,
  title text NOT NULL,
  team_a jsonb NOT NULL,
  team_b jsonb NOT NULL,
  overs int NOT NULL DEFAULT 10,
  status text NOT NULL DEFAULT 'live',
  always_live bool NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS krik.match_loops (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES krik.matches(id) ON DELETE CASCADE,
  loop_no int NOT NULL,
  seed text NOT NULL,
  status text NOT NULL DEFAULT 'live',
  innings int NOT NULL DEFAULT 1,
  last_started_over int NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  UNIQUE (match_id, loop_no)
);

CREATE TABLE IF NOT EXISTS krik.balls (
  match_id text NOT NULL REFERENCES krik.matches(id) ON DELETE CASCADE,
  seq int NOT NULL,
  loop_no int NOT NULL,
  innings int NOT NULL,
  over int NOT NULL,
  legal_ball int NOT NULL,
  striker text NOT NULL,
  non_striker text NOT NULL,
  bowler text NOT NULL,
  runs_bat int NOT NULL DEFAULT 0,
  extra_type text,
  extra_runs int NOT NULL DEFAULT 0,
  total_runs int NOT NULL DEFAULT 0,
  wicket_type text,
  player_out text,
  is_legal bool NOT NULL,
  score_after jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_balls_match_loop_seq
  ON krik.balls (match_id, loop_no, seq);

CREATE TABLE IF NOT EXISTS krik.predictions (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES krik.users(id) ON DELETE CASCADE,
  match_id text NOT NULL REFERENCES krik.matches(id) ON DELETE CASCADE,
  loop_no int NOT NULL,
  innings int NOT NULL CHECK (innings IN (1, 2)),
  over int NOT NULL CHECK (over >= 1 AND over <= 10),
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status text NOT NULL CHECK (status IN ('open', 'settled', 'void')) DEFAULT 'open',
  points int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, match_id, loop_no, innings, over)
);

CREATE INDEX IF NOT EXISTS idx_predictions_match_points
  ON krik.predictions (match_id, points);

CREATE TABLE IF NOT EXISTS krik.chat_messages (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES krik.matches(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES krik.users(id) ON DELETE CASCADE,
  text text NOT NULL,
  moderation text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS krik.commentary_cache (
  key text NOT NULL,
  variant int NOT NULL DEFAULT 1,
  text text NOT NULL,
  model text NOT NULL,
  PRIMARY KEY (key, variant)
);

CREATE TABLE IF NOT EXISTS krik.innings_summaries (
  match_id text NOT NULL REFERENCES krik.matches(id) ON DELETE CASCADE,
  loop_no int NOT NULL,
  innings int NOT NULL,
  summary jsonb NOT NULL,
  source text NOT NULL,
  PRIMARY KEY (match_id, loop_no, innings)
);

CREATE TABLE IF NOT EXISTS krik.ai_usage (
  day date NOT NULL,
  provider text NOT NULL,
  purpose text NOT NULL,
  calls int NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider, purpose)
);

CREATE TABLE IF NOT EXISTS krik.sim_lease (
  match_id text PRIMARY KEY REFERENCES krik.matches(id) ON DELETE CASCADE,
  holder text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS krik.push_subscriptions (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES krik.users(id) ON DELETE CASCADE,
  match_id text NOT NULL REFERENCES krik.matches(id) ON DELETE CASCADE,
  endpoint text UNIQUE NOT NULL,
  keys jsonb NOT NULL,
  remaining int NOT NULL DEFAULT 5
);
