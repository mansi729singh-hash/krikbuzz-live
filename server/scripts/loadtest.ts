import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv: string[]) {
  let url = 'http://127.0.0.1:3001';
  let clients = 50;
  let seconds = 60;
  let out = 'loadtest-p1.json';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url' && argv[i + 1]) url = argv[++i].replace(/\/+$/, '');
    else if (argv[i] === '--clients' && argv[i + 1]) clients = Number(argv[++i]);
    else if (argv[i] === '--seconds' && argv[i + 1]) seconds = Number(argv[++i]);
    else if (argv[i] === '--out' && argv[i + 1]) out = argv[++i];
  }
  return { url, clients, seconds, out };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

interface ClientState {
  id: number;
  isReconnector: boolean;
  ws: WebSocket | null;
  lastSeq: number;
  receivedSeqs: number[];
  duplicates: number;
  outOfOrder: number;
  unexpectedDisconnects: number;
  intentionalDisconnect: boolean;
  reconnectSuccess: boolean;
  replayRecoveryMs: number | null;
}

async function measureClockOffsetMs(baseUrl: string): Promise<number> {
  const t0 = Date.now();
  const res = await fetch(`${baseUrl}/api/health`);
  const t1 = Date.now();
  const body = (await res.json()) as { time?: string };
  if (!body.time) return 0;
  const serverTime = Date.parse(body.time);
  const clientMid = (t0 + t1) / 2;
  return serverTime - clientMid;
}

