import { describe, expect, it } from 'vitest';
import {
  decodeAck,
  decodeCoordinates,
  decodeLayer,
  decodeLayerWithCandidates,
  encodeAck,
  encodeCoordinates,
  encodeLayer,
  encodeLayerWithDebug,
  jsonByteLength,
  layerSizes,
  toHexString,
} from './binaryFormat.js';
import { EVENT_CODEBOOK, lookupAck, lookupEvent } from './codebook.js';
import {
  TEST_VECTOR_FLOOD_CRITICAL,
  TEST_VECTOR_FLOOD_HEARTBEAT,
  TEST_VECTOR_SOS_LOST,
} from './testVectors.js';

describe('shared codebook & binary format', () => {
  it('reports exact layer byte sizes matching spec', () => {
    expect(layerSizes(0)).toEqual({
      layer1: 10,
      layer2: 10,
      layer3: 11,
      heartbeatTotal: 10,
      fullMessageTotal: 31,
    });
    expect(layerSizes(2)).toEqual({
      layer1: 10,
      layer2: 11,
      layer3: 11,
      heartbeatTotal: 10,
      fullMessageTotal: 32,
    });
  });

  it('encodes and decodes flood heartbeat (Layer 1 only = 10 bytes)', () => {
    const l1 = encodeLayer(TEST_VECTOR_FLOOD_HEARTBEAT, 1);
    expect(l1.byteLength).toBe(10);

    const decoded = decodeLayer(l1, TEST_VECTOR_FLOOD_HEARTBEAT.deviceId);
    expect(decoded.ok).toBe(true);
    if (decoded.ok && decoded.decoded.layer === 1) {
      expect(decoded.decoded.counter).toBe(1);
      expect(decoded.decoded.header.scenario).toBe(0);
      expect(decoded.decoded.header.replacesEarlier).toBe(false);
      expect(decoded.decoded.payload.eventCode).toBe(10);
      expect(decoded.decoded.payload.deviceId).toBe(101);
      expect(lookupEvent(10)?.priority).toBe(10);
    }
  });

  it('encodes and decodes all three layers of Flood Critical independently (31 bytes total)', () => {
    const l1 = encodeLayer(TEST_VECTOR_FLOOD_CRITICAL, 1);
    const l2 = encodeLayer(TEST_VECTOR_FLOOD_CRITICAL, 2);
    const l3 = encodeLayer(TEST_VECTOR_FLOOD_CRITICAL, 3);

    expect(l1.byteLength + l2.byteLength + l3.byteLength).toBe(31);

    // Deterministic output across repeated encodes (fixed test vector)
    expect(toHexString(l1)).toBe(toHexString(encodeLayer(TEST_VECTOR_FLOOD_CRITICAL, 1)));
    expect(toHexString(l2)).toBe(toHexString(encodeLayer(TEST_VECTOR_FLOOD_CRITICAL, 2)));
    expect(toHexString(l3)).toBe(toHexString(encodeLayer(TEST_VECTOR_FLOOD_CRITICAL, 3)));

    const d1 = decodeLayer(l1, 101);
    const d2 = decodeLayer(l2, 101);
    const d3 = decodeLayer(l3, 101);

    expect(d1.ok && d1.decoded.layer === 1 && d1.decoded.payload.eventCode).toBe(13);
    expect(d1.ok && d1.decoded.header.replacesEarlier).toBe(true);
    expect(d2.ok && d2.decoded.layer === 2 && d2.decoded.payload.kind === 'water_air' && d2.decoded.payload.value).toBe(215);
    expect(d2.ok && d2.decoded.layer === 2 && d2.decoded.payload.kind === 'water_air' && d2.decoded.payload.band).toBe(2);
    expect(d3.ok && d3.decoded.layer === 3 && d3.decoded.payload.kind === 'water_air' && d3.decoded.payload.ratePer10Min).toBe(28);
    expect(d3.ok && d3.decoded.layer === 3 && d3.decoded.payload.kind === 'water_air' && d3.decoded.payload.batteryPercent).toBe(82);
    expect(d3.ok && d3.decoded.layer === 3 && d3.decoded.payload.kind === 'water_air' && d3.decoded.payload.confirmed).toBe(true);
    expect(d3.ok && d3.decoded.layer === 3 && d3.decoded.payload.kind === 'water_air' && d3.decoded.payload.minutesSinceStart).toBe(47);
  });

  it('encodes and decodes all three layers of SOS Lost (32 bytes total) with ~10m coordinate reconstruction', () => {
    const l1 = encodeLayer(TEST_VECTOR_SOS_LOST, 1);
    const l2 = encodeLayer(TEST_VECTOR_SOS_LOST, 2);
    const l3 = encodeLayer(TEST_VECTOR_SOS_LOST, 3);

    expect(l1.byteLength).toBe(10);
    expect(l2.byteLength).toBe(11);
    expect(l3.byteLength).toBe(11);
    expect(l1.byteLength + l2.byteLength + l3.byteLength).toBe(32);

    const d1 = decodeLayer(l1, 2041);
    const d2 = decodeLayer(l2, 2041);
    const d3 = decodeLayer(l3, 2041);

    expect(d1.ok && d1.decoded.layer === 1 && d1.decoded.payload.eventCode).toBe(30);
    expect(d2.ok && d2.decoded.layer === 2 && d2.decoded.payload.kind === 'sos').toBe(true);
    expect(d3.ok && d3.decoded.layer === 3 && d3.decoded.payload.kind === 'sos').toBe(true);

    if (d2.ok && d2.decoded.layer === 2 && d2.decoded.payload.kind === 'sos' &&
        d3.ok && d3.decoded.layer === 3 && d3.decoded.payload.kind === 'sos') {
      // Coarse alone is ~0.01 deg (~1 km)
      expect(d2.decoded.payload.latitude).toBeCloseTo(12.97, 2);
      expect(d2.decoded.payload.longitude).toBeCloseTo(77.59, 2);

      // Coarse + fine reconstructs original 4-decimal coordinate (~11 m)
      const split = encodeCoordinates(12.9716, 77.5946);
      const combined = decodeCoordinates(
        split.coarseLat,
        split.coarseLon,
        d3.decoded.payload.fineLatDecimals,
        d3.decoded.payload.fineLonDecimals
      );
      expect(combined.latitude).toBe(12.9716);
      expect(combined.longitude).toBe(77.5946);

      expect(d3.decoded.payload.locationAgeMinutes).toBe(8);
      expect(d3.decoded.payload.accuracyBand).toBe(1);
      expect(d3.decoded.payload.moving).toBe(false);
      expect(d3.decoded.payload.batteryLevel).toBe(1);
      expect(d3.decoded.payload.peopleCount).toBe(1);
    }

    // Also test negative coordinates in southern/western hemisphere
    const neg = encodeCoordinates(-33.8688, -70.6693);
    const negReconstructed = decodeCoordinates(neg.coarseLat, neg.coarseLon, neg.fineLat, neg.fineLon);
    expect(negReconstructed.latitude).toBe(-33.8688);
    expect(negReconstructed.longitude).toBe(-70.6693);
  });

  it('keeps header/counter readable while encrypting only payload, and rejects tampering', () => {
    const artifact = encodeLayerWithDebug(TEST_VECTOR_FLOOD_CRITICAL, 1);
    // Header (byte 0) and Counter (bytes 1..2) are identical before & after encryption
    expect(artifact.plainBytes.slice(0, 3)).toEqual(artifact.bytes.slice(0, 3));
    // Plaintext bit string differs from encrypted bit string in payload region
    expect(artifact.plainBits).not.toBe(artifact.encryptedBits);
    expect(artifact.plainBits.split(' ').length).toBe(10);

    // Tamper with ciphertext byte
    const tamperedPayload = artifact.bytes.slice();
    tamperedPayload[4] ^= 0x01;
    expect(decodeLayer(tamperedPayload, 101)).toMatchObject({
      ok: false,
      reason: 'integrity_failed',
    });

    // Tamper with unencrypted AAD counter byte -> tag must reject!
    const tamperedAad = artifact.bytes.slice();
    tamperedAad[2] ^= 0x01;
    expect(decodeLayer(tamperedAad, 101)).toMatchObject({
      ok: false,
      reason: 'integrity_failed',
    });

    // Truncated mid-layer bytes (simulating window closing mid-layer)
    const truncated = artifact.bytes.slice(0, 6);
    expect(decodeLayer(truncated, 101)).toMatchObject({
      ok: false,
      reason: 'invalid_length',
    });
  });

  it('resolves candidate deviceIds from room registry and rejects unknown keys', () => {
    const sosLayer1 = encodeLayer(TEST_VECTOR_SOS_LOST, 1);
    const resolved = decodeLayerWithCandidates(sosLayer1, [101, 1001, 2041]);
    expect(resolved.deviceId).toBe(2041);
    expect(resolved.result.ok).toBe(true);

    const wrongCandidates = decodeLayerWithCandidates(sosLayer1, [101, 1001]);
    expect(wrongCandidates.result.ok).toBe(false);
    expect(wrongCandidates.deviceId).toBeNull();
  });

  it('shows major byte saving compared to equivalent JSON and encodes binary ACKs', () => {
    const jsonBytes = jsonByteLength(TEST_VECTOR_SOS_LOST);
    expect(jsonBytes).toBeGreaterThan(200);
    expect(layerSizes(2).fullMessageTotal).toBe(32);

    const ackBytes = encodeAck({ deviceId: 2041, counter: 42, ackCode: 4, layerNumber: 2 });
    expect(ackBytes.byteLength).toBe(6);
    expect(decodeAck(ackBytes)).toEqual({
      deviceId: 2041,
      counter: 42,
      ackCode: 4,
      layerNumber: 2,
    });
    expect(lookupAck(4)?.label).toBe('Resend the named layer');
    expect(EVENT_CODEBOOK[34].isCancel).toBe(true);
  });
});
