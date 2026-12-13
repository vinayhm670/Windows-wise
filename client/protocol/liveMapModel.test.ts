import { describe, expect, it } from 'vitest';
import { encodeLayer } from '../../shared/binaryFormat.js';
import { DecisionAgent } from '../../server/decisionAgent.js';
import { applyLocalDisasterReading, createInitialDisasterStates } from './disasterEngine.js';
import { computeLiveMapState } from './liveMapModel.js';
import { ValueFirstPriorityQueue } from './priorityQueue.js';

describe('LiveMapView state & SWBP integration model', () => {
  it('shows green NORMAL (10-12), red DANGER (13-17) offline in queue, and updates DELIVERED only after receiver ACK', () => {
    const sensors = createInitialDisasterStates();
    const queue = new ValueFirstPriorityQueue();
    const acked: Record<number, string> = {};

    // 1. Reading 12 online -> Green NORMAL
    let flood = sensors[101];
    let step = applyLocalDisasterReading(flood, 12, {
      networkOnline: true,
      counter: 1,
      minutesSinceStart: 1,
    });
    flood = step.nextState;
    sensors[101] = flood;
    queue.enqueue(step.telemetry);

    let mapState = computeLiveMapState({
      role: 'solo',
      wsConnected: true,
      networkOnline: true,
      windowOpen: false,
      localSensors: sensors,
      dashboard: null,
      queueItems: queue.getSnapshot(),
      ackedPacketByDevice: acked,
    });
    let floodMarker = mapState.markers.find((m) => m.deviceId === 101)!;
    expect(floodMarker.markerColor).toBe('green');
    expect(floodMarker.severityLabel).toBe('NORMAL');
    expect(floodMarker.networkStatus).toBe('WAITING FOR NETWORK WINDOW');
    expect(floodMarker.deliveryStatus).toBe('PENDING IN QUEUE');

    // 2. Network disconnects, reading reaches 13 -> immediate RED DANGER & OFFLINE
    step = applyLocalDisasterReading(flood, 13, {
      networkOnline: false,
      counter: 2,
      minutesSinceStart: 2,
    });
    sensors[101] = step.nextState;
    queue.enqueue(step.telemetry);

    mapState = computeLiveMapState({
      role: 'solo',
      wsConnected: true,
      networkOnline: false,
      windowOpen: false,
      localSensors: sensors,
      dashboard: null,
      queueItems: queue.getSnapshot(),
      ackedPacketByDevice: acked,
    });
    floodMarker = mapState.markers.find((m) => m.deviceId === 101)!;
    expect(floodMarker.markerColor).toBe('red');
    expect(floodMarker.severityLabel).toBe('DANGER – EXTREME SEVERITY');
    expect(floodMarker.isDanger).toBe(true);
    expect(floodMarker.networkStatus).toBe('OFFLINE');
    // Must NEVER mark DELIVERED without receiver ACK!
    expect(floodMarker.deliveryStatus).toBe('PENDING IN QUEUE');
    expect(mapState.summary.pendingEmergencyMessages).toBe(1);
    expect(mapState.summary.dangerCount).toBe(1);
    expect(mapState.summary.offlineCount).toBe(10);

    // 3. Next 3-second window opens, receiver decodes & ACKs all 3 layers -> DELIVERED (ACKED)
    const agent = new DecisionAgent('MAPTEST');
    agent.openWindow('w1', 1000);
    agent.processFrame(encodeLayer(step.telemetry, 1), 1250);
    agent.processFrame(encodeLayer(step.telemetry, 2), 1500);
    agent.processFrame(encodeLayer(step.telemetry, 3), 1750);

    queue.acknowledgeLayer(101, 2, 1);
    queue.acknowledgeLayer(101, 2, 2);
    queue.acknowledgeLayer(101, 2, 3);
    acked[101] = '101-2';

    const receiverMap = computeLiveMapState({
      role: 'receiver',
      wsConnected: true,
      networkOnline: true,
      windowOpen: true,
      localSensors: {},
      dashboard: agent.getSnapshot(),
      queueItems: [],
      ackedPacketByDevice: {},
    });
    const receiverFlood = receiverMap.markers.find((m) => m.deviceId === 101)!;
    expect(receiverFlood.markerColor).toBe('red');
    expect(receiverFlood.severityLabel).toBe('DANGER – EXTREME SEVERITY');
    expect(receiverFlood.deliveryStatus).toBe('DELIVERED (ACKED)');
    expect(receiverFlood.networkStatus).toBe('ONLINE');
  });
});
