import { encodeLayerWithDebug } from '../../shared/binaryFormat.js';
import type { EncodedLayerArtifact, LayerNumber } from '../../shared/types.js';
import type { ValueFirstPriorityQueue } from './priorityQueue.js';

export interface InFlightTransmission {
  deviceId: number;
  counter: number;
  layer: LayerNumber;
  bytes: Uint8Array;
  offset: number;
  corrupted: boolean;
}

export interface SentFrameLog {
  id: string;
  at: number;
  deviceId: number;
  counter: number;
  layer: LayerNumber;
  eventCode: number;
  artifact: EncodedLayerArtifact;
  status: 'streaming' | 'sent' | 'acked' | 'cut_mid_layer' | 'corrupted';
  bytesSent: number;
}

/**
 * Sender-side byte-rate streamer inside an unpredictable short transmission window.
 * Enforces the simulated link speed (default 40 B/s) and releases small byte chunks
 * so closing the window mid-layer produces a real truncated frame on the wire.
 */
export class WindowStreamStepper {
  private inFlight: InFlightTransmission | null = null;
  private rawReplayQueue: Uint8Array[] = [];
  private budgetBytes = 0;

  enqueueRawReplay(frameBytes: Uint8Array): void {
    this.rawReplayQueue.push(frameBytes.slice());
  }

  resetForNewWindow(): void {
    this.inFlight = null;
    this.budgetBytes = 0;
  }

  step(
    elapsedMs: number,
    linkSpeedBps: number,
    queue: ValueFirstPriorityQueue,
    options: {
      corruptNextLayer: boolean;
      onConsumeCorruptFlag: () => void;
      onSendChunk: (chunk: Uint8Array) => void;
      onLayerStarted: (artifact: EncodedLayerArtifact, deviceId: number, counter: number, eventCode: number, corrupted: boolean) => void;
      onLayerFinished: (deviceId: number, counter: number, layer: LayerNumber, bytesSent: number) => void;
    }
  ): void {
    this.budgetBytes += (linkSpeedBps * elapsedMs) / 1000;

    // Emit at least 1 byte whenever budget >= 1
    while (this.budgetBytes >= 1) {
      if (!this.inFlight) {
        if (this.rawReplayQueue.length > 0) {
          const replayBytes = this.rawReplayQueue.shift()!;
          this.inFlight = {
            deviceId: 0,
            counter: 0,
            layer: 1,
            bytes: replayBytes,
            offset: 0,
            corrupted: false,
          };
        } else {
          const next = queue.peekNextUnsentLayer();
          if (!next) {
            // Avoid hoarding unlimited byte budget while queue is empty
            this.budgetBytes = Math.min(this.budgetBytes, 2);
            break;
          }
          const artifact = encodeLayerWithDebug(next.item.message, next.layer);
          const wireBytes = artifact.bytes.slice();
          let corrupted = false;
          if (options.corruptNextLayer) {
            // Flip one bit inside the encrypted payload so receiver rejects 4-byte GCM tag
            wireBytes[4] ^= 0x01;
            corrupted = true;
            options.onConsumeCorruptFlag();
          }
          this.inFlight = {
            deviceId: next.item.deviceId,
            counter: next.item.counter,
            layer: next.layer,
            bytes: wireBytes,
            offset: 0,
            corrupted,
          };
          options.onLayerStarted(
            artifact,
            next.item.deviceId,
            next.item.counter,
            next.item.eventCode,
            corrupted
          );
        }
      }

      const sendCount = Math.min(
        Math.floor(this.budgetBytes),
        this.inFlight.bytes.byteLength - this.inFlight.offset
      );
      if (sendCount <= 0) break;

      const chunk = this.inFlight.bytes.slice(
        this.inFlight.offset,
        this.inFlight.offset + sendCount
      );
      this.inFlight.offset += sendCount;
      this.budgetBytes -= sendCount;
      options.onSendChunk(chunk);

      if (this.inFlight.offset >= this.inFlight.bytes.byteLength) {
        const finished = this.inFlight;
        this.inFlight = null;
        if (finished.deviceId > 0) {
          queue.markLayerSent(finished.deviceId, finished.counter, finished.layer);
          options.onLayerFinished(
            finished.deviceId,
            finished.counter,
            finished.layer,
            finished.bytes.byteLength
          );
        }
      }
    }
  }

  closeWindow(queue: ValueFirstPriorityQueue): {
    cutMidLayer: { deviceId: number; counter: number; layer: LayerNumber; bytesSent: number; totalBytes: number } | null;
    requeuedCount: number;
  } {
    let cutMidLayer: {
      deviceId: number;
      counter: number;
      layer: LayerNumber;
      bytesSent: number;
      totalBytes: number;
    } | null = null;

    if (this.inFlight && this.inFlight.offset > 0 && this.inFlight.offset < this.inFlight.bytes.byteLength) {
      cutMidLayer = {
        deviceId: this.inFlight.deviceId,
        counter: this.inFlight.counter,
        layer: this.inFlight.layer,
        bytesSent: this.inFlight.offset,
        totalBytes: this.inFlight.bytes.byteLength,
      };
    }

    this.inFlight = null;
    this.budgetBytes = 0;
    const requeuedCount = queue.requeueUnackedOnWindowClose();
    return { cutMidLayer, requeuedCount };
  }
}
