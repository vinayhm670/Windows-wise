import { describe, expect, it } from 'vitest';
import {
  createFloodMonitorState,
  evaluateFloodReading,
  stepWaterLevel,
} from './floodTrigger.js';
import { ValueFirstPriorityQueue } from './priorityQueue.js';
import { WindowStreamStepper } from './windowGate.js';
import type { TelemetryMessageInput } from '../../shared/types.js';

describe('floodTrigger', () => {
  it('escalates 10 -> 11 -> 12 -> 13 automatically, applies hard danger, hysteresis, and spike fault', () => {
    let state = createFloodMonitorState(40);
    let minute = 1;

    // Normal calm reading -> 10
    let res = evaluateFloodReading(state, 41, minute++);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(10);

    // Rising water -> 11 (Watch), first reading unconfirmed, second confirmed
    res = evaluateFloodReading(state, 62, minute += 2);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(11);
    expect(res.decision.confirmed).toBe(false);

    res = evaluateFloodReading(state, 68, minute += 2);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(11);
    expect(res.decision.confirmed).toBe(true);

    // Rising higher -> 12 (Warning)
    res = evaluateFloodReading(state, 96, minute += 2);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(12);

    // Sudden isolated spike (+110 cm in 1 reading) -> code 90 sensor fault, NOT alarm
    res = evaluateFloodReading(state, 206, minute += 2);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(90);
    expect(res.decision.sensorFault).toBe(true);
    expect(state.currentCode).toBe(12);

    // Gradual rise to hard danger (200 cm) -> forces 13
    for (const lvl of [125, 155, 185, 205]) {
      res = evaluateFloodReading(state, lvl, minute += 2);
      state = res.nextState;
    }
    expect(res.decision.eventCode).toBe(13);

    // Water drops cleanly within physical rate: hysteresis holds 13 for 2 readings, steps down on 3rd
    state = createFloodMonitorState(40);
    for (const lvl of [68, 98, 138]) {
      res = evaluateFloodReading(state, lvl, minute += 2);
      state = res.nextState;
    }
    expect(res.decision.eventCode).toBe(13);

    res = evaluateFloodReading(state, 110, minute += 2);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(13); // 1/3 lower
    res = evaluateFloodReading(state, 100, minute += 2);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(13); // 2/3 lower
    res = evaluateFloodReading(state, 95, minute += 2);
    state = res.nextState;
    expect(res.decision.eventCode).toBe(12); // 3/3 lower -> stepped down 1 level!

    expect(stepWaterLevel(42, 90)).toBeGreaterThan(42);
  });
});

describe('ValueFirstPriorityQueue & WindowStreamStepper', () => {
  it('enforces replacement, priority preemption, heartbeat protection, and mid-layer cuts', () => {
    const queue = new ValueFirstPriorityQueue();

    const hb1: TelemetryMessageInput = {
      deviceId: 101,
      scenario: 0,
      counter: 1,
      replacesEarlier: false,
      eventCode: 10,
    };
    const watch: TelemetryMessageInput = {
      deviceId: 101,
      scenario: 0,
      counter: 2,
      replacesEarlier: false,
      eventCode: 11,
      band: 1,
      value: 72,
    };
    const crit: TelemetryMessageInput = {
      deviceId: 101,
      scenario: 0,
      counter: 3,
      replacesEarlier: false,
      eventCode: 13,
      band: 2,
      value: 195,
    };
    const sos: TelemetryMessageInput = {
      deviceId: 2041,
      scenario: 2,
      counter: 4,
      replacesEarlier: false,
      eventCode: 31,
      latitude: 12.97,
      longitude: 77.59,
    };

    queue.enqueue(hb1, { now: 100 });
    queue.enqueue(watch, { now: 200 });
    // Newer flood alert replaces unsent watch; heartbeat held behind
    const rep = queue.enqueue(crit, { now: 300 });
    expect(rep.replacedPrevious).toBe(true);

    // Routine heartbeat must NOT push aside or skip ahead of unsent critical flood
    const hbRes = queue.enqueue({ ...hb1, counter: 5 }, { now: 400 });
    expect(hbRes.skippedHeartbeat).toBe(true);

    // Higher/equal SOS queues alongside flood alert without deleting flood alert
    queue.enqueue(sos, { now: 500 });
    const snap = queue.getSnapshot();
    expect(snap.some((i) => i.eventCode === 13)).toBe(true);
    expect(snap.some((i) => i.eventCode === 31)).toBe(true);

    // Low-battery mode requires only Layers 1 and 2
    const lowBatQueue = new ValueFirstPriorityQueue();
    lowBatQueue.enqueue(crit, { lowBatteryMode: true, now: 100 });
    expect(lowBatQueue.getSnapshot()[0].requiredLayers).toEqual([1, 2]);

    // Simulate 0.4s window at 40 B/s = 16 bytes -> Layer 1 (10B) completes & gets ACKed, Layer 2 (10B) gets cut at 6B!
    const stepper = new WindowStreamStepper();
    const sentChunks: Uint8Array[] = [];
    const finishedLayers: number[] = [];
    for (let t = 0; t < 8; t++) {
      stepper.step(50, 40, lowBatQueue, {
        corruptNextLayer: false,
        onConsumeCorruptFlag: () => {},
        onSendChunk: (c) => sentChunks.push(c),
        onLayerStarted: () => {},
        onLayerFinished: (deviceId, counter, layer) => {
          finishedLayers.push(layer);
          lowBatQueue.acknowledgeLayer(deviceId, counter, layer);
        },
      });
    }
    const closeInfo = stepper.closeWindow(lowBatQueue);
    expect(finishedLayers).toEqual([1]);
    expect(closeInfo.cutMidLayer?.layer).toBe(2);
    expect(closeInfo.cutMidLayer?.bytesSent).toBe(6);
    // Layer 1 was ACKed, so Layer 2 remains queued for the next window
    expect(lowBatQueue.peekNextUnsentLayer()?.layer).toBe(2);
  });
});
