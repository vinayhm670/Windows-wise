import {
  EVENT_CODEBOOK,
  isValidAckCode,
  isValidEventCode,
} from './codebook.js';
import {
  DEMO_PRE_SHARED_KEY,
  TRUNCATED_TAG_BYTES,
  decryptLayerPayload,
  deriveLayerNonce,
  encryptLayerPayload,
} from './crypto.js';
import type {
  AckCode,
  AckFrame,
  AccuracyBand,
  BatteryLevel,
  DecodedLayer,
  EncodedLayerArtifact,
  Layer1Payload,
  Layer2Payload,
  Layer3Payload,
  LayerHeader,
  LayerNumber,
  ScenarioGroup,
  TelemetryMessageInput,
  WaterAirBand,
} from './types.js';

const HEADER_BYTES = 1;
const COUNTER_BYTES = 2;
const AAD_BYTES = HEADER_BYTES + COUNTER_BYTES; // 3 bytes: header + counter

/**
 * Returns the exact wire byte sizes for each layer of a scenario group.
 * Every layer = [header 1B][counter 2B][payload][tag 4B] = 7 bytes overhead + payload.
 */
export function layerSizes(scenario: ScenarioGroup): {
  layer1: number;
  layer2: number;
  layer3: number;
  heartbeatTotal: number;
  fullMessageTotal: number;
} {
  if (scenario === 2) {
    // SOS: L1=10B (3B payload), L2=11B (4B payload), L3=11B (4B payload) -> 32B total
    return {
      layer1: 10,
      layer2: 11,
      layer3: 11,
      heartbeatTotal: 10,
      fullMessageTotal: 32,
    };
  }
  // Water or Air: L1=10B (3B payload), L2=10B (3B payload), L3=11B (4B payload) -> 31B total
  return {
    layer1: 10,
    layer2: 10,
    layer3: 11,
    heartbeatTotal: 10,
    fullMessageTotal: 31,
  };
}

export function expectedWireLength(layer: LayerNumber, scenario: ScenarioGroup): number {
  const sizes = layerSizes(scenario);
  if (layer === 1) return sizes.layer1;
  if (layer === 2) return sizes.layer2;
  return sizes.layer3;
}

export function packHeaderByte(header: LayerHeader): number {
  return (
    ((header.layer & 0x03) << 6) |
    ((header.scenario & 0x03) << 4) |
    (header.replacesEarlier ? 0x08 : 0x00) |
    (header.reserved & 0x07)
  );
}

export function unpackHeaderByte(byte: number): LayerHeader | null {
  const layer = (byte >> 6) & 0x03;
  const scenario = (byte >> 4) & 0x03;
  const replacesEarlier = (byte & 0x08) !== 0;
  const reserved = byte & 0x07;

  if (layer !== 1 && layer !== 2 && layer !== 3) return null;
  if (scenario !== 0 && scenario !== 1 && scenario !== 2) return null;

  return {
    layer,
    scenario,
    replacesEarlier,
    reserved,
  };
}

function clampInt(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(val)));
}

/**
 * Splits latitude/longitude into coarse uint16 (0.01 deg, ~1 km) and fine uint8 (0..99, ~10 m).
 * Uses integer arithmetic in 1/10,000 degree units to avoid floating-point drift.
 */
export function encodeCoordinates(lat: number, lon: number): {
  coarseLat: number;
  coarseLon: number;
  fineLat: number;
  fineLon: number;
} {
  const clampedLat = Math.max(-90, Math.min(90, lat));
  const clampedLon = Math.max(-180, Math.min(180, lon));

  const latUnits = Math.round((clampedLat + 90) * 10000);
  const lonUnits = Math.round((clampedLon + 180) * 10000);

  return {
    coarseLat: Math.floor(latUnits / 100),
    coarseLon: Math.floor(lonUnits / 100),
    fineLat: latUnits % 100,
    fineLon: lonUnits % 100,
  };
}

