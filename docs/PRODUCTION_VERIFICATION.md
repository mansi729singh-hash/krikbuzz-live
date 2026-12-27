# Krikbuzz Live — Production Verification Report

## 1. Deployment Summary

| Field | Value |
|---|---|
| **Production URL** | `https://krikbuzz-live-azje.onrender.com` |
| **Direct Live Match URL** | `https://krikbuzz-live-azje.onrender.com/match/demo` |
| **Tested Deployment Commit** | `87587d8` (`feat: complete Krikbuzz Live with AI commentary, live scoring, predictions, leaderboard and moderated chat`) |
| **Verification Date** | `2026-12-27` (UTC timestamps `17:21:15Z` – `17:22:16Z`) |
| **Production Environment** | Render Free Web Service (`frankfurt`, Node.js 22+) + Supabase PostgreSQL (`West EU Ireland`, Session Pooler port `5432`, TLS verified) |

---

## 2. API Contract Verification (`evidence/contract-p4.7-prod.txt`)

All 15 contract checks passed against `https://krikbuzz-live-azje.onrender.com` (including `wss://` WebSocket upgrade and replay):

| # | Endpoint / Channel | Expected Behavior | Observed Result |
|---|---|---|---|
| 1 | `GET /api/health` | `200`, `status: "ok"` | **PASS** (`200 status=ok`) |
| 2 | `POST /api/auth/signup` | `201`, JWT token + `fan` role | **PASS** (`201 token+fan role`) |
| 3 | `POST /api/auth/login` | `200`, JWT token | **PASS** (`200 token`) |
| 4 | `GET /api/auth/me` | `200`, authenticated user profile | **PASS** (`200`) |
| 5 | `GET /api/matches` | `200`, match list (`demo`, `practice`) | **PASS** (`200 (2 matches)`) |
| 6 | `GET /api/matches/demo` | `200`, match detail + `score` + `nextPrediction` | **PASS** (`200`) |
| 7 | `GET /api/matches/demo/scorecard` | `200`, innings 1 & 2 scorecard | **PASS** (`200`) |
| 8 | `GET /api/matches/demo/balls?since=0` | `200`, ordered ball history | **PASS** (`200 (500 balls)`) |
| 9 | `POST /api/matches/practice/simulate` | `401` anonymous, `403` fan | **PASS** (`401 anon, 403 fan`) |
| 10 | `WS /ws?matchId=demo&since=0` | `wss://` connect + `replay_done`/`ball` | **PASS** (`connected + replay_done/ball`) |
| 11 | `POST /api/matches/demo/predictions` | `201`, prediction persisted | **PASS** (`201`) |
| 12 | `GET /api/matches/demo/predictions/me` | `200`, user predictions | **PASS** (`200`) |
| 13 | `GET /api/matches/demo/leaderboard` | `200`, ranked leaderboard | **PASS** (`200 (1 entries)`) |
| 14 | `GET` / `POST /api/matches/demo/chat` | `201` post + `200` history | **PASS** (`201 post + 200 get`) |
| 15 | `POST /api/matches/demo/ask` | `200`, grounded answer payload | **PASS** (`200 answerable=true`) |

---

## 3. 50-Client WebSocket Load Test (`evidence/loadtest-p4.7-prod.json`)

### Methodology (`server/scripts/loadtest.ts`)
- **Clock Synchronization:** Measures client-to-server clock offset via `GET /api/health` (`serverTime - clientMidpoint`).
- **Connection & Windowing:** Opens `50` concurrent `wss://` connections to `/ws?matchId=demo&since=<startSeq>`, waits for all 50 clients to emit `replay_done`, and fixes `windowStartSeq` (`1320`).
- **Continuous vs. Reconnecting Split:** `40` clients stay continuously connected for the full `60` s window (`durationMs: 61413`). `10` clients intentionally disconnect at `20` s, stay offline for `8` s, and reconnect with `?since=<lastSeq>`.
- **Close & Bounds:** At `60` s, all sockets close before querying `latestSeq` (`windowEndSeq: 1344`), ensuring post-window deliveries are excluded (`postWindowDeliveries: 0`).
- **Latency Measurement:** Computed as `Math.max(0, arrivalNow + clockOffsetMs - Date.parse(ball.ts))` across the `40` continuous clients (`960` samples).

### Production Latency Table

| Metric | Value (ms) |
|---|---|
| **Samples** | `960` (40 continuous clients × 24 in-window deliveries) |
| **P50 (Median)** | `435.5 ms` |
| **P95** | `471.5 ms` |
| **P99** | `475.5 ms` |
| **Maximum** | `479.5 ms` |
| **Max Broadcast Spread** | `48 ms` |

### Delivery Integrity & Reconnection Results

