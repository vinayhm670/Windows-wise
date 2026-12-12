import express from 'express';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { decodeAck, encodeLayer } from '../shared/binaryFormat.js';
import type { AckFrame, RoomDashboardState, TelemetryMessageInput } from '../shared/types.js';
import { ValueFirstPriorityQueue } from '../client/protocol/priorityQueue.js';
import { WindowStreamStepper } from '../client/protocol/windowGate.js';
import { RoomManager, type WsRole } from './roomManager.js';

function connectWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

describe('End-to-End Two-Peer WebSocket Binary Protocol', () => {
  let server: http.Server;
  let port: number;
  let roomManager: RoomManager;

  beforeAll(async () => {
    const app = express();
    server = http.createServer(app);
    const wss = new WebSocketServer({ server, path: '/ws' });
    roomManager = new RoomManager();

    wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const room = url.searchParams.get('room') ?? 'DEMO';
      const role = (url.searchParams.get('role') ?? 'solo') as WsRole;
      const { peer } = roomManager.join(ws, room, role);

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

      ws.on('close', () => roomManager.leave(peer));
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('pairs sender & receiver, streams 40 B/s binary chunks, handles 0.4s mid-layer cut, SOS & cancel', async () => {
    const senderWs = await connectWs(`ws://127.0.0.1:${port}/ws?room=HACK1&role=sender`);
    const receiverWs = await connectWs(`ws://127.0.0.1:${port}/ws?room=HACK1&role=receiver`);

    const acks: AckFrame[] = [];
    let latestState: RoomDashboardState | null = null;
    let paired = false;

    senderWs.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data as ArrayBuffer);
        const ack = decodeAck(buf);
        if (ack) acks.push(ack);
      } else {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'room_meta') paired = Boolean(msg.paired);
      }
    });

    receiverWs.on('message', (data, isBinary) => {
      if (!isBinary) {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'dashboard_state') latestState = msg.state;
      }
    });

    // Wait briefly for room_meta & initial state
    await new Promise((r) => setTimeout(r, 50));
    expect(paired).toBe(true);

    const queue = new ValueFirstPriorityQueue();
    const stepper = new WindowStreamStepper();

    // 1. Critical flood message (31 bytes) in a 0.4 s window at 40 B/s = 16 bytes
    const floodCrit: TelemetryMessageInput = {
      deviceId: 101,
      scenario: 0,
      counter: 1,
      replacesEarlier: false,
      eventCode: 13,
      band: 2,
      value: 210,
      ratePer10Min: 26,
      batteryPercent: 85,
      confirmed: true,
      minutesSinceStart: 12,
    };
    queue.enqueue(floodCrit);

    senderWs.send(JSON.stringify({ type: 'window_open', windowId: 'win-short' }));
    for (let tick = 0; tick < 8; tick++) {
      stepper.step(50, 40, queue, {
        corruptNextLayer: false,
        onConsumeCorruptFlag: () => {},
        onSendChunk: (chunk) => senderWs.send(chunk),
        onLayerStarted: () => {},
        onLayerFinished: () => {},
      });
    }
    stepper.closeWindow(queue);
    senderWs.send(JSON.stringify({ type: 'window_close', windowId: 'win-short' }));

    await new Promise((r) => setTimeout(r, 80));

    // Apply received ACKs to sender queue
    for (const ack of acks) {
      if (ack.ackCode >= 1 && ack.ackCode <= 3) {
        queue.acknowledgeLayer(ack.deviceId, ack.counter, ack.layerNumber as 1 | 2 | 3);
      }
    }

    expect(latestState).not.toBeNull();
    expect(latestState!.devices[101].eventCode).toBe(13);
    expect(latestState!.devices[101].layersReceived).toEqual({ 1: true, 2: false, 3: false });
    expect(latestState!.stats.totalFramesRejected).toBe(1); // 6-byte mid-layer Layer 2 cut discarded!
    expect(queue.peekNextUnsentLayer()?.layer).toBe(2); // Layer 2 stays queued!

    // 2. Open 2nd window (3.0 s) so Layer 2 and Layer 3 finish
    senderWs.send(JSON.stringify({ type: 'window_open', windowId: 'win-2' }));
    stepper.resetForNewWindow();
    for (let tick = 0; tick < 20; tick++) {
      stepper.step(50, 40, queue, {
        corruptNextLayer: false,
        onConsumeCorruptFlag: () => {},
        onSendChunk: (chunk) => senderWs.send(chunk),
        onLayerStarted: () => {},
        onLayerFinished: () => {},
      });
    }
    senderWs.send(JSON.stringify({ type: 'window_close', windowId: 'win-2' }));
    await new Promise((r) => setTimeout(r, 80));

    expect(latestState!.devices[101].layersReceived).toEqual({ 1: true, 2: true, 3: true });
    expect(latestState!.devices[101].value).toBe(210);

    // 3. Send SOS Lost (30) then Cancel (34)
    const sosLost: TelemetryMessageInput = {
      deviceId: 2041,
      scenario: 2,
      counter: 2,
      replacesEarlier: false,
      eventCode: 30,
      latitude: 12.9716,
      longitude: 77.5946,
      locationAgeMinutes: 8,
      accuracyBand: 1,
      moving: false,
      batteryLevel: 1,
      peopleCount: 1,
    };
    senderWs.send(JSON.stringify({ type: 'window_open', windowId: 'win-sos' }));
    senderWs.send(encodeLayer(sosLost, 1));
    senderWs.send(encodeLayer(sosLost, 2));
    senderWs.send(encodeLayer(sosLost, 3));
    senderWs.send(JSON.stringify({ type: 'window_close', windowId: 'win-sos' }));

    await new Promise((r) => setTimeout(r, 80));
    expect(latestState!.devices[2041].summaryText).toBe(
      'Lost: user 2041, last location 8 min ago, within about 30 m, stationary, one person, battery low'
    );

    const sosCancel: TelemetryMessageInput = {
      deviceId: 2041,
      scenario: 2,
      counter: 3,
      replacesEarlier: true,
      eventCode: 34,
    };
    senderWs.send(JSON.stringify({ type: 'window_open', windowId: 'win-cancel' }));
    senderWs.send(encodeLayer(sosCancel, 1));
    senderWs.send(JSON.stringify({ type: 'window_close', windowId: 'win-cancel' }));

    await new Promise((r) => setTimeout(r, 80));
    expect(latestState!.devices[2041].sosCancelled).toBe(true);
    expect(latestState!.devices[2041].alertLevel).toBe('normal');

    senderWs.close();
    receiverWs.close();
  });
});