async function main() {
  const { url, clients: totalClients, seconds, out } = parseArgs(process.argv.slice(2));
  const wsBase = url.replace(/^http/, 'ws');
  const clockOffsetMs = await measureClockOffsetMs(url);

  const initRes = await fetch(`${url}/api/matches/demo/balls?since=0`);
  const initData = (await initRes.json()) as { latestSeq: number };
  const startSeq = initData.latestSeq ?? 0;

  const clientStates: ClientState[] = Array.from({ length: totalClients }, (_, idx) => ({
    id: idx,
    isReconnector: idx < Math.min(10, totalClients),
    ws: null,
    lastSeq: startSeq,
    receivedSeqs: [],
    duplicates: 0,
    outOfOrder: 0,
    unexpectedDisconnects: 0,
    intentionalDisconnect: false,
    reconnectSuccess: false,
    replayRecoveryMs: null
  }));

  // Track live arrival timestamps per seq ONLY for continuously connected clients
  const liveLatenciesMs: number[] = [];
  const arrivalBySeq = new Map<number, number[]>();
  let snapshotLatestSeqs: number[] = [];

  const connectClient = (c: ClientState, since: number | null, onReplayDone?: () => void) => {
    const targetUrl =
      since === null ? `${wsBase}/ws?matchId=demo` : `${wsBase}/ws?matchId=demo&since=${since}`;
    const ws = new WebSocket(targetUrl);
    c.ws = ws;
    let replaying = since !== null;

    ws.on('message', (raw) => {
      const now = Date.now();
      const msg = JSON.parse(raw.toString()) as {
        type: string;
        seq?: number;
        ts?: string;
        latestSeq?: number;
      };

      if (msg.type === 'snapshot' && typeof msg.latestSeq === 'number') {
        snapshotLatestSeqs.push(msg.latestSeq);
        c.lastSeq = Math.max(c.lastSeq, msg.latestSeq);
        return;
      }

      if (msg.type === 'replay_done') {
        replaying = false;
        if (onReplayDone) onReplayDone();
        return;
      }

      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        if (c.receivedSeqs.includes(msg.seq)) {
          c.duplicates += 1;
          return;
        }
        if (c.receivedSeqs.length > 0 && msg.seq <= c.receivedSeqs[c.receivedSeqs.length - 1]) {
          c.outOfOrder += 1;
        }
        c.receivedSeqs.push(msg.seq);
        c.lastSeq = Math.max(c.lastSeq, msg.seq);

        // Record live latency ONLY for continuously connected clients receiving live deliveries
        if (!c.isReconnector && !replaying && msg.ts) {
          const serverTs = Date.parse(msg.ts);
          const adjustedNow = now + clockOffsetMs;
          const latency = Math.max(0, adjustedNow - serverTs);
          liveLatenciesMs.push(latency);

          const arr = arrivalBySeq.get(msg.seq) ?? [];
          arr.push(now);
          arrivalBySeq.set(msg.seq, arr);
        }
      }
    });

    ws.on('close', () => {
      if (!c.intentionalDisconnect) {
        c.unexpectedDisconnects += 1;
      }
    });

    ws.on('error', () => {
      if (!c.intentionalDisconnect) {
        c.unexpectedDisconnects += 1;
      }
    });
  };

  const startedAt = Date.now();
  // Connect all clients using since=startSeq so TLS handshake latency never misses the first ball
  let initialReplayDoneCount = 0;
  await new Promise<void>((resolve) => {
    for (const c of clientStates) {
      connectClient(c, startSeq, () => {
        initialReplayDoneCount += 1;
        if (initialReplayDoneCount === totalClients) {
          resolve();
        }
      });
    }
  });

  // Wait 20s, then disconnect 10 clients for 8s, then reconnect with since
  const disconnectAtMs = Math.min(20000, Math.floor((seconds * 1000) / 3));
  const reconnectAfterMs = 8000;

  setTimeout(() => {
    for (const c of clientStates.filter((x) => x.isReconnector)) {
      c.intentionalDisconnect = true;
      c.ws?.close();
    }

    setTimeout(() => {
      for (const c of clientStates.filter((x) => x.isReconnector)) {
        c.intentionalDisconnect = false;
        const reconnectStart = Date.now();
        connectClient(c, c.lastSeq, () => {
          c.reconnectSuccess = true;
          c.replayRecoveryMs = Date.now() - reconnectStart;
        });
      }
    }, reconnectAfterMs);
  }, disconnectAtMs);

  await new Promise((r) => setTimeout(r, seconds * 1000));
  const durationMs = Date.now() - startedAt;

  // Fetch authoritative endSeq BEFORE closing sockets so post-close balls are not counted as missing
  const endRes = await fetch(`${url}/api/matches/demo/balls?since=${startSeq}`);
  const endData = (await endRes.json()) as { balls: Array<{ seq: number }>; latestSeq: number };
  // Give in-flight broadcasts 300ms to arrive before closing
  await new Promise((r) => setTimeout(r, 300));

  for (const c of clientStates) {
    c.intentionalDisconnect = true;
    c.ws?.close();
  }

  const expectedSeqs = endData.balls.map((b) => b.seq);
  const expectedCount = expectedSeqs.length;

  let totalMissing = 0;
  let totalDuplicates = 0;
  let totalOutOfOrder = 0;
  let totalReceived = 0;
  let unexpectedDisconnects = 0;

  for (const c of clientStates) {
    const receivedSet = new Set(c.receivedSeqs);
    const missingForClient = expectedSeqs.filter((s) => !receivedSet.has(s)).length;
    totalMissing += missingForClient;
    totalDuplicates += c.duplicates;
    totalOutOfOrder += c.outOfOrder;
    totalReceived += c.receivedSeqs.length;
    unexpectedDisconnects += c.unexpectedDisconnects;
  }

  const sortedLat = [...liveLatenciesMs].sort((a, b) => a - b);
  let maxSpreadMs = 0;
  for (const times of arrivalBySeq.values()) {
    if (times.length > 1) {
      const spread = Math.max(...times) - Math.min(...times);
      if (spread > maxSpreadMs) maxSpreadMs = spread;
    }
  }

  const reconnectors = clientStates.filter((c) => c.isReconnector);
  const reconnectSuccessCount = reconnectors.filter((c) => c.reconnectSuccess).length;
  const recoveryTimes = reconnectors
    .map((c) => c.replayRecoveryMs)
    .filter((v): v is number => v !== null);
  const maxRecoveryMs = recoveryTimes.length > 0 ? Math.max(...recoveryTimes) : 0;

  const report = {
    timestamp: new Date().toISOString(),
    targetUrl: url,
    connectedClients: totalClients,
    continuousClients: clientStates.filter((c) => !c.isReconnector).length,
    reconnectorClients: reconnectors.length,
    expectedDeliveryCountPerClient: expectedCount,
    totalExpectedDeliveries: expectedCount * totalClients,
    totalReceivedDeliveries: totalReceived,
    missingDeliveries: totalMissing,
    duplicateDeliveries: totalDuplicates,
    outOfOrderDeliveries: totalOutOfOrder,
    liveLatencyMs: {
      samples: sortedLat.length,
      p50: percentile(sortedLat, 50),
      p95: percentile(sortedLat, 95),
      p99: percentile(sortedLat, 99),
      max: sortedLat.length > 0 ? sortedLat[sortedLat.length - 1] : 0
    },
    maxBroadcastSpreadMs: maxSpreadMs,
    reconnectionSuccessCount: reconnectSuccessCount,
    maxReplayRecoveryMs: maxRecoveryMs,
    unexpectedDisconnects,
    durationMs,
    pass:
      expectedCount > 0 &&
      totalMissing === 0 &&
      totalDuplicates === 0 &&
      totalOutOfOrder === 0 &&
      reconnectSuccessCount === reconnectors.length &&
      (sortedLat.length > 0 ? sortedLat[sortedLat.length - 1] < 1000 : false)
  };

  const evidenceDir = path.resolve(__dirname, '../../evidence');
  await fs.mkdir(evidenceDir, { recursive: true });
  const outPath = path.join(evidenceDir, out);
  await fs.writeFile(outPath, JSON.stringify(report, null, 2));

  console.log(JSON.stringify(report, null, 2));
  if (!report.pass) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
