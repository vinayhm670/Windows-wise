import { WebSocket } from 'ws';
import { DecisionAgent } from './decisionAgent.js';
import type { DisasterStorage } from './storage.js';
import type { RoomDashboardState } from '../shared/types.js';

export type WsRole = 'sender' | 'receiver' | 'solo';

export interface ClientPeer {
  ws: WebSocket;
  role: WsRole;
  room: string;
  rxBuffer: Uint8Array;
}

export interface RoomEntry {
  code: string;
  agent: DecisionAgent;
  peers: Set<ClientPeer>;
}

/**
 * Manages room pairing (optional room code so two laptops pair cleanly),
 * byte-stream framing per sender socket, binary ACK routing back to senders,
 * and dashboard state broadcasts to receivers.
 */
export class RoomManager {
  private rooms = new Map<string, RoomEntry>();
  private storage?: DisasterStorage;

  constructor(storage?: DisasterStorage) {
    this.storage = storage;
  }

  getOrCreateRoom(roomCode: string): RoomEntry {
    const normalized = (roomCode || 'DEMO').trim().toUpperCase() || 'DEMO';
    let entry = this.rooms.get(normalized);
    if (!entry) {
      entry = {
        code: normalized,
        agent: new DecisionAgent(normalized, 15_000, this.storage),
        peers: new Set(),
      };
      this.rooms.set(normalized, entry);
    }
    return entry;
  }

  join(ws: WebSocket, roomCode: string, role: WsRole): { room: RoomEntry; peer: ClientPeer } {
    const room = this.getOrCreateRoom(roomCode);
    const peer: ClientPeer = {
      ws,
      role,
      room: room.code,
      rxBuffer: new Uint8Array(0),
    };
    room.peers.add(peer);
    console.log(`[Room ${room.code}] ${role} connected (peers=${room.peers.size})`);
    this.broadcastRoomMeta(room);
    this.sendDashboardToPeer(peer, room.agent.getSnapshot());
    return { room, peer };
  }

  leave(peer: ClientPeer): void {
    const room = this.rooms.get(peer.room);
    if (!room) return;
    room.peers.delete(peer);
    console.log(`[Room ${room.code}] ${peer.role} disconnected (peers=${room.peers.size})`);
    this.broadcastRoomMeta(room);
  }

  /**
   * Appends incoming binary bytes from the Sender's 40 B/s window stream,
   * extracts complete layers as soon as their expected byte count arrives,
   * runs the DecisionAgent, sends binary ACKs back, and pushes dashboard state.
   */
  handleBinaryChunk(peer: ClientPeer, chunk: Uint8Array): void {
    const room = this.rooms.get(peer.room);
    if (!room) return;

    const combined = new Uint8Array(peer.rxBuffer.byteLength + chunk.byteLength);
    combined.set(peer.rxBuffer, 0);
    combined.set(chunk, peer.rxBuffer.byteLength);
    peer.rxBuffer = combined;

    let processedAny = false;
    while (peer.rxBuffer.byteLength > 0) {
      const expectedLen = DecisionAgent.expectedLayerSizeFromPrefix(peer.rxBuffer);
      if (expectedLen === null) {
        // Corrupt header byte: feed whole buffer to DecisionAgent to log rejection & clear
        const badFrame = peer.rxBuffer;
        peer.rxBuffer = new Uint8Array(0);
        const outcome = room.agent.processFrame(badFrame);
        this.sendAcksToSender(peer, outcome.ackBytesList);
        processedAny = true;
        break;
      }

      if (peer.rxBuffer.byteLength < expectedLen) {
        // Wait for remaining bytes of this layer while window stays open
        break;
      }

      const frame = peer.rxBuffer.slice(0, expectedLen);
      peer.rxBuffer = peer.rxBuffer.slice(expectedLen);
      const outcome = room.agent.processFrame(frame);
      console.log(
        `[Room ${room.code}] ${outcome.decision.action} dev=${outcome.deviceId ?? '?'} #${outcome.decision.counter ?? '?'} L${outcome.decision.layerNumber ?? '?'}: ${outcome.decision.reason}`
      );
      this.sendAcksToSender(peer, outcome.ackBytesList);
      processedAny = true;
    }

    if (processedAny) {
      this.broadcastDashboard(room);
    }
  }