export function decodeCoordinates(
  coarseLat: number,
  coarseLon: number,
  fineLat = 0,
  fineLon = 0
): { latitude: number; longitude: number } {
  const latitude = Number(((coarseLat * 100 + fineLat) / 10000 - 90).toFixed(4));
  const longitude = Number(((coarseLon * 100 + fineLon) / 10000 - 180).toFixed(4));
  return { latitude, longitude };
}

function packLayerPlaintext(input: TelemetryMessageInput, layer: LayerNumber): Uint8Array {
  if (layer === 1) {
    const buf = new Uint8Array(3);
    const view = new DataView(buf.buffer);
    view.setUint8(0, input.eventCode);
    view.setUint16(1, clampInt(input.deviceId, 0, 65535), false);
    return buf;
  }

  if (layer === 2) {
    if (input.scenario === 2) {
      const coords = encodeCoordinates(input.latitude ?? 0, input.longitude ?? 0);
      const buf = new Uint8Array(4);
      const view = new DataView(buf.buffer);
      view.setUint16(0, coords.coarseLat, false);
      view.setUint16(2, coords.coarseLon, false);
      return buf;
    }
    const buf = new Uint8Array(3);
    const view = new DataView(buf.buffer);
    view.setUint8(0, clampInt(input.band ?? 0, 0, 2));
    view.setUint16(1, clampInt(input.value ?? 0, 0, 65535), false);
    return buf;
  }

  // Layer 3
  if (input.scenario === 2) {
    const coords = encodeCoordinates(input.latitude ?? 0, input.longitude ?? 0);
    const accuracy = clampInt(input.accuracyBand ?? 1, 0, 3);
    const moving = input.moving ? 1 : 0;
    const batteryLevel = clampInt(input.batteryLevel ?? 0, 0, 2);
    const peopleCount = clampInt(input.peopleCount ?? 1, 0, 7);
    const packedFlags =
      ((accuracy & 0x03) << 6) |
      ((moving & 0x01) << 5) |
      ((batteryLevel & 0x03) << 3) |
      (peopleCount & 0x07);

    const buf = new Uint8Array(4);
    const view = new DataView(buf.buffer);
    view.setUint8(0, coords.fineLat);
    view.setUint8(1, coords.fineLon);
    view.setUint8(2, clampInt(input.locationAgeMinutes ?? 0, 0, 255));
    view.setUint8(3, packedFlags);
    return buf;
  }

  const rate = clampInt(input.ratePer10Min ?? 0, -128, 127);
  const battery = clampInt(input.batteryPercent ?? 100, 0, 100) & 0x7f;
  const confirmedBit = input.confirmed ? 0x80 : 0x00;
  const mins = clampInt(input.minutesSinceStart ?? 0, 0, 65535);

  const buf = new Uint8Array(4);
  const view = new DataView(buf.buffer);
  view.setInt8(0, rate);
  view.setUint8(1, confirmedBit | battery);
  view.setUint16(2, mins, false);
  return buf;
}

/**
 * Formats a binary layer as grouped 8-bit strings, e.g. "01001000 00000000 ...".
 */
export function toBitString(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join(' ');
}

