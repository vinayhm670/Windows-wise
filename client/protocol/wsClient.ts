import { decodeAck } from '../../shared/binaryFormat.js';
import type { AckFrame, RoomDashboardState } from '../../shared/types.js';

export type WsConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface RoomMetaInfo {
  room: string;
  senders: number;
  receivers: number;
  paired: boolean;
  highestCounters?: Record<number, number>;
}

export interface WsCallbacks {
  onStatusChange?: (status: WsConnectionStatus) => void;
  onRoomMeta?: (meta: RoomMetaInfo) => void;
  onDashboardState?: (state: RoomDashboardState) => void;
  onAck?: (ack: AckFrame) => void;
}

/**
 * Lightweight WebSocket client shared by Sender, Receiver, and Solo views.
 * Binary frames carry encrypted telemetry layers (up) and 6-byte binary ACKs (down).
 * Text JSON frames are strictly for room pairing, window lifecycle markers, and dashboard UI sync.
 */
export class ShortWindowWsClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private closedManually = false;
  private role: 'sender' | 'receiver' | 'solo';
  private room: string;
  private callbacks: WsCallbacks;

  constructor(
    role: 'sender' | 'receiver' | 'solo',
    room: string,
    callbacks: WsCallbacks
  ) {
    this.role = role;
    this.room = room;
    this.callbacks = callbacks;
  }

  connect(): void {
    this.closedManually = false;
    this.openSocket();
  }

  private openSocket(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatusChange?.('connecting');
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws?room=${encodeURIComponent(this.room)}&role=${encodeURIComponent(this.role)}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.callbacks.onStatusChange?.('connected');
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const ack = decodeAck(event.data);
        if (ack) {
          this.callbacks.onAck?.(ack);
        }
        return;
      }

      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data) as {
            type: string;
            room?: string;
            senders?: number;
            receivers?: number;
            paired?: boolean;
            highestCounters?: Record<number, number>;
            state?: RoomDashboardState;
          };
          if (msg.type === 'room_meta' && msg.room !== undefined) {
            this.callbacks.onRoomMeta?.({
              room: msg.room,
              senders: msg.senders ?? 0,
              receivers: msg.receivers ?? 0,
              paired: Boolean(msg.paired),
              highestCounters: msg.highestCounters,
            });
          } else if (msg.type === 'dashboard_state' && msg.state) {
            this.callbacks.onDashboardState?.(msg.state);
          }
        } catch {
          // Ignore malformed JSON control messages
        }
      }
    };

    ws.onclose = () => {
      this.callbacks.onStatusChange?.('disconnected');
      if (!this.closedManually) {
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), 1500);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  sendBinary(bytes: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(bytes);
    return true;
  }

  sendControl(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  disconnect(): void {
    this.closedManually = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
