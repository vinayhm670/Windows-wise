import { describe, expect, it } from 'vitest';
import { encodeLayer } from '../shared/binaryFormat.js';
import { DecisionAgent } from './decisionAgent.js';
import {
  TEST_VECTOR_FLOOD_CRITICAL,
  TEST_VECTOR_FLOOD_HEARTBEAT,
  TEST_VECTOR_SOS_LOST,
} from '../shared/testVectors.js';
import type { TelemetryMessageInput } from '../shared/types.js';

describe('DecisionAgent', () => {
  it('processes layers incrementally and builds plain-English rescuer & gauge summaries', () => {
    const agent = new DecisionAgent('TEST');
    agent.openWindow('w1', 1000);

    // SOS Layer 1 arrives first at +250ms
    const l1 = encodeLayer(TEST_VECTOR_SOS_LOST, 1);
    const r1 = agent.processFrame(l1, 1250);
    expect(r1.decision.action).toBe('raise_alarm');
    expect(r1.acks[0]?.ackCode).toBe(1);

    // SOS Layer 2 (coarse location) at +525ms
    const l2 = encodeLayer(TEST_VECTOR_SOS_LOST, 2);
    const r2 = agent.processFrame(l2, 1525);
    expect(r2.acks[0]?.ackCode).toBe(2);
    expect(agent.getSnapshot().devices[2041].summaryText).toContain('coarse area');

    // SOS Layer 3 (fine location + rescuer context) at +800ms
    const l3 = encodeLayer(TEST_VECTOR_SOS_LOST, 3);
    const r3 = agent.processFrame(l3, 1800);
    expect(r3.acks[0]?.ackCode).toBe(3);

    const sosSnap = agent.getSnapshot().devices[2041];
    expect(sosSnap.summaryText).toBe(
      'Lost: user 2041, last location 8 min ago, within about 30 m, stationary, one person, battery low'
    );
    expect(agent.getSnapshot().timelines[0].timeToFirstUsableAlertMs).toBe(250);
  });

  it('rejects replayed or duplicate layers and corrupted/partial frames', () => {
    const agent = new DecisionAgent('TEST');
    agent.openWindow('w1', 1000);

    const msg5: TelemetryMessageInput = { ...TEST_VECTOR_FLOOD_CRITICAL, counter: 5 };
    const l1 = encodeLayer(msg5, 1);
    expect(agent.processFrame(l1, 1250).decision.action).toBe('raise_alarm');

    // Replay same counter 5
    const dup = agent.processFrame(l1, 1400);
    expect(dup.decision.action).toBe('ignore_duplicate');
    expect(dup.acks[0]?.ackCode).toBe(6);

    // Replay older counter 3
    const oldL1 = encodeLayer({ ...TEST_VECTOR_FLOOD_CRITICAL, counter: 3 }, 1);
    const oldOutcome = agent.processFrame(oldL1, 1500);
    expect(oldOutcome.decision.action).toBe('ignore_duplicate');
    expect(oldOutcome.acks[0]?.ackCode).toBe(6);

    // Corrupted layer (bit flip)
    const bad = encodeLayer({ ...TEST_VECTOR_FLOOD_CRITICAL, counter: 6 }, 1);
    bad[5] ^= 0xff;
    const badOutcome = agent.processFrame(bad, 1600);
    expect(badOutcome.decision.action).toBe('integrity_failed');
    expect(badOutcome.acks.map((a) => a.ackCode)).toContain(5);

    // Partial mid-layer cut
    const partial = l1.slice(0, 6);
    const partialOutcome = agent.processFrame(partial, 1700);
    expect(partialOutcome.decision.action).toBe('integrity_failed');
  });

  it('handles SOS cancellation (code 34), sensor fault (code 90), and silent-device monitoring', () => {
    const agent = new DecisionAgent('TEST', 10_000);

    // SOS Lost -> then Cancelled (code 34)
    const sosL1 = encodeLayer(TEST_VECTOR_SOS_LOST, 1);
    agent.processFrame(sosL1, 1000);
    expect(agent.getSnapshot().devices[2041].alertLevel).toBe('critical');

    const cancelMsg: TelemetryMessageInput = {
      deviceId: 2041,
      scenario: 2,
      counter: 43,
      replacesEarlier: true,
      eventCode: 34,
    };
    const cancelOutcome = agent.processFrame(encodeLayer(cancelMsg, 1), 2000);
    expect(cancelOutcome.decision.action).toBe('cancel_sos');
    expect(agent.getSnapshot().devices[2041].alertLevel).toBe('normal');
    expect(agent.getSnapshot().devices[2041].sosCancelled).toBe(true);

    // Flood gauge heartbeat -> sensor fault (code 90) -> silent timeout
    const hb = encodeLayer(TEST_VECTOR_FLOOD_HEARTBEAT, 1);
    agent.processFrame(hb, 1000);

    const faultMsg: TelemetryMessageInput = {
      deviceId: 101,
      scenario: 0,
      counter: 2,
      replacesEarlier: false,
      eventCode: 90,
      band: 0,
      value: 250,
    };
    const faultOutcome = agent.processFrame(encodeLayer(faultMsg, 1), 3000);
    expect(faultOutcome.decision.action).toBe('mark_sensor_fault');
    expect(agent.getSnapshot().devices[101].alertLevel).toBe('fault');

    // Silent after > 10s missing heartbeat
    expect(agent.checkSilentDevices(8000)).toHaveLength(0);
    const silentAlerts = agent.checkSilentDevices(14_000);
    expect(silentAlerts).toHaveLength(1);
    expect(silentAlerts[0].action).toBe('mark_silent');
    expect(agent.getSnapshot().devices[101].silent).toBe(true);
  });
});
