import { EVENT_CODEBOOK, getLayersRequiredForEvent } from '../../shared/codebook.js';
import type { EventCode, LayerNumber, PriorityTier, TelemetryMessageInput } from '../../shared/types.js';

export interface QueuedMessage {
  id: string; // packetId: `${deviceId}-${counter}`
  packetId: string;
  situationKey: string;
  deviceId: number;
  counter: number;
  eventCode: EventCode;
  priority: number;
  priorityTier: PriorityTier;
  createdAt: number;
  message: TelemetryMessageInput;
  // Ordered layers remaining to send/ack, e.g. [1, 2, 3] or [1, 2] on low battery
  requiredLayers: LayerNumber[];
  sentLayers: Set<LayerNumber>;
  ackedLayers: Set<LayerNumber>;
}

/**
 * Situations define when a newer message replaces an older unsent message
 * versus when two distinct situations coexist in priority order.
 */
export function getSituationKey(deviceId: number, eventCode: EventCode): string {
  if (eventCode === 10 || eventCode === 20) return `${deviceId}:heartbeat`;
  if (eventCode >= 11 && eventCode <= 13) return `${deviceId}:flood_alert`;
  if (eventCode >= 21 && eventCode <= 23) return `${deviceId}:air_alert`;
  if (eventCode >= 30 && eventCode <= 34) return `${deviceId}:sos_emergency`;
  if (eventCode === 35) return `${deviceId}:sos_checkin`;
  if (eventCode === 90) return `${deviceId}:sensor_fault`;
  return `${deviceId}:battery`;
}

/**
 * Value-first priority queue enforcing SWBP Layers 2 & 3:
 * 1. Manual SOS (100, CRITICAL) > Confirmed Danger (95, CRITICAL) > Early Warning (70, HIGH) > Normal Reading (40, MEDIUM) > Device Status (10, LOW).
 * 2. A newer message about the SAME situation replaces the older unsent one (filtering superseded routine readings).
 * 3. A MORE SERIOUS situation goes first and the older lower-priority one is HELD, not deleted.
 * 4. A routine heartbeat never pushes aside an unsent emergency.
 * 5. Never marks a message delivered without a valid receiver ACK; retains unacknowledged packets for retry.
 */
export class ValueFirstPriorityQueue {
  private items: QueuedMessage[] = [];
  private deliveredPacketIds = new Set<string>();

  enqueue(
    message: TelemetryMessageInput,
    options: { lowBatteryMode?: boolean; now?: number } = {}
  ): { item: QueuedMessage; replacedPrevious: boolean; skippedHeartbeat: boolean } {
    const def = EVENT_CODEBOOK[message.eventCode];
    const situationKey = getSituationKey(message.deviceId, message.eventCode);
    const now = options.now ?? Date.now();
    const packetId = `${message.deviceId}-${message.counter}`;

    // Rule: Routine heartbeat never pushes aside (or wastes bandwidth ahead of) an unsent emergency
    if (def.isHeartbeat) {
      const hasEmergencyForDevice = this.items.some(
        (existing) => existing.deviceId === message.deviceId && existing.priority > def.priority
      );
      if (hasEmergencyForDevice) {
        return {
          item: this.items[0],
          replacedPrevious: false,
          skippedHeartbeat: true,
        };
      }
    }

    const requiredLayers = getLayersRequiredForEvent(
      message.eventCode,
      Boolean(options.lowBatteryMode)
    );

    const existingIdx = this.items.findIndex((item) => item.situationKey === situationKey);
    const replacedPrevious = existingIdx !== -1;

    // Protect higher-priority unsent emergency packets: a lower-priority routine reading
    // cannot overwrite an already-queued emergency for the same device.
    if (replacedPrevious && this.items[existingIdx].priority > def.priority && def.priorityTier !== 'CRITICAL') {
      return {
        item: this.items[existingIdx],
        replacedPrevious: false,
        skippedHeartbeat: true,
      };
    }

    const normalizedMessage: TelemetryMessageInput = {
      ...message,
      replacesEarlier: message.replacesEarlier || replacedPrevious || message.eventCode === 34,
    };

    const nextItem: QueuedMessage = {
      id: packetId,
      packetId,
      situationKey,
      deviceId: message.deviceId,
      counter: message.counter,
      eventCode: message.eventCode,
      priority: def.priority,
      priorityTier: def.priorityTier,
      createdAt: now,
      message: normalizedMessage,
      requiredLayers,
      sentLayers: new Set(),
      ackedLayers: new Set(),
    };

    if (replacedPrevious) {
      this.items[existingIdx] = nextItem;
    } else {
      this.items.push(nextItem);
    }

    this.sortQueue();
    return { item: nextItem, replacedPrevious, skippedHeartbeat: false };
  }

