# Krikbuzz Live — Architecture

## 1. High-Level Architecture

Krikbuzz Live is deployed as a single Node.js 22+ service that serves the compiled React SPA (`web/dist`), the Express REST API (`/api/*`), and the plain WebSocket hub (`/ws`), backed by PostgreSQL (schema `krik`).

```mermaid
flowchart LR
  Browser["Browser (React 18 SPA)"] -->|HTTPS REST & Static| Express["Express API (server)"]
  Browser <-->|Plain WebSocket /ws| Hub["WsHub + RingBuffer (1000 balls)"]
  subgraph RenderService["Node.js Service (Render Frankfurt)"]
    Express
    Hub
    Sim["MatchSimulator (2.5s tick)"]
    AI["AI Services (Budget + Fallback)"]
  end
  Sim -->|1. Transactional Commit| DB[("PostgreSQL (schema: krik)")]
  Sim -->|2. Post-Commit Publish| Hub
  Sim -.->|Non-Blocking Queue| AI
  AI -.->|Commentary WS| Hub
  Express --> DB
  AI -->|OpenAI-compat HTTP| Providers["Gemini Primary / Groq Fallback"]
```

---

## 2. Frontend Architecture (`web/`)

- **Stack:** React 18, TypeScript (strict), Vite 6, React Router v6, plain CSS with custom properties (`web/src/styles/tokens.css`), and self-hosted fonts (`@fontsource/barlow-condensed` for tabular scores and `@fontsource/hind` for UI copy).
- **Centralized API Client (`web/src/lib/api.ts`):** Uses same-origin `/api/*` paths, attaches `Authorization: Bearer <token>`, parses `Retry-After` headers on `429`, and triggers session-expiry cleanup on unexpected `401` responses.
- **Real-Time Hook (`web/src/hooks/useMatchFeed.ts`):**
  - Fetches initial REST state (`GET /api/matches/:id`, `/scorecard`, `/balls?since=0`).
  - Guards against stale REST responses overwriting newer WebSocket state using a monotonic `lastSeqRef`.
  - Connects to same-origin `ws://` or `wss://` at `/ws?matchId=<id>&since=<lastSeq>`.
  - Deduplicates deliveries via `seenSeqsRef`, triggers REST catch-up (`/balls?since=`) on sequence gaps, reconnects with exponential backoff + jitter (`500 ms` to `10,000 ms`), and recovers on browser `online` and `visibilitychange` events.
  - Cleans up sockets and timers safely under React Strict Mode.
- **Responsive & Accessible UI:** Sticky scoreboard (`#123B2D`) with digit-flip tiles and 6-ball over strip, `aria-live="polite"` score announcements on completed overs and wickets, bottom tab bar below `1024px`, 3-column layout from `1024px`, and horizontally scrollable scorecard tables.

---

## 3. Backend Architecture (`server/`)

- **HTTP & Security (`server/src/app.ts`):** Express with `trust proxy = 1`, Helmet security headers, `64kb` JSON body limit, `X-Request-Id` correlation, pino structured logging, JSON 404 for `/api/*`, and SPA fallback (`web/dist/index.html`).
- **Deterministic Cricket Scoring Engine (`server/src/sim/engine.ts`):**
  - Implemented as a pure reducer (`applyDelivery`) with zero I/O.
  - Models T10 rules: wides (1 extra, not legal, not ball faced, charged to bowler), no-balls (1 extra + bat runs, not legal, counts as ball faced, charged to bowler, only run-out possible), byes/leg-byes (legal, not charged to bowler), strike rotation on odd runs and over end, bowler max 2 overs and never consecutive overs, innings end at 10 wickets / 10 overs / target reached, and `runRate = (runs * 6) / legalBalls`.
- **Match Simulation Lifecycle & Lease (`server/src/sim/runner.ts`):**
  - Drift-corrected `2500 ms` tick (`SIM_TICK_MS`), serialized per match via an async mutex.
  - Uses `krik.sim_lease` (`holder`, `expires_at`) so overlapping deploy containers never produce duplicate balls for the same match.
  - Each delivery executes inside a single PostgreSQL transaction: inserts into `krik.balls` with monotonically increasing `seq`, updates `krik.match_loops.last_started_over`, settles predictions at over/innings end, and prunes old loops (retaining the newest 3,000 balls per match, never touching the active loop).
  - **Broadcast occurs strictly after `COMMIT`.** If a transaction fails, the simulator retries the same `seq` rather than publishing uncommitted state.
