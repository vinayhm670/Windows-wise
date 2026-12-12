import { describe, expect, it } from 'vitest';
import { encodeLayer } from '../../shared/binaryFormat.js';
import {
  DISASTER_SENSORS,
  evaluateDisasterReading,
  packSensorWireValue,
  unpackSensorWireValue,
} from '../../shared/disasters.js';
import { DecisionAgent } from '../../server/decisionAgent.js';
import { DisasterStorage } from '../../server/storage.js';
import {
  applyLocalDisasterReading,
  createInitialDisasterStates,
} from './disasterEngine.js';
import { ValueFirstPriorityQueue } from './priorityQueue.js';

describe('Multi-Calamity & Network Interruption Intelligence', () => {
  it('supports all 10 disaster categories and preserves decimal wire scaling', () => {
    expect(DISASTER_SENSORS).toHaveLength(10);

    const quake = DISASTER_SENSORS.find((s) => s.disasterType === 'earthquake')!;
    const packed = packSensorWireValue(quake, 5.4);
    expect(packed).toBe(54);
    expect(unpackSensorWireValue(quake, packed)).toBe(5.4);
    expect(evaluateDisasterReading(quake, 5.4, true).status).toBe('danger');

    // Drought triggers BELOW threshold
    const drought = DISASTER_SENSORS.find((s) => s.disasterType === 'drought')!;
    expect(evaluateDisasterReading(drought, 40, true).status).toBe('normal');
    expect(evaluateDisasterReading(drought, 24, true).status).toBe('early_warning');
    expect(evaluateDisasterReading(drought, 14, true).status).toBe('danger');
  });

  it('enforces 10-12 NORMAL and 13-17 DANGER - EXTREME SEVERITY even during network interruption, and delivers before routine readings', () => {
    const sensors = createInitialDisasterStates();
    const queue = new ValueFirstPriorityQueue();
    let flood = sensors[101];
    let rain = sensors[107];

    // Readings 10, 11, 12 online -> NORMAL
    for (const [idx, lvl] of [10, 11, 12].entries()) {
      const step = applyLocalDisasterReading(flood, lvl, {
        networkOnline: true,
        counter: 1 + idx,
        minutesSinceStart: 1 + idx,
      });
      flood = step.nextState;
      expect(flood.status).toBe('normal');
    }

    // Network suddenly disconnects! Reading 13 immediately generates DANGER - EXTREME SEVERITY
    let step = applyLocalDisasterReading(flood, 13, {
      networkOnline: false,
      counter: 4,
      minutesSinceStart: 4,
    });
    flood = step.nextState;
    expect(flood.status).toBe('danger');
    expect(step.telemetry.eventCode).toBe(13);
    queue.enqueue(step.telemetry, { now: 1000 });

    // Queue a routine reading from another sensor during the outage
    const routineStep = applyLocalDisasterReading(rain, 10, {
      networkOnline: false,
      counter: 5,
      minutesSinceStart: 5,
    });
    queue.enqueue(routineStep.telemetry, { now: 2000 });

    // Continue monitoring 14, 15, 16, 17 while offline -> all DANGER (CRITICAL)
    for (const [idx, lvl] of [14, 15, 16, 17].entries()) {
      step = applyLocalDisasterReading(flood, lvl, {
        networkOnline: false,
        counter: 6 + idx,
        minutesSinceStart: 6 + idx,
      });
      flood = step.nextState;
      expect(flood.status).toBe('danger');
      queue.enqueue(step.telemetry, { now: 3000 + idx });
    }

    // CRITICAL flood packet (reading 17) is at the head of the queue BEFORE routine rainfall reading!
    const nextToSend = queue.peekNextUnsentLayer();
    expect(nextToSend?.item.deviceId).toBe(101);
    expect(nextToSend?.item.priorityTier).toBe('CRITICAL');
    expect(nextToSend?.item.eventCode).toBe(13);
    expect(queue.getPendingEmergencyCount()).toBe(1);

    // Transmit over DecisionAgent backed by SQLite storage -> decodes & returns ACKs
    const storage = new DisasterStorage(':memory:');
    const agent = new DecisionAgent('DISASTER-TEST', 15_000, storage);
    agent.openWindow('w-rec', 5000);

    const floodMsg = nextToSend!.item.message;
    const o1 = agent.processFrame(encodeLayer(floodMsg, 1), 5250);
    const o2 = agent.processFrame(encodeLayer(floodMsg, 2), 5500);
    const o3 = agent.processFrame(encodeLayer(floodMsg, 3), 5775);

    expect(o1.acks[0]?.ackCode).toBe(1);
    expect(o2.acks[0]?.ackCode).toBe(2);
    expect(o3.acks[0]?.ackCode).toBe(3);

    // Packet is NOT marked delivered until all 3 layers are ACKed
    expect(queue.getDeliveredCount()).toBe(0);
    queue.acknowledgeLayer(101, floodMsg.counter, 1);
    queue.acknowledgeLayer(101, floodMsg.counter, 2);
    expect(queue.getDeliveredCount()).toBe(0);
    queue.acknowledgeLayer(101, floodMsg.counter, 3);
    expect(queue.getDeliveredCount()).toBe(1);

    const snap = agent.getSnapshot();
    expect(snap.devices[101].alertLevel).toBe('critical');
    expect(snap.devices[101].displayValue).toBe(17);
    expect(storage.getRoomCounts('DISASTER-TEST')).toEqual({
      readingsCount: 1,
      alertsCount: 1,
    });
  });
});