  private sortQueue(): void {
    // Higher priority first; for ties, newest message first so fresh data wins
    this.items.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.createdAt - a.createdAt;
    });
  }

  /**
   * Returns the next unacknowledged layer to transmit: highest-priority situation first,
   * and within that message, Layer 1 -> Layer 2 -> Layer 3.
   */
  peekNextUnsentLayer(): { item: QueuedMessage; layer: LayerNumber } | null {
    this.sortQueue();
    for (const item of this.items) {
      for (const layer of item.requiredLayers) {
        if (!item.ackedLayers.has(layer) && !item.sentLayers.has(layer)) {
          return { item, layer };
        }
      }
    }
    return null;
  }

  markLayerSent(deviceId: number, counter: number, layer: LayerNumber): void {
    const item = this.items.find((i) => i.deviceId === deviceId && i.counter === counter);
    if (item) {
      item.sentLayers.add(layer);
    }
  }

  /**
   * When a window closes without an ACK for a layer, reset unacknowledged sentLayers
   * so they will be retried in the next window.
   */
  requeueUnackedOnWindowClose(): number {
    let requeued = 0;
    for (const item of this.items) {
      for (const layer of item.requiredLayers) {
        if (item.sentLayers.has(layer) && !item.ackedLayers.has(layer)) {
          item.sentLayers.delete(layer);
          requeued++;
        }
      }
    }
    return requeued;
  }

  /**
   * Marks a layer acknowledged by the receiver and removes the message ONLY once
   * all required layers have valid ACKs.
   */
  acknowledgeLayer(deviceId: number, counter: number, layer: LayerNumber): boolean {
    const idx = this.items.findIndex((i) => i.deviceId === deviceId && i.counter === counter);
    if (idx === -1) return false;
    const item = this.items[idx];
    item.ackedLayers.add(layer);
    item.sentLayers.add(layer);

    const allAcked = item.requiredLayers.every((req) => item.ackedLayers.has(req));
    if (allAcked) {
      this.deliveredPacketIds.add(item.packetId);
      this.items.splice(idx, 1);
    }
    return true;
  }

  /**
   * Receiver requested resend of a specific layer (ACK code 4) or integrity failed (ACK code 5).
   */
  requestResendLayer(deviceId: number, counter: number, layer: LayerNumber): boolean {
    const item = this.items.find((i) => i.deviceId === deviceId && i.counter === counter);
    if (!item) return false;
    item.ackedLayers.delete(layer);
    item.sentLayers.delete(layer);
    return true;
  }

  getPendingEmergencyCount(): number {
    return this.items.filter(
      (i) => i.priorityTier === 'CRITICAL' || i.priorityTier === 'HIGH'
    ).length;
  }

  getDeliveredCount(): number {
    return this.deliveredPacketIds.size;
  }

  getSnapshot(): QueuedMessage[] {
    this.sortQueue();
    return this.items.map((i) => ({
      ...i,
      sentLayers: new Set(i.sentLayers),
      ackedLayers: new Set(i.ackedLayers),
    }));
  }

  /**
   * Persists unsent emergency/telemetry queue locally in browser storage so outages
   * or disconnects never discard emergency packets.
   */
  saveToLocalStorage(storageKey = 'shortwindow_local_queue'): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const serializable = this.items.map((i) => ({
        ...i,
        sentLayers: Array.from(i.sentLayers),
        ackedLayers: Array.from(i.ackedLayers),
      }));
      window.localStorage.setItem(storageKey, JSON.stringify(serializable));
    } catch {
      // Ignore storage quota errors
    }
  }

  loadFromLocalStorage(storageKey = 'shortwindow_local_queue'): number {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return 0;
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return 0;
      const parsed = JSON.parse(raw) as Array<{
        id: string;
        packetId: string;
        situationKey: string;
        deviceId: number;
        counter: number;
        eventCode: EventCode;
        priority: number;
        priorityTier: PriorityTier;
        createdAt: number;
        message: TelemetryMessageInput;
        requiredLayers: LayerNumber[];
        sentLayers: LayerNumber[];
        ackedLayers: LayerNumber[];
      }>;
      this.items = parsed.map((p) => ({
        ...p,
        // On restore, mark any unacked layers unsent so they retry on next window
        sentLayers: new Set(p.ackedLayers),
        ackedLayers: new Set(p.ackedLayers),
      }));
      this.sortQueue();
      return this.items.length;
    } catch {
      return 0;
    }
  }

  clear(): void {
    this.items = [];
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem('shortwindow_local_queue');
      }
    } catch {
      // Ignore
    }
  }
}
