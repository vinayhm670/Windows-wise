import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { WebSocketServer } from 'ws';
import { RoomManager, type WsRole } from './roomManager.js';
import { DisasterStorage } from './storage.js';

function getArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function getLocalLanIps(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

const isDevMode = process.argv.includes('--dev');
const port = Number(getArgValue('--port') ?? process.env.PORT ?? (isDevMode ? 3001 : 3000));
const displayPort = isDevMode ? 3000 : port;

const app = express();
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptimeSec: Math.round(process.uptime()) });
});

app.get('/api/info', (_req, res) => {
  const ips = getLocalLanIps();
  res.json({
    ok: true,
    port: displayPort,
    lanUrls: ips.map((ip) => `http://${ip}:${displayPort}`),
    localUrl: `http://localhost:${displayPort}`,
    rooms: roomManager.getRoomsDebugSummary(),
  });
});

// In production/demo mode (`npm start`), serve the built Vite React frontend
const distClientDir = path.resolve(import.meta.dirname, '..', 'dist', 'client');
if (!isDevMode && fs.existsSync(distClientDir)) {
  app.use(express.static(distClientDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distClientDir, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const dbPath = path.resolve(import.meta.dirname, 'data', 'disaster-monitor.db');
const storage = new DisasterStorage(dbPath);
const roomManager = new RoomManager(storage);

wss.on('connection', (ws, req) => {
  const url = new URL(req.url ?? '/ws', `http://${req.headers.host ?? 'localhost'}`);
  const roomParam = url.searchParams.get('room') ?? 'DEMO';
  const roleParam = url.searchParams.get('role');
  const role: WsRole =
    roleParam === 'sender' || roleParam === 'receiver' || roleParam === 'solo'
      ? roleParam
      : 'solo';

  const { peer } = roomManager.join(ws, roomParam, role);

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const buf = Buffer.isBuffer(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data as ArrayBuffer);
      roomManager.handleBinaryChunk(peer, buf);
    } else {
      roomManager.handleControlMessage(peer, data.toString());
    }
  });

  ws.on('close', () => {
    roomManager.leave(peer);
  });
});

// Check missing heartbeats once per second
setInterval(() => {
  roomManager.tickSilentMonitors();
}, 1_000);

server.listen(port, () => {
  const ips = getLocalLanIps();
  console.log(`[ShortWindow Server] listening on http://localhost:${port} (dual-stack IPv4+IPv6)`);
  if (ips.length > 0) {
    console.log(`[Two-Laptop URL] Laptop A can open: http://${ips[0]}:${displayPort}`);
  }
});
