import WebSocket from 'ws';

function parseArgs(argv: string[]): { url: string } {
  let url = 'http://127.0.0.1:3001';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url' && argv[i + 1]) {
      url = argv[i + 1].replace(/\/+$/, '');
      i++;
    }
  }
  return { url };
}

interface CheckResult {
  name: string;
  status: 'PASS' | 'FAIL' | 'DEFERRED';
  detail: string;
}

async function main() {
  const { url } = parseArgs(process.argv.slice(2));
  const results: CheckResult[] = [];

  const check = async (name: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      results.push({ name, status: 'PASS', detail });
    } catch (err) {
      results.push({
        name,
        status: 'FAIL',
        detail: err instanceof Error ? err.message : String(err)
      });
    }
  };

  await check('GET /api/health', async () => {
    const res = await fetch(`${url}/api/health`);
    const body = (await res.json()) as { status?: string };
    if (res.status !== 200 || body.status !== 'ok') {
      throw new Error(`Expected 200 {status:"ok"}, got ${res.status} ${JSON.stringify(body)}`);
    }
    return '200 status=ok';
  });

  let fanToken = '';
  const uniqueEmail = `contract-${Date.now()}@example.com`;

  await check('POST /api/auth/signup', async () => {
    const res = await fetch(`${url}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, name: 'Contract Fan', password: 'password123', role: 'admin' })
    });
    const body = (await res.json()) as { token?: string; user?: { role?: string } };
    if (res.status !== 201 || !body.token || body.user?.role !== 'fan') {
      throw new Error(`Unexpected signup response ${res.status}`);
    }
    fanToken = body.token;
    return '201 token+fan role';
  });

  await check('POST /api/auth/login', async () => {
    const res = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, password: 'password123' })
    });
    const body = (await res.json()) as { token?: string };
    if (res.status !== 200 || !body.token) {
      throw new Error(`Unexpected login response ${res.status}`);
    }
    return '200 token';
  });

  await check('GET /api/auth/me', async () => {
    const res = await fetch(`${url}/api/auth/me`, {
      headers: { authorization: `Bearer ${fanToken}` }
    });
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    return '200';
  });

  await check('GET /api/matches', async () => {
    const res = await fetch(`${url}/api/matches`);
    const body = (await res.json()) as { matches?: Array<{ id: string }> };
    if (res.status !== 200 || !body.matches?.some((m) => m.id === 'demo')) {
      throw new Error(`Missing demo match in ${res.status}`);
    }
    return `200 (${body.matches.length} matches)`;
  });

  await check('GET /api/matches/demo', async () => {
    const res = await fetch(`${url}/api/matches/demo`);
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    return '200';
  });

  await check('GET /api/matches/demo/scorecard', async () => {
    const res = await fetch(`${url}/api/matches/demo/scorecard`);
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    return '200';
  });

  await check('GET /api/matches/demo/balls?since=0', async () => {
    const res = await fetch(`${url}/api/matches/demo/balls?since=0`);
    const body = (await res.json()) as { balls?: unknown[] };
    if (res.status !== 200 || !Array.isArray(body.balls)) {
      throw new Error(`Expected 200 balls array, got ${res.status}`);
    }
    return `200 (${body.balls.length} balls)`;
  });

  await check('POST /api/matches/practice/simulate (auth enforcement)', async () => {
    const anon = await fetch(`${url}/api/matches/practice/simulate`, { method: 'POST' });
    const fan = await fetch(`${url}/api/matches/practice/simulate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${fanToken}` }
    });
    if (anon.status !== 401 || fan.status !== 403) {
      throw new Error(`Expected 401/403, got ${anon.status}/${fan.status}`);
    }
    return '401 anon, 403 fan';
  });

  await check('WS /ws?matchId=demo&since=0', async () => {
    const wsUrl = url.replace(/^http/, 'ws') + '/ws?matchId=demo&since=0';
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('WebSocket timeout'));
      }, 5000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string };
        if (msg.type === 'replay_done' || msg.type === 'ball') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    return 'connected + replay_done/ball';
  });

  await check('POST /api/matches/demo/predictions', async () => {
    const mRes = await fetch(`${url}/api/matches/demo`);
    const mBody = (await mRes.json()) as { nextPrediction?: { innings: number; over: number } | null };
    const target = mBody.nextPrediction ?? { innings: 2, over: 10 };
    const res = await fetch(`${url}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${fanToken}`
      },
      body: JSON.stringify({ innings: target.innings, over: target.over, bucket: '6-10' })
    });
    if (res.status !== 201 && res.status !== 409) {
      throw new Error(`Expected 201 or 409, got ${res.status}`);
    }
    return `${res.status}`;
  });

  await check('GET /api/matches/demo/predictions/me', async () => {
    const res = await fetch(`${url}/api/matches/demo/predictions/me`, {
      headers: { authorization: `Bearer ${fanToken}` }
    });
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    return '200';
  });

  await check('GET /api/matches/demo/leaderboard', async () => {
    const res = await fetch(`${url}/api/matches/demo/leaderboard`);
    const body = (await res.json()) as { leaderboard?: unknown[] };
    if (res.status !== 200 || !Array.isArray(body.leaderboard)) {
      throw new Error(`Expected 200 leaderboard array, got ${res.status}`);
    }
    return `200 (${body.leaderboard.length} entries)`;
  });

  await check('GET/POST /api/matches/demo/chat', async () => {
    const postRes = await fetch(`${url}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${fanToken}`
      },
      body: JSON.stringify({ text: 'Great match!' })
    });
    if (postRes.status !== 201) throw new Error(`Expected 201, got ${postRes.status}`);
    const getRes = await fetch(`${url}/api/matches/demo/chat`);
    if (getRes.status !== 200) throw new Error(`Expected 200 on GET, got ${getRes.status}`);
    return '201 post + 200 get';
  });

  await check('POST /api/matches/demo/ask', async () => {
    const res = await fetch(`${url}/api/matches/demo/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'What is the current score?' })
    });
    const body = (await res.json()) as { answerable?: boolean; answer?: string };
    if (res.status !== 200 || body.answerable !== true || !body.answer) {
      throw new Error(`Expected 200 answerable=true, got ${res.status}`);
    }
    return '200 answerable=true';
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.status.padEnd(8)} | ${r.name} | ${r.detail}`);
    if (r.status === 'FAIL') failed++;
  }

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
