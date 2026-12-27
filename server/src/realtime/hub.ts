import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { Logger } from 'pino';
import { RingBuffer } from './ring.js';

export interface HubClient {
  ws: WebSocket;
  matchId: string;
  lastSent: number;
  isAlive: boolean;
}

export interface HubDataSource {
  matchExists: (matchId: string) => Promise<boolean>;
  getSnapshot: (matchId: string) => Promise<Record<string, unknown> | null>;
  getLatestSeq: (matchId: string) => Promise<number>;
  getBallsAfter: (matchId: string, sinceSeq: number, limit: number) => Promise<Array<{ seq: number; json: string }>>;
}

const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MB
const HEARTBEAT_MS = 25000;
const DB_PAGE_SIZE = 500;

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly rings = new Map<string, RingBuffer>();
  private readonly clients = new Map<string, Set<HubClient>>();
  private readonly dataSource: HubDataSource;
  private readonly logger: Logger;
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(dataSource: HubDataSource, logger: Logger) {
    this.dataSource = dataSource;
    this.logger = logger;
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });

    this.heartbeatTimer = setInterval(() => {
      for (const matchClients of this.clients.values()) {
        for (const client of matchClients) {
          if (!client.isAlive) {
            client.ws.terminate();
            matchClients.delete(client);
            continue;
          }
          client.isAlive = false;
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.ping();
          }
        }
      }
    }, HEARTBEAT_MS);
    this.heartbeatTimer.unref();
  }

  private getRing(matchId: string): RingBuffer {
    let ring = this.rings.get(matchId);
    if (!ring) {
      ring = new RingBuffer(1000);
      this.rings.set(matchId, ring);
    }
    return ring;
  }

  private getClientSet(matchId: string): Set<HubClient> {
    let set = this.clients.get(matchId);
    if (!set) {
      set = new Set<HubClient>();
      this.clients.set(matchId, set);
    }
    return set;
  }

  warmRing(matchId: string, entries: Array<{ seq: number; json: string }>): void {
    const ring = this.getRing(matchId);
    for (const entry of entries) {
      ring.push(entry.seq, entry.json);
    }
  }

  publishBall(matchId: string, seq: number, jsonString: string): void {
    const ring = this.getRing(matchId);
    ring.push(seq, jsonString);

    const matchClients = this.clients.get(matchId);
    if (!matchClients || matchClients.size === 0) return;

    for (const client of matchClients) {
      if (seq <= client.lastSent) {
        continue;
      }
      if (client.ws.readyState !== WebSocket.OPEN) {
        matchClients.delete(client);
        continue;
      }
      if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        this.logger.warn({ matchId }, 'Dropping slow WebSocket client (>1MB buffered)');
        client.ws.terminate();
        matchClients.delete(client);
        continue;
      }
      client.ws.send(jsonString);
      client.lastSent = seq;
    }
  }

  broadcastJson(matchId: string, jsonString: string): void {
    const matchClients = this.clients.get(matchId);
    if (!matchClients || matchClients.size === 0) return;

    for (const client of matchClients) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        matchClients.delete(client);
        continue;
      }
      if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        this.logger.warn({ matchId }, 'Dropping slow WebSocket client (>1MB buffered)');
        client.ws.terminate();
        matchClients.delete(client);
        continue;
      }
      client.ws.send(jsonString);
    }
  }

  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const matchId = url.searchParams.get('matchId');
      if (!matchId || matchId.trim().length === 0) {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const sinceParam = url.searchParams.get('since');
      let since: number | null = null;
      if (sinceParam !== null) {
        if (!/^\d+$/.test(sinceParam)) {
          socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        since = Number(sinceParam);
        if (!Number.isSafeInteger(since) || since < 0) {
          socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      }

      const exists = await this.dataSource.matchExists(matchId);
      if (!exists) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        void this.onConnection(ws, matchId, since);
      });
    } catch (err) {
      this.logger.error({ err }, 'WebSocket upgrade error');
      socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
      socket.destroy();
    }
  }

  private async onConnection(ws: WebSocket, matchId: string, since: number | null): Promise<void> {
    const client: HubClient = {
      ws,
      matchId,
      lastSent: 0,
      isAlive: true
    };

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (data) => {
      // Ignore client messages other than small pings
      const size = Array.isArray(data)
        ? data.reduce((acc, b) => acc + b.byteLength, 0)
        : data instanceof ArrayBuffer
          ? data.byteLength
          : Buffer.byteLength(data);
      if (size <= 256) {
        try {
          const text = data.toString().trim();
          if (text === 'ping' && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', ts: new Date().toISOString() }));
          }
        } catch {
          // Ignore malformed client messages
        }
      }
    });

    const cleanup = () => {
      this.clients.get(matchId)?.delete(client);
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    try {
      const ring = this.getRing(matchId);

      if (since === null) {
        const snapshot = await this.dataSource.getSnapshot(matchId);
        if (ws.readyState !== WebSocket.OPEN) return;
        const latestSeq = await this.dataSource.getLatestSeq(matchId);
        if (ws.readyState !== WebSocket.OPEN) return;

        // Synchronous handoff from here: no await before subscribe
        client.lastSent = latestSeq;
        if (snapshot) {
          ws.send(JSON.stringify({ type: 'snapshot', matchId, latestSeq, ...snapshot }));
        }
        this.getClientSet(matchId).add(client);
        return;
      }

      const latestDbSeq = await this.dataSource.getLatestSeq(matchId);
      if (ws.readyState !== WebSocket.OPEN) return;

      let lastSent = since > latestDbSeq ? latestDbSeq : since;

      // Page from DB while older than ring buffer
      while (true) {
        const ringOldest = ring.oldestSeq();
        if (ringOldest !== null && lastSent >= ringOldest - 1) {
          break;
        }
        const batch = await this.dataSource.getBallsAfter(matchId, lastSent, DB_PAGE_SIZE);
        if (ws.readyState !== WebSocket.OPEN) return;
        if (batch.length === 0) {
          break;
        }
        for (const item of batch) {
          if (item.seq > lastSent) {
            ws.send(item.json);
            lastSent = item.seq;
          }
        }
        if (batch.length < DB_PAGE_SIZE) {
          break;
        }
      }

      // CRITICAL: Synchronous ring drain + subscribe with ZERO await in between
      const tail = ring.getAfter(lastSent);
      for (const item of tail) {
        if (item.seq > lastSent) {
          ws.send(item.json);
          lastSent = item.seq;
        }
      }
      client.lastSent = lastSent;
      ws.send(JSON.stringify({ type: 'replay_done', matchId, lastSeq: lastSent }));
      this.getClientSet(matchId).add(client);
    } catch (err) {
      this.logger.error({ err, matchId }, 'Error initializing WebSocket client');
      cleanup();
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Internal error');
      }
    }
  }

  async closeAll(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const matchClients of this.clients.values()) {
      for (const client of matchClients) {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.close(1012, 'Server restarting');
        }
      }
      matchClients.clear();
    }
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