| Check | Result |
|---|---|
| **In-Window Sequence Range** | `seq 1320` → `seq 1344` (`24` deliveries/client) |
| **Expected vs. Received Deliveries** | `1200 / 1200` (`100%`) |
| **Missing Deliveries** | `0` |
| **Duplicate Deliveries** | `0` |
| **Out-of-Order Deliveries** | `0` |
| **Unexpected Disconnects** | `0` |
| **Reconnection Success** | `10 / 10` |
| **Max Replay Recovery Time** | `790 ms` |
| **Pre-Window Replay Count** | `50` (1 initial `replay_done` sequence check per client; excluded from in-window count) |
| **Overall Pass** | `true` |

---

## 4. Production AI Verification (`_plan/STATUS.md` & `evidence/`)

- **Commentary Distribution (`GET /api/matches/demo/balls?since=0`):** Out of `500` sampled deliveries on production, **`182 / 500`** carried AI-labelled commentary (`commentary.source === "ai"`), while the remaining **`318 / 500`** deliveries used deterministic templates (`commentary.source === "template"`), confirming non-blocking cache warm-up and fallback behavior.
- **Grounded Ask & Refusal (`evidence/browser-verify-p4.7-prod.json`, `evidence/prod-06-ask-answer.png`, `evidence/prod-07-ask-refusal.png`, `_plan/STATUS.md`):**
  - Answerable match questions returned grounded answers with supporting match fact pills (`source: "fallback"` observed in `_plan/STATUS.md`; `POST /api/matches/demo/ask` returned `200 answerable=true` in `contract-p4.7-prod.txt`).
  - Out-of-scope / unsupported questions were calmly refused (`source: "refusal"`).
- **Chat Moderation (`evidence/browser-verify-p4.7-prod.json`, `evidence/prod-05-chat-blocked.png`):** Abusive input was rejected (`422`) and the typed message remained preserved in the input field.
- **Groq Fallback:** Not independently triggered in production without altering live production configuration.

---

## 5. Browser, Responsive & Accessibility Audit (`evidence/browser-verify-p4.7-prod.json`)

Tested live against `https://krikbuzz-live-azje.onrender.com` with Playwright + `axe-core` (`timestamp: 2026-12-27T17:22:16.878Z`):

| Check | Result | Evidence |
|---|---|---|
| **Console Errors / Failed Requests** | `0` console errors, `0` failed requests | `browser-verify-p4.7-prod.json` |
| **Accessibility (`axe-core`)** | `0` violations on `/` and `/match/demo` | `browser-verify-p4.7-prod.json` |
| **360 px Viewport (Mobile)** | `scrollWidth: 360`, `innerWidth: 360` (`0` overflow) | `prod-08-mobile-360.png` |
| **768 px Viewport (Tablet)** | `scrollWidth: 768`, `innerWidth: 768` (`0` overflow) | `browser-verify-p4.7-prod.json` |
| **1440 px Viewport (Desktop)** | `scrollWidth: 1440`, `innerWidth: 1440` (`0` overflow), `6` over chips, distinct batters | `prod-02-desktop-live.png` |
| **User Flows Verified Live** | Homepage, Signup, Prediction, Scorecard, Blocked Chat, Ask Answer, Ask Refusal, Direct `/match/demo` Refresh, Logout & Login | `prod-01` through `prod-08` |

---

## 6. Known Limitations

1. **Free-Tier Sleep:** Render free-tier web services sleep after 15 minutes without inbound HTTP traffic unless kept warm by an external uptime ping; cold-start requests can briefly return `502` while waking.
2. **Single-Instance Topology:** One Node.js process serves HTTP, WebSockets, and the `demo` simulator (safe for 50+ clients; multi-instance horizontal scaling would require a Redis pub/sub `Bus`).
3. **Ball History Retention:** PostgreSQL prunes completed loops to retain the newest `3,000` balls per match.
4. **AI Quota & Fallback:** Free-tier daily AI budgets (`krik.ai_usage`) cap external LLM calls; once exhausted or timed out, commentary and Ask fall back to deterministic templates and keyword matching.
5. **Groq Failover & Post-Freeze Features:** Groq runtime failover was not triggered in production, and Voice Ask (added after `87587d8`) is verified via mocked `jsdom` tests only rather than live hardware microphone capture.

---

## 7. Exact Reproducible Testing Commands

Run from the repository root (`Node.js >= 22`, `npm ci` completed):

```bash
# 1. Verify all REST + WebSocket contracts against production
npm run contract -- --url https://krikbuzz-live-azje.onrender.com

# 2. Run 50-client, 60-second WebSocket load & reconnect test against production
npm run loadtest -- --url https://krikbuzz-live-azje.onrender.com --clients 50 --seconds 60 --out loadtest-verify.json

# 3. Run local typecheck, backend suite, frontend suite, and production build
npm run typecheck
npm test
npm --workspace=web run test
npm run build
```