- **Restart Recovery:** On startup, the simulator loads the active `match_loops` row and replays its committed balls through `applyDelivery` to reconstruct in-memory `MatchState` and warm the WebSocket `RingBuffer`. `seq` never resets across loops.

---

## 4. PostgreSQL Persistence & Data Model

All tables reside in schema `krik` (`server/migrations/001_init.sql`), keeping them isolated from Supabase's `public` Data API.

```mermaid
erDiagram
  users {
    uuid id PK
    text email UK
    text name
    text password_hash
    text role
    timestamptz created_at
  }
  matches {
    text id PK
    text title
    jsonb team_a
    jsonb team_b
    int overs
    text status
    bool always_live
  }
  match_loops {
    bigserial id PK
    text match_id FK
    int loop_no
    text seed
    text status
    int innings
    int last_started_over
  }
  balls {
    text match_id PK
    int seq PK
    int loop_no
    int innings
    int over
    int legal_ball
    text striker
    text bowler
    int total_runs
    bool is_legal
    jsonb score_after
  }
  predictions {
    bigserial id PK
    uuid user_id FK
    text match_id FK
    int loop_no
    int innings
    int over
    text bucket
    text status
    int points
  }
  chat_messages {
    bigserial id PK
    text match_id FK
    uuid user_id FK
    text text
    text moderation
    timestamptz created_at
  }
  sim_lease {
    text match_id PK
    text holder
    timestamptz expires_at
  }
  ai_usage {
    date day PK
    text provider PK
    text purpose PK
    int calls
  }

  matches ||--o{ match_loops : "has loops"
  matches ||--o{ balls : "records"
  matches ||--o| sim_lease : "leased by"
  users ||--o{ predictions : "submits"
  matches ||--o{ predictions : "receives"
  users ||--o{ chat_messages : "sends"
  matches ||--o{ chat_messages : "hosts"
```

Additional supporting tables in `001_init.sql`: `commentary_cache(key, variant, text, model)`, `innings_summaries(match_id, loop_no, innings, summary, source)`, and `push_subscriptions` (reserved for future web push).

---

## 5. Realtime WebSocket Hub & Reconnection Handoff

`WsHub` (`server/src/realtime/hub.ts`) uses `ws` with `perMessageDeflate: false`, a 25 s ping/pong heartbeat, and drops slow consumers whose `bufferedAmount` exceeds 1 MB.

**Gap-Free Reconnect Handoff:**
1. Client connects to `/ws?matchId=<id>&since=<N>` (`since` validated as non-negative integer; `400` otherwise, `404` for unknown match).
2. If `N` is older than the 1,000-ball in-memory `RingBuffer`, the hub pages from `krik.balls` in batches of 500 until `lastSent >= ring.oldestSeq() - 1`.
3. **Synchronous handoff (zero `await` between ring drain and `subscribe`):** Node.js single-threaded execution drains `ring.getAfter(lastSent)`, sends `{"type":"replay_done","matchId":...,"lastSeq":...}`, and registers the client in the live broadcast set atomically—preventing any ball from slipping between replay and live subscription.
4. Live broadcasts skip any client where `ball.seq <= client.lastSent`.

---

## 6. Predictions, Leaderboard, Chat & AI Guardrails

- **Predictions & Settlement (`server/src/predictions/`):**
  - `POST /api/matches/:id/predictions` validates `innings` (`1|2`), `over` (`1..10`), and `bucket` (`0-5`, `6-10`, `11+`).
  - Both prediction insertion and the first delivery of an over acquire `SELECT ... FOR UPDATE` on the active `krik.match_loops` row. If `requestedGlobalOver <= loop.last_started_over`, the server returns `409 OVER_LOCKED`. Duplicate user predictions hit the unique constraint `(user_id, match_id, loop_no, innings, over)` and return `409 ALREADY_PREDICTED`.
  - At over/innings completion, predictions are settled transactionally: exact bucket = `10` pts, adjacent bucket = `3` pts, otherwise `0` pts; unbowled overs become `void`. Post-commit, `over_result` and `leaderboard` are broadcast over WebSocket.
  - Leaderboard aggregates match totals (top 50, ties broken by earliest achievement) and omits user emails.
