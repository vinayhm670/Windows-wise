import { decodeAck } from '../../shared/binaryFormat.js';
import { DecisionEngine } from '../../shared/decisionEngine.js';
import type { AckFrame, RoomDashboardState } from '../../shared/types.js';

export type WsConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface RoomMetaInfo {
  room: string;
  senders: number;
  receivers: number;
  paired: boolean;
  highestCounters?: Record<number, number>;
  transportMode?: 'websocket' | 'vercel_local';
}

export interface WsCallbacks {
  onStatusChange?: (status: WsConnectionStatus) => void;
  onRoomMeta?: (meta: RoomMetaInfo) => void;
  onDashboardState?: (state: RoomDashboardState) => void;
  onAck?: (ack: AckFrame) => void;
}

/**
 * WebSocket client shared by Sender, Receiver, and Solo views.
 * - On local Node / Render / Railway: connects via real WebSockets (/ws).
 * - On Vercel serverless (no persistent WS server unless customWsUrl / VITE_WS_URL is provided):
 *   seamlessly falls back to the in-browser DecisionEngine loopback so Solo Demo,
 *   Flood 10-17, SWBP binary/AES-128-GCM, and Disaster Dashboard work live with zero errors.
 */
export class ShortWindowWsClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private closedManually = false;
  private role: 'sender' | 'receiver' | 'solo';
  private room: string;
  private customWsUrl?: string;
  private callbacks: WsCallbacks;
  private wsFailCount = 0;

  // In-browser loopback engine for Vercel static/serverless hosting
  private localEngine: DecisionEngine | null = null;
  private localRxBuffer = new Uint8Array(0);
  private localSilentTimer: number | null = null;

  constructor(
    role: 'sender' | 'receiver' | 'solo',
    room: string,
    callbacks: WsCallbacks,
    customWsUrl?: string
  ) {
    this.role = role;
    this.room = room;
    this.callbacks = callbacks;
    this.customWsUrl = customWsUrl?.trim() || undefined;
  }

  async connect(): Promise<void> {
    this.closedManually = false;

    const envWsUrl = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_WS_URL;
    const explicitBackend = this.customWsUrl || envWsUrl;

    if (!explicitBackend) {
      // Check if running on a Vercel serverless deployment (/api/info returns serverless: true)
      try {
        const res = await fetch('/api/info');
        if (res.ok) {
          const info = (await res.json()) as { serverless?: boolean };
          if (info.serverless) {
            this.activateLocalEngine();
            return;
          }
        }
      } catch {
        // Proceed to try WebSocket directly
      }
    }

    if (!this.closedManually) {
      this.openSocket(explicitBackend);
    }
  }

  private activateLocalEngine(): void {
    if (this.closedManually || this.localEngine) return;
    this.localEngine = new DecisionEngine(this.room);
    this.localRxBuffer = new Uint8Array(0);

    this.callbacks.onStatusChange?.('connected');
    this.callbacks.onRoomMeta?.({
      room: this.room,
      senders: 1,
      receivers: this.role === 'solo' ? 1 : 0,
      paired: this.role === 'solo',
      highestCounters: this.localEngine.getHighestCounters(),
      transportMode: 'vercel_local',
    });
    this.callbacks.onDashboardState?.(this.localEngine.getSnapshot());

    this.localSilentTimer = window.setInterval(() => {
      if (!this.localEngine) return;
      const alerts = this.localEngine.checkSilentDevices(Date.now());
      if (alerts.length > 0) {
        this.callbacks.onDashboardState?.(this.localEngine.getSnapshot());
      }
    }, 1000);
  }

  private buildWsUrl(explicitBackend?: string): string {
    const query = `room=${encodeURIComponent(this.room)}&role=${encodeURIComponent(this.role)}`;
    if (explicitBackend) {
      let base = explicitBackend.replace(/\/+$/, '');
      if (base.startsWith('http://')) base = `ws://${base.slice(7)}`;
      else if (base.startsWith('https://')) base = `wss://${base.slice(8)}`;
      else if (!base.startsWith('ws://') && !base.startsWith('wss://')) base = `wss://${base}`;
      return base.endsWith('/ws') ? `${base}?${query}` : `${base}/ws?${query}`;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws?${query}`;
  }

  private openSocket(explicitBackend?: string): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatusChange?.('connecting');
    const url = this.buildWsUrl(explicitBackend);
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.wsFailCount = 0;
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
              transportMode: 'websocket',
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
      if (this.localEngine) return;
      this.callbacks.onStatusChange?.('disconnected');
      this.wsFailCount++;
      if (!this.closedManually) {
        if (!explicitBackend && this.wsFailCount >= 2) {
          this.activateLocalEngine();
          return;
        }
        this.reconnectTimer = window.setTimeout(() => this.openSocket(explicitBackend), 1500);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  sendBinary(bytes: Uint8Array): boolean {
    if (this.localEngine) {
      const combined = new Uint8Array(this.localRxBuffer.byteLength + bytes.byteLength);
      combined.set(this.localRxBuffer, 0);
      combined.set(bytes, this.localRxBuffer.byteLength);
      this.localRxBuffer = combined;

      let processedAny = false;
      while (this.localRxBuffer.byteLength > 0) {
        const expectedLen = DecisionEngine.expectedLayerSizeFromPrefix(this.localRxBuffer);
        if (expectedLen === null) {
          const badFrame = this.localRxBuffer;
          this.localRxBuffer = new Uint8Array(0);
          const outcome = this.localEngine.processFrame(badFrame);
          for (const ackBytes of outcome.ackBytesList) {
            const decoded = decodeAck(ackBytes);
            if (decoded) this.callbacks.onAck?.(decoded);
          }
          processedAny = true;
          break;
        }
        if (this.localRxBuffer.byteLength < expectedLen) break;
        const frame = this.localRxBuffer.slice(0, expectedLen);
        this.localRxBuffer = this.localRxBuffer.slice(expectedLen);
        const outcome = this.localEngine.processFrame(frame);
        for (const ackBytes of outcome.ackBytesList) {
          const decoded = decodeAck(ackBytes);
          if (decoded) this.callbacks.onAck?.(decoded);
        }
        processedAny = true;
      }
      if (processedAny) {
        this.callbacks.onDashboardState?.(this.localEngine.getSnapshot());
      }
      return true;
    }

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(bytes);
    return true;
  }

  sendControl(payload: Record<string, unknown>): boolean {
    if (this.localEngine) {
      const type = payload.type;
      if (type === 'register_device' && typeof payload.deviceId === 'number') {
        this.localEngine.registerDevice(payload.deviceId);
        return true;
      }
      if (type === 'window_open' && typeof payload.windowId === 'string') {
        this.localRxBuffer = new Uint8Array(0);
        this.localEngine.openWindow(payload.windowId);
        this.callbacks.onDashboardState?.(this.localEngine.getSnapshot());
        return true;
      }
      if (type === 'window_close' && typeof payload.windowId === 'string') {
        if (this.localRxBuffer.byteLength > 0) {
          const partial = this.localRxBuffer;
          this.localRxBuffer = new Uint8Array(0);
          const outcome = this.localEngine.processFrame(partial);
          for (const ackBytes of outcome.ackBytesList) {
            const decoded = decodeAck(ackBytes);
            if (decoded) this.callbacks.onAck?.(decoded);
          }
        }
        this.localEngine.closeWindow(payload.windowId);
        this.callbacks.onDashboardState?.(this.localEngine.getSnapshot());
        return true;
      }
      if (type === 'set_silent_timeout' && typeof payload.timeoutMs === 'number') {
        this.localEngine.setSilentTimeoutMs(payload.timeoutMs);
        this.callbacks.onDashboardState?.(this.localEngine.getSnapshot());
        return true;
      }
      if (type === 'reset_room') {
        this.localRxBuffer = new Uint8Array(0);
        this.localEngine.reset();
        this.callbacks.onDashboardState?.(this.localEngine.getSnapshot());
        return true;
      }
      return true;
    }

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
    if (this.localSilentTimer !== null) {
      window.clearInterval(this.localSilentTimer);
      this.localSilentTimer = null;
    }
    this.localEngine = null;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
