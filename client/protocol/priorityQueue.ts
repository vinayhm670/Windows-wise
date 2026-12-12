import { EVENT_CODEBOOK, getLayersRequiredForEvent } from '../../shared/codebook.js';
import type { EventCode, LayerNumber, TelemetryMessageInput } from '../../shared/types.js';

export interface QueuedMessage {
  id: string;
  situationKey: string;
  deviceId: number;
  counter: number;
  eventCode: EventCode;
  priority: number;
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
 * Value-first priority queue enforcing all four sender queue rules:
 * 1. A newer message about the SAME situation replaces the older unsent one.
 * 2. A MORE SERIOUS situation goes first and the older lower-priority one is HELD, not deleted.
 * 3. A routine heartbeat never pushes aside an unsent emergency.
 * 4. Unacknowledged layers stay queued and are retried in the next window;
 *    low battery drops Layer 3 (sends Layers 1 and 2 only).
 */
export class ValueFirstPriorityQueue {
  private items: QueuedMessage[] = [];

  enqueue(
    message: TelemetryMessageInput,
    options: { lowBatteryMode?: boolean; now?: number } = {}
  ): { item: QueuedMessage; replacedPrevious: boolean; skippedHeartbeat: boolean } {
    const def = EVENT_CODEBOOK[message.eventCode];
    const situationKey = getSituationKey(message.deviceId, message.eventCode);
    const now = options.now ?? Date.now();

    // Rule 3: Routine heartbeat never pushes aside (or wastes bandwidth ahead of) an unsent emergency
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

    // Preserve replacesEarlier flag if it explicitly replaces an older message of the same situation
    const normalizedMessage: TelemetryMessageInput = {
      ...message,
      replacesEarlier: message.replacesEarlier || replacedPrevious || message.eventCode === 34,
    };

    const nextItem: QueuedMessage = {
      id: `${message.deviceId}-${message.counter}`,
      situationKey,
      deviceId: message.deviceId,
      counter: message.counter,
      eventCode: message.eventCode,
      priority: def.priority,
      createdAt: now,
      message: normalizedMessage,
      requiredLayers,
      sentLayers: new Set(),
      ackedLayers: new Set(),
    };

    if (replacedPrevious) {
      // Rule 1: Newer message about the same situation replaces the older one
      this.items[existingIdx] = nextItem;
    } else {
      // Rule 2: Different situation -> keep existing held items, sort by priority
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
   * Marks a layer acknowledged by the receiver and removes the message once all
   * required layers have been acknowledged.
   */
  acknowledgeLayer(deviceId: number, counter: number, layer: LayerNumber): boolean {
    const idx = this.items.findIndex((i) => i.deviceId === deviceId && i.counter === counter);
    if (idx === -1) return false;
    const item = this.items[idx];
    item.ackedLayers.add(layer);
    item.sentLayers.add(layer);

    const allAcked = item.requiredLayers.every((req) => item.ackedLayers.has(req));
    if (allAcked) {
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

  getSnapshot(): QueuedMessage[] {
    this.sortQueue();
    return this.items.map((i) => ({
      ...i,
      sentLayers: new Set(i.sentLayers),
      ackedLayers: new Set(i.ackedLayers),
    }));
  }

  clear(): void {
    this.items = [];
  }
}