export function toHexString(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Encodes one layer into its encrypted wire frame AND keeps the unencrypted
 * frame side by side for the UI bit-level before/after inspection.
 */
export function encodeLayerWithDebug(
  input: TelemetryMessageInput,
  layer: LayerNumber,
  key: Uint8Array = DEMO_PRE_SHARED_KEY
): EncodedLayerArtifact {
  const headerByte = packHeaderByte({
    layer,
    scenario: input.scenario,
    replacesEarlier: Boolean(input.replacesEarlier),
    reserved: 0,
  });
  const counter = clampInt(input.counter, 0, 65535);
  const plaintext = packLayerPlaintext(input, layer);

  const aad = new Uint8Array(AAD_BYTES);
  const aadView = new DataView(aad.buffer);
  aadView.setUint8(0, headerByte);
  aadView.setUint16(1, counter, false);

  const nonce = deriveLayerNonce(input.deviceId, layer, counter);
  const { ciphertext, tag4 } = encryptLayerPayload(key, nonce, aad, plaintext);

  const totalLength = AAD_BYTES + plaintext.length + TRUNCATED_TAG_BYTES;
  const wireBytes = new Uint8Array(totalLength);
  wireBytes.set(aad, 0);
  wireBytes.set(ciphertext, AAD_BYTES);
  wireBytes.set(tag4, AAD_BYTES + ciphertext.length);

  const plainBytes = new Uint8Array(totalLength);
  plainBytes.set(aad, 0);
  plainBytes.set(plaintext, AAD_BYTES);
  plainBytes.set(tag4, AAD_BYTES + plaintext.length);

  return {
    layer,
    bytes: wireBytes,
    plainBytes,
    plainBits: toBitString(plainBytes),
    encryptedBits: toBitString(wireBytes),
    byteLength: totalLength,
  };
}

/**
 * Encodes one layer into compact encrypted binary bytes for transmission.
 */
export function encodeLayer(
  input: TelemetryMessageInput,
  layer: LayerNumber,
  key: Uint8Array = DEMO_PRE_SHARED_KEY
): Uint8Array {
  return encodeLayerWithDebug(input, layer, key).bytes;
}

export type DecodeLayerResult =
  | { ok: true; decoded: DecodedLayer }
  | {
      ok: false;
      reason: 'invalid_header' | 'invalid_length' | 'integrity_failed' | 'invalid_payload';
      header: LayerHeader | null;
      counter: number | null;
    };

/**
 * Decodes and verifies a single layer using the expected deviceId for nonce derivation.
 */
export function decodeLayer(
  frame: Uint8Array | ArrayBuffer,
  deviceId: number,
  key: Uint8Array = DEMO_PRE_SHARED_KEY
): DecodeLayerResult {
  const bytes = frame instanceof ArrayBuffer ? new Uint8Array(frame) : frame;
  if (bytes.byteLength < AAD_BYTES + 1 + TRUNCATED_TAG_BYTES) {
    return { ok: false, reason: 'invalid_length', header: null, counter: null };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerByte = view.getUint8(0);
  const header = unpackHeaderByte(headerByte);
  const counter = view.getUint16(1, false);

  if (!header) {
    return { ok: false, reason: 'invalid_header', header: null, counter };
  }

  const expectedLen = expectedWireLength(header.layer, header.scenario);
  if (bytes.byteLength !== expectedLen) {
    return { ok: false, reason: 'invalid_length', header, counter };
  }

  const aad = bytes.subarray(0, AAD_BYTES);
  const ciphertext = bytes.subarray(AAD_BYTES, bytes.byteLength - TRUNCATED_TAG_BYTES);
  const tag4 = bytes.subarray(bytes.byteLength - TRUNCATED_TAG_BYTES);

  const nonce = deriveLayerNonce(deviceId, header.layer, counter);
  const plaintext = decryptLayerPayload(key, nonce, aad, ciphertext, tag4);
  if (!plaintext) {
    return { ok: false, reason: 'integrity_failed', header, counter };
  }

  const pView = new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength);
  const tagHex = toHexString(tag4);

  if (header.layer === 1) {
    const code = pView.getUint8(0);
    const decodedDeviceId = pView.getUint16(1, false);
    if (!isValidEventCode(code) || decodedDeviceId !== deviceId) {
      return { ok: false, reason: 'invalid_payload', header, counter };
    }
    const payload: Layer1Payload = { eventCode: code, deviceId: decodedDeviceId };
    return {
      ok: true,
      decoded: { layer: 1, header, counter, payload, tagHex },
    };
  }

  if (header.layer === 2) {
    let payload: Layer2Payload;
    if (header.scenario === 2) {
      const coarseLat = pView.getUint16(0, false);
      const coarseLon = pView.getUint16(2, false);
      const coords = decodeCoordinates(coarseLat, coarseLon);
      payload = {
        kind: 'sos',
        latitude: coords.latitude,
        longitude: coords.longitude,
      };
    } else {
      const bandRaw = pView.getUint8(0);
      const value = pView.getUint16(1, false);
      if (bandRaw > 2) {
        return { ok: false, reason: 'invalid_payload', header, counter };
      }
      payload = {
        kind: 'water_air',
        band: bandRaw as WaterAirBand,
        value,
      };
    }
    return {
      ok: true,
      decoded: { layer: 2, header, counter, payload, tagHex },
    };
  }

  // Layer 3
  let payload: Layer3Payload;
  if (header.scenario === 2) {
    const fineLatDecimals = pView.getUint8(0);
    const fineLonDecimals = pView.getUint8(1);
    const locationAgeMinutes = pView.getUint8(2);
    const packedFlags = pView.getUint8(3);
    if (fineLatDecimals > 99 || fineLonDecimals > 99) {
      return { ok: false, reason: 'invalid_payload', header, counter };
    }
    const accuracyBand = ((packedFlags >> 6) & 0x03) as AccuracyBand;
    const moving = ((packedFlags >> 5) & 0x01) === 1;
    const batteryLevelRaw = (packedFlags >> 3) & 0x03;
    const batteryLevel = (batteryLevelRaw > 2 ? 2 : batteryLevelRaw) as BatteryLevel;
    const peopleCount = packedFlags & 0x07;

    payload = {
      kind: 'sos',
      fineLatDecimals,
      fineLonDecimals,
      locationAgeMinutes,
      accuracyBand,
      moving,
      batteryLevel,
      peopleCount,
    };
  } else {
    const ratePer10Min = pView.getInt8(0);
    const packedByte = pView.getUint8(1);
    const confirmed = (packedByte & 0x80) !== 0;
    const batteryPercent = packedByte & 0x7f;
    const minutesSinceStart = pView.getUint16(2, false);
    payload = {
      kind: 'water_air',
      ratePer10Min,
      batteryPercent,
      confirmed,
      minutesSinceStart,
    };
  }

  return {
    ok: true,
    decoded: { layer: 3, header, counter, payload, tagHex },
  };
}

/**
 * Resolves the sender deviceId from known registered devices on the receiver side
 * by checking header scenario + counter + 4-byte GCM authentication tag.
 */
export function decodeLayerWithCandidates(
  frame: Uint8Array | ArrayBuffer,
  candidateDeviceIds: number[],
  key: Uint8Array = DEMO_PRE_SHARED_KEY
): { result: DecodeLayerResult; deviceId: number | null } {
  const bytes = frame instanceof ArrayBuffer ? new Uint8Array(frame) : frame;
  if (bytes.byteLength < AAD_BYTES + 1 + TRUNCATED_TAG_BYTES) {
    return {
      result: { ok: false, reason: 'invalid_length', header: null, counter: null },
      deviceId: null,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = unpackHeaderByte(view.getUint8(0));
  const counter = view.getUint16(1, false);
  if (!header) {
    return {
      result: { ok: false, reason: 'invalid_header', header: null, counter },
      deviceId: null,
    };
  }

  const expectedLen = expectedWireLength(header.layer, header.scenario);
  if (bytes.byteLength !== expectedLen) {
    return {
      result: { ok: false, reason: 'invalid_length', header, counter },
      deviceId: null,
    };
  }

  // Prioritize devices matching the readable scenario group first
  const ordered = [...candidateDeviceIds].sort((a, b) => {
    const aMatch =
      (header.scenario === 2 && a >= 2000) ||
      (header.scenario === 1 && a >= 1000 && a < 2000) ||
      (header.scenario === 0 && a < 1000);
    const bMatch =
      (header.scenario === 2 && b >= 2000) ||
      (header.scenario === 1 && b >= 1000 && b < 2000) ||
      (header.scenario === 0 && b < 1000);
    if (aMatch === bMatch) return 0;
    return aMatch ? -1 : 1;
  });

  for (const deviceId of ordered) {
    const res = decodeLayer(bytes, deviceId, key);
    if (res.ok) {
      return { result: res, deviceId };
    }
  }

  return {
    result: { ok: false, reason: 'integrity_failed', header, counter },
    deviceId: null,
  };
}

/**
 * Encodes a compact 6-byte binary acknowledgement frame (receiver -> sender).
 * Format: [deviceId 2B][counter 2B][ackCode 1B][layerNumber 1B]
 */
export function encodeAck(ack: AckFrame): Uint8Array {
  const buf = new Uint8Array(6);
  const view = new DataView(buf.buffer);
  view.setUint16(0, clampInt(ack.deviceId, 0, 65535), false);
  view.setUint16(2, clampInt(ack.counter, 0, 65535), false);
  view.setUint8(4, ack.ackCode);
  view.setUint8(5, clampInt(ack.layerNumber, 0, 3));
  return buf;
}

export function decodeAck(frame: Uint8Array | ArrayBuffer): AckFrame | null {
  const bytes = frame instanceof ArrayBuffer ? new Uint8Array(frame) : frame;
  if (bytes.byteLength !== 6) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const deviceId = view.getUint16(0, false);
  const counter = view.getUint16(2, false);
  const ackCodeRaw = view.getUint8(4);
  const layerNumber = view.getUint8(5);
  if (!isValidAckCode(ackCodeRaw)) return null;
  return {
    deviceId,
    counter,
    ackCode: ackCodeRaw as AckCode,
    layerNumber,
  };
}

/**
 * Builds the plain JSON equivalent of a message so the UI can compare
 * standard JSON payload size against our 10-32 byte binary format.
 */
export function toComparableJson(input: TelemetryMessageInput): string {
  const def = EVENT_CODEBOOK[input.eventCode];
  if (input.scenario === 2) {
    return JSON.stringify({
      deviceId: input.deviceId,
      scenario: 'sos',
      counter: input.counter,
      replacesEarlier: input.replacesEarlier,
      eventCode: input.eventCode,
      meaning: def.label,
      latitude: Number((input.latitude ?? 0).toFixed(4)),
      longitude: Number((input.longitude ?? 0).toFixed(4)),
      locationAgeMinutes: input.locationAgeMinutes ?? 0,
      accuracyBand: input.accuracyBand ?? 1,
      moving: Boolean(input.moving),
      batteryLevel: input.batteryLevel ?? 0,
      peopleCount: input.peopleCount ?? 1,
    });
  }

  if (def.isHeartbeat) {
    return JSON.stringify({
      deviceId: input.deviceId,
      scenario: input.scenario === 1 ? 'air' : 'water',
      counter: input.counter,
      eventCode: input.eventCode,
      meaning: def.label,
    });
  }

  return JSON.stringify({
    deviceId: input.deviceId,
    scenario: input.scenario === 1 ? 'air' : 'water',
    counter: input.counter,
    replacesEarlier: input.replacesEarlier,
    eventCode: input.eventCode,
    meaning: def.label,
    band: input.band ?? 0,
    value: input.value ?? 0,
    ratePer10Min: input.ratePer10Min ?? 0,
    batteryPercent: input.batteryPercent ?? 100,
    confirmed: Boolean(input.confirmed),
    minutesSinceStart: input.minutesSinceStart ?? 0,
  });
}

export function jsonByteLength(input: TelemetryMessageInput): number {
  return new TextEncoder().encode(toComparableJson(input)).byteLength;
}