  /**
   * Called when Sender sends a control notification that the window opened or closed.
   * If any partial layer bytes remain in rxBuffer when the window closes, they are
   * explicitly passed through DecisionAgent so the receiver discards & logs the mid-layer cut.
   */
  handleControlMessage(peer: ClientPeer, rawText: string): void {
    const room = this.rooms.get(peer.room);
    if (!room) return;

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === 'register_device' && typeof msg.deviceId === 'number') {
      room.agent.registerDevice(msg.deviceId);
      return;
    }

    if (msg.type === 'window_open' && typeof msg.windowId === 'string') {
      peer.rxBuffer = new Uint8Array(0);
      room.agent.openWindow(msg.windowId);
      this.broadcastDashboard(room);
      return;
    }

    if (msg.type === 'window_close' && typeof msg.windowId === 'string') {
      if (peer.rxBuffer.byteLength > 0) {
        const partialFrame = peer.rxBuffer;
        peer.rxBuffer = new Uint8Array(0);
        const outcome = room.agent.processFrame(partialFrame);
        this.sendAcksToSender(peer, outcome.ackBytesList);
      }
      room.agent.closeWindow(msg.windowId);
      this.broadcastDashboard(room);
      return;
    }

    if (msg.type === 'set_silent_timeout' && typeof msg.timeoutMs === 'number') {
      room.agent.setSilentTimeoutMs(msg.timeoutMs);
      this.broadcastDashboard(room);
      return;
    }

    if (msg.type === 'reset_room') {
      peer.rxBuffer = new Uint8Array(0);
      room.agent.reset();
      this.broadcastDashboard(room);
    }
  }

  tickSilentMonitors(): void {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      const silentDecisions = room.agent.checkSilentDevices(now);
      if (silentDecisions.length > 0) {
        this.broadcastDashboard(room);
      }
    }
  }

  private sendAcksToSender(peer: ClientPeer, ackBytesList: Uint8Array[]): void {
    if (peer.ws.readyState !== WebSocket.OPEN) return;
    for (const ackBytes of ackBytesList) {
      peer.ws.send(ackBytes, { binary: true });
    }
  }

  private sendDashboardToPeer(peer: ClientPeer, snapshot: RoomDashboardState): void {
    if (peer.ws.readyState !== WebSocket.OPEN) return;
    if (peer.role === 'receiver' || peer.role === 'solo') {
      peer.ws.send(JSON.stringify({ type: 'dashboard_state', state: snapshot }));
    }
  }

  private broadcastDashboard(room: RoomEntry): void {
    const snapshot = room.agent.getSnapshot();
    const payload = JSON.stringify({ type: 'dashboard_state', state: snapshot });
    for (const peer of room.peers) {
      if (peer.ws.readyState === WebSocket.OPEN && (peer.role === 'receiver' || peer.role === 'solo')) {
        peer.ws.send(payload);
      }
    }
  }

  private broadcastRoomMeta(room: RoomEntry): void {
    let senders = 0;
    let receivers = 0;
    for (const peer of room.peers) {
      if (peer.ws.readyState !== WebSocket.OPEN) continue;
      if (peer.role === 'sender') senders++;
      else if (peer.role === 'receiver') receivers++;
      else {
        senders++;
        receivers++;
      }
    }
    const paired = senders > 0 && receivers > 0;
    const msg = JSON.stringify({
      type: 'room_meta',
      room: room.code,
      senders,
      receivers,
      paired,
      highestCounters: room.agent.getHighestCounters(),
    });
    for (const peer of room.peers) {
      if (peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.send(msg);
      }
    }
  }

  getRoomsDebugSummary() {
    const out: Record<string, { senders: number; receivers: number; paired: boolean; devices: number[] }> = {};
    for (const [code, room] of this.rooms.entries()) {
      let senders = 0;
      let receivers = 0;
      for (const peer of room.peers) {
        if (peer.ws.readyState !== WebSocket.OPEN) continue;
        if (peer.role === 'sender') senders++;
        else if (peer.role === 'receiver') receivers++;
        else {
          senders++;
          receivers++;
        }
      }
      const snap = room.agent.getSnapshot();
      out[code] = {
        senders,
        receivers,
        paired: senders > 0 && receivers > 0,
        devices: Object.keys(snap.devices).map(Number),
      };
    }
    return out;
  }
}