- **Chat Moderation & Rate Limiting (`server/src/chat/routes.ts`, `server/src/ai/moderation.ts`):**
  - `POST /api/matches/:id/chat` validates `1..280` chars, then enforces a per-user `5 messages / 10 s` sliding-window limit **before any `await`** (blocked messages still count toward the limit; `429` includes `Retry-After`).
  - Local filter normalizes Unicode (NFKC), strips leetspeak/repeated characters/spacing, checks English/Hindi/Hinglish abuse terms while preserving benign cricket phrases (e.g., `"killer shot"`, `"smashed him"`), and falls back to a 2.5 s LLM moderation call when needed.
- **AI Commentary & Grounded Ask (`server/src/ai/`):**
  - Uses one OpenAI-compatible HTTP client (`Gemini` primary, `Groq` fallback) with atomic daily quotas tracked in `krik.ai_usage`.
  - **Commentary:** Never blocks the 2.5 s ball loop. Cache misses (`striker | bowler | outcome`) are queued in batches; until cached, template lines (`source: "template"`) are emitted. AI lines containing digits, unknown player names, or `>160` chars are rejected.
  - **Grounded Ask (`POST /api/matches/:id/ask`):** Rate-limited to `10 req/min` per user/IP (`max 200 chars`). The server builds a flat fact map from `MatchState`. The LLM returns `{"answerable": true, "template": "..."}` using `{{fact_key}}` placeholders only. Any LLM template containing digits, number words, raw player names, or unknown keys is rejected by the server, falling back to a deterministic 12-pattern matcher or a calm refusal (`answerable: false`).

---

## 7. Security & Production Deployment

- **Auth:** Native `bcrypt` (cost 10), `role` stripped from signup body (always `'fan'`), `requireAdmin` verifies `role = 'admin'` from PostgreSQL on every admin request, login rate-limited (`10` failures / `15 min` per IP+email).
- **Deployment (`render.yaml`):** Single Render free web service (Frankfurt) + Supabase PostgreSQL (West EU Ireland, Session Pooler port `5432`). `server/src/db.ts` strips `sslmode` from `DATABASE_URL` and configures `ssl` explicitly using `DATABASE_CA` so strict TLS verification succeeds against Supabase's certificate.
- **Scalability Limits & Future Plan:** A single Node.js instance handles the current T10 simulation and 50+ concurrent WebSocket clients comfortably. At 100k+ concurrent fans, single-process socket memory and fan-out bandwidth become the bottleneck; the planned horizontal scaling path introduces a `Bus` interface backed by Redis pub/sub for WebSocket fan-out across multiple stateless socket nodes while keeping one leased ball producer.

---

## 8. Key Technical Decisions

| Decision | Choice | Rationale |
|---|---|---|
| **Database** | PostgreSQL (`pg` + SQL migrations) | Transactional `FOR UPDATE` locking, unique constraints for duplicate predictions, and durable `balls` replay without ORM overhead. |
| **Realtime Protocol** | Plain WebSocket (`ws`) at `/ws` | Required by contract; avoids Socket.IO framing so standard WebSocket clients and load tests connect directly. |
| **Scoring Engine** | Pure deterministic reducer (`engine.ts`) | Eliminates floating/browser drift; enables exact golden-vector unit tests and deterministic restart replay from `krik.balls`. |
| **Prediction Locking** | Server-side `FOR UPDATE` + DB unique key | Prevents race conditions at over boundaries and concurrent duplicate submissions that client-side checks cannot stop. |
| **Simulator Ownership** | DB-backed `krik.sim_lease` | Prevents overlapping Render deploy instances from producing duplicate balls for the same match. |
| **Deployment Topology** | Single-instance monolith (API + WS + SPA) | Same-origin REST/WS eliminates CORS complexity and fits Render free-tier constraints. |
| **AI Commentary** | Batched cache + template fallback | Respects strict free-tier daily AI quotas while keeping the 2.5 s live ball loop completely non-blocking. |
| **Grounded Ask** | Server-generated facts + placeholder templates | Guarantees the AI cannot hallucinate or invent match numbers; server fills every digit and player name. |
| **Fallback Responses** | Local moderation, template commentary, keyword Ask | Keeps every route functional and responsive even when external LLM keys are exhausted or invalid. |
| **Redis** | Deferred | Single-instance `RingBuffer` + `WsHub` meets all latency and 50-client targets; Redis pub/sub is only needed for multi-instance fan-out. |
