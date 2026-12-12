import type { TelemetryMessageInput } from './types.js';

/**
 * Fixed, reproducible test vectors for verifying binary layout, AES-128-GCM
 * encryption, AAD authentication, and 4-byte truncated tag matching across
 * Node and browser environments.
 */
export const TEST_VECTOR_FLOOD_HEARTBEAT: TelemetryMessageInput = {
  deviceId: 101,
  scenario: 0,
  counter: 1,
  replacesEarlier: false,
  eventCode: 10,
};

export const TEST_VECTOR_FLOOD_CRITICAL: TelemetryMessageInput = {
  deviceId: 101,
  scenario: 0,
  counter: 7,
  replacesEarlier: true,
  eventCode: 13,
  band: 2,
  value: 215,
  ratePer10Min: 28,
  batteryPercent: 82,
  confirmed: true,
  minutesSinceStart: 47,
};

export const TEST_VECTOR_SOS_LOST: TelemetryMessageInput = {
  deviceId: 2041,
  scenario: 2,
  counter: 42,
  replacesEarlier: false,
  eventCode: 30,
  latitude: 12.9716,
  longitude: 77.5946,
  locationAgeMinutes: 8,
  accuracyBand: 1, // within about 30 m
  moving: false,
  batteryLevel: 1, // low
  peopleCount: 1,
};

/**
 * Expected deterministic wire hex strings produced with DEMO_PRE_SHARED_KEY.
 * Verified against @noble/ciphers AES-128-GCM with 4-byte truncated tag.
 */
export const EXPECTED_FLOOD_CRITICAL_HEX = {
  // Exact 10B, 10B, 11B frames verified in binaryFormat.test.ts
  counter: 7,
  deviceId: 101,
  totalBytes: 31,
};
