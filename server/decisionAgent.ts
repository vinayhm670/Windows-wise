import {
  ACCURACY_BAND_LABELS,
  BATTERY_LEVEL_LABELS,
  DEVICE_ID_RANGES,
  EVENT_CODEBOOK,
  WATER_AIR_BAND_LABELS,
  getDeviceScenarioFromId,
} from '../shared/codebook.js';
import {
  DISASTER_SENSORS,
  getDisasterSensorById,
  unpackSensorWireValue,
} from '../shared/disasters.js';
import {
  decodeCoordinates,
  decodeLayerWithCandidates,
  encodeAck,
  expectedWireLength,
  unpackHeaderByte,
} from '../shared/binaryFormat.js';
import { DisasterStorage } from './storage.js';
import type {
  AckCode,
  AckFrame,
  DecodedLayer,
  DecisionAction,
  DecisionLogEntry,
  DeviceStatusSnapshot,
  EventCode,
  LayerNumber,
  RoomDashboardState,
  ScenarioGroup,
  SeverityLevel,
  WindowTimelineRecord,
} from '../shared/types.js';

const SEVERITY_RANK: Record<SeverityLevel, number> = {
  normal: 0,
  silent: 1,
  watch: 2,
  fault: 3,
  warning: 4,
  critical: 5,
};

function formatPeopleCount(count: number): string {
  if (count === 0) return '0 people';
  if (count === 1) return 'one person';
  return `${count} people`;
}

function buildDeviceSummary(d: DeviceStatusSnapshot): string {
  if (d.silent && d.silentReason) {
    return d.silentReason;
  }

  if (d.scenario === 2) {
    if (d.sosCancelled) {
      return `SOS cancelled by user ${d.deviceId}`;
    }
    const baseLabel = d.eventLabel.replace(/^SOS:\s*/i, '');
    if (d.layersReceived[3] && d.locationAgeMinutes !== null && d.accuracyBand !== null && d.moving !== null && d.batteryLevel !== null && d.peopleCount !== null) {
      return `${baseLabel}: user ${d.deviceId}, last location ${d.locationAgeMinutes} min ago, ${ACCURACY_BAND_LABELS[d.accuracyBand]}, ${d.moving ? 'moving' : 'stationary'}, ${formatPeopleCount(d.peopleCount)}, battery ${BATTERY_LEVEL_LABELS[d.batteryLevel]}`;
    }
    if (d.layersReceived[2] && d.latitude !== null && d.longitude !== null) {
      return `${baseLabel}: user ${d.deviceId}, coarse area ~1 km (${d.latitude.toFixed(2)}, ${d.longitude.toFixed(2)}), fine details pending`;
    }
    if (d.eventCode !== null) {
      return `${baseLabel}: user ${d.deviceId} (location pending)`;
    }
    return `SOS beacon ${d.deviceId}: standby`;
  }

  // Disaster / Water / Air sensor summary
  if (d.eventCode === 90) {
    return `Device ${d.deviceId}: sensor fault suspected (spike rejected, not a flood alarm)`;
  }
  const sensor = getDisasterSensorById(d.deviceId);
  const unit = sensor?.unit ?? (d.scenario === 1 ? 'AQI' : 'cm');
  const shownVal = d.displayValue ?? d.value;
  const parts: string[] = [];
  if (shownVal !== null && shownVal !== undefined) {
    parts.push(`${shownVal} ${unit}`);
  }
  if (d.ratePer10Min !== null) {
    const sign = d.ratePer10Min >= 0 ? '+' : '';
    parts.push(`rate ${sign}${d.ratePer10Min} ${unit}/10m`);
  } else if (d.eventCode !== null) {
    parts.push(d.eventLabel.toLowerCase());
  }
  if (d.confirmed !== null && d.eventCode !== 10 && d.eventCode !== 20) {
    parts.push(d.confirmed ? 'confirmed' : 'not confirmed');
  }
  const titlePrefix = sensor ? `${sensor.title} (${d.deviceId})` : d.eventLabel;
  if (parts.length === 0) {
    return `${titlePrefix}: ${d.eventLabel}`;
  }
  const statusTag =
    d.alertLevel === 'critical'
      ? 'DANGER'
      : d.alertLevel === 'warning' || d.alertLevel === 'watch'
        ? 'EARLY WARNING'
        : 'NORMAL';
  return `${titlePrefix} [${statusTag}]: ${parts.join(', ')}`;
}

function createInitialDevice(deviceId: number): DeviceStatusSnapshot {
  const scenario = getDeviceScenarioFromId(deviceId);
  const sensor = getDisasterSensorById(deviceId);
  return {
    deviceId,
    packetId: undefined,
    disasterType: sensor?.disasterType,
    disasterTitle: sensor?.title,
    locationName: sensor?.locationName,
    unit: sensor?.unit ?? (scenario === 1 ? 'AQI' : 'cm'),
    sourceKind: sensor?.defaultSourceKind ?? 'simulated',
    scenario,
    eventCode: null,
    eventLabel: scenario === 2 ? 'Standby' : 'Waiting for heartbeat',
    alertLevel: 'normal',
    silent: false,
    silentReason: null,
    lastHeardAt: null,
    lastCounter: null,
    layersReceived: { 1: false, 2: false, 3: false },
    layerTimestamps: { 1: null, 2: null, 3: null },
    acknowledgedLayers: { 1: false, 2: false, 3: false },
    band: null,
    value: null,
    displayValue: null,
    ratePer10Min: null,
    batteryPercent: null,
    confirmed: null,
    minutesSinceStart: null,
    history: [],
    latitude: sensor?.latitude ?? null,
    longitude: sensor?.longitude ?? null,
    hasFineLocation: false,
    locationAgeMinutes: null,
    accuracyBand: null,
    moving: null,
    batteryLevel: null,
    peopleCount: null,
    sosCancelled: false,
    summaryText: `Device ${deviceId}: awaiting first layer`,
  };
}

export interface ProcessFrameOutcome {
  acks: AckFrame[];
  ackBytesList: Uint8Array[];
  decoded: DecodedLayer | null;
  decision: DecisionLogEntry;
  deviceId: number | null;
}

/**
 * Rule-based receiver-side Decision Agent (no machine learning).
 * Handles:
 *  - length & 4-byte AES-GCM tag validation
 *  - per-(device, layer) counter anti-replay / duplicate detection
 *  - incremental Layer 1 -> Layer 2 -> Layer 3 state merging
 *  - plain-English decision logging and binary ACK generation
 *  - missing-heartbeat "silent device" detection
 */
export class DecisionAgent {
  readonly room: string;
  silentTimeoutMs: number;
  private knownDevices: Set<number>;
  private devices = new Map<number, DeviceStatusSnapshot>();
  private highestCounterSeen = new Map<string, number>();
  private seenCountersPerDevice = new Map<number, Map<number, Set<LayerNumber>>>();
  private coarseSosByCounter = new Map<string, { lat: number; lon: number }>();
  private decisions: DecisionLogEntry[] = [];
  private timelines: WindowTimelineRecord[] = [];
  private activeWindowId: string | null = null;
  private storage: DisasterStorage;
  private stats = {
    totalFramesReceived: 0,
    totalFramesRejected: 0,
    totalDuplicatesIgnored: 0,
    totalAcksSent: 0,
    deliveredAlertsCount: 0,
    readingsReceivedCount: 0,
  };
  private decisionSeq = 0;

  constructor(room: string, silentTimeoutMs = 15_000, storage?: DisasterStorage) {
    this.room = room;
    this.silentTimeoutMs = silentTimeoutMs;
    this.storage = storage ?? new DisasterStorage(':memory:');
    this.knownDevices = new Set([
      ...DISASTER_SENSORS.map((s) => s.deviceId),
      DEVICE_ID_RANGES.water.demoDefault,
      DEVICE_ID_RANGES.air.demoDefault,
      DEVICE_ID_RANGES.sos.demoDefault,
    ]);
  }

  registerDevice(deviceId: number): void {
    if (Number.isInteger(deviceId) && deviceId > 0 && deviceId <= 65535) {
      this.knownDevices.add(deviceId);
    }
  }

  getHighestCounters(): Record<number, number> {
    const out: Record<number, number> = {};
    for (const [key, counter] of this.highestCounterSeen.entries()) {
      const devId = Number(key.split(':')[0]);
      if (!Number.isNaN(devId)) {
        out[devId] = Math.max(out[devId] ?? 0, counter);
      }
    }
    return out;
  }

  setSilentTimeoutMs(ms: number): void {
    this.silentTimeoutMs = Math.max(3_000, Math.min(120_000, ms));
  }

  openWindow(windowId: string, now = Date.now()): void {
    // Close any lingering window first
    if (this.activeWindowId) {
      this.closeWindow(this.activeWindowId, now);
    }
    const record: WindowTimelineRecord = {
      windowId,
      openedAt: now,
      closedAt: null,
      durationMs: null,
      layer1AtMs: null,
      layer2AtMs: null,
      layer3AtMs: null,
      ackSentAtMs: null,
      timeToFirstUsableAlertMs: null,
      bytesReceived: 0,
      events: [
        {
          type: 'window_open',
          atMs: now,
          relativeMs: 0,
          note: 'Transmission window opened',
        },
      ],
    };
    this.timelines.unshift(record);
    if (this.timelines.length > 20) {
      this.timelines.pop();
    }
    this.activeWindowId = windowId;
  }

  closeWindow(windowId: string, now = Date.now()): void {
    const target =
      this.timelines.find((t) => t.windowId === windowId) ??
      (this.activeWindowId ? this.timelines.find((t) => t.windowId === this.activeWindowId) : undefined);
    if (target && target.closedAt === null) {
      target.closedAt = now;
      target.durationMs = Math.max(0, now - target.openedAt);
      target.events.push({
        type: 'window_close',
        atMs: now,
        relativeMs: target.durationMs,
        note: `Window closed after ${target.durationMs} ms`,
      });
    }
    if (!target || target.windowId === this.activeWindowId) {
      this.activeWindowId = null;
    }
  }

  private getActiveTimeline(now: number): WindowTimelineRecord {
    let timeline = this.activeWindowId
      ? this.timelines.find((t) => t.windowId === this.activeWindowId)
      : undefined;
    if (!timeline) {
      const autoId = `win-${now}`;
      this.openWindow(autoId, now);
      timeline = this.timelines[0];
    }
    return timeline;
  }

  private recordDecision(
    entry: Omit<DecisionLogEntry, 'id'>
  ): DecisionLogEntry {
    const full: DecisionLogEntry = {
      id: `dec-${++this.decisionSeq}`,
      ...entry,
    };
    this.decisions.unshift(full);
    if (this.decisions.length > 80) {
      this.decisions.pop();
    }
    return full;
  }

  private makeAck(ackCode: AckCode, deviceId: number, counter: number, layerNumber: number): AckFrame {
    this.stats.totalAcksSent++;
    return { deviceId, counter, ackCode, layerNumber };
  }

  /**
   * Inspects the readable prefix of a byte stream to determine how many total bytes
   * the next complete layer requires (used by the server stream reassembler).
   */
  static expectedLayerSizeFromPrefix(prefixBytes: Uint8Array): number | null {
    if (prefixBytes.byteLength < 1) return null;
    const header = unpackHeaderByte(prefixBytes[0]);
    if (!header) return null;
    return expectedWireLength(header.layer, header.scenario);
  }

  /**
   * Processes one raw binary layer frame (or partial fragment discarded at window close).
   */
  processFrame(frame: Uint8Array, now = Date.now()): ProcessFrameOutcome {
    this.stats.totalFramesReceived++;
    const timeline = this.getActiveTimeline(now);
    const relativeMs = Math.max(0, now - timeline.openedAt);

    // 1. Decrypt & verify length + 4-byte GCM tag against registered devices
    const { result, deviceId } = decodeLayerWithCandidates(frame, Array.from(this.knownDevices));

    if (!result.ok || deviceId === null) {
      this.stats.totalFramesRejected++;
      const reasonCode = !result.ok ? result.reason : 'integrity_failed';
      const header = !result.ok ? result.header : null;
      const counter = !result.ok ? result.counter : null;
      const layerNum = header?.layer ?? null;

      const reasonText =
        reasonCode === 'invalid_length'
          ? `Discarded incomplete/invalid ${frame.byteLength}-byte fragment${layerNum ? ` (Layer ${layerNum})` : ''} — window closed mid-layer or packet truncated`
          : `Integrity check failed (4-byte AES-GCM tag mismatch) on ${layerNum ? `Layer ${layerNum}` : 'frame'}${counter !== null ? ` #${counter}` : ''} — packet rejected`;

      timeline.events.push({
        type: 'error',
        atMs: now,
        relativeMs,
        layer: layerNum ?? undefined,
        counter: counter ?? undefined,
        byteLength: frame.byteLength,
        note: reasonText,
      });

      const acks: AckFrame[] = [];
      if (counter !== null && layerNum !== null) {
        // Use deviceId 0 if unknown because tag failed, or best guess by scenario
        const guessId = this.guessDeviceForScenario(header?.scenario ?? 0);
        acks.push(this.makeAck(5, guessId, counter, layerNum));
        acks.push(this.makeAck(4, guessId, counter, layerNum));
      }

      const decision = this.recordDecision({
        timestamp: now,
        deviceId: 0,
        counter,
        layerNumber: layerNum,
        action: 'integrity_failed',
        reason: reasonText,
        alertLevel: 'warning',
      });

      return {
        acks,
        ackBytesList: acks.map(encodeAck),
        decoded: null,
        decision,
        deviceId: null,
      };
    }

    const decoded = result.decoded;
    const counterKey = `${deviceId}:${decoded.layer}`;
    const highestSeen = this.highestCounterSeen.get(counterKey) ?? 0;

    // 2. Anti-replay and duplicate check (strictly increasing counter per device + layer)
    if (decoded.counter <= highestSeen) {
      this.stats.totalDuplicatesIgnored++;
      const reason = `Ignored duplicate or replayed Layer ${decoded.layer} (counter #${decoded.counter} <= highest seen #${highestSeen}) from device ${deviceId}`;
      const ack = this.makeAck(6, deviceId, decoded.counter, decoded.layer);
      timeline.events.push({
        type: 'ack_sent',
        atMs: now,
        relativeMs,
        layer: decoded.layer,
        deviceId,
        counter: decoded.counter,
        note: `ACK 6 (duplicate/replay ignored) for L${decoded.layer} #${decoded.counter}`,
      });

      const device = this.devices.get(deviceId);
      const decision = this.recordDecision({
        timestamp: now,
        deviceId,
        counter: decoded.counter,
        layerNumber: decoded.layer,
        action: 'ignore_duplicate',
        reason,
        alertLevel: device?.alertLevel ?? 'normal',
      });

      return {
        acks: [ack],
        ackBytesList: [encodeAck(ack)],
        decoded: null,
        decision,
        deviceId,
      };
    }

    // Valid new layer! Record highest counter seen for anti-replay
    this.highestCounterSeen.set(counterKey, decoded.counter);

    let device = this.devices.get(deviceId);
    if (!device) {
      device = createInitialDevice(deviceId);
      this.devices.set(deviceId, device);
    }

    // Track if this is a brand-new counter for this device
    if (device.lastCounter !== decoded.counter) {
      device.lastCounter = decoded.counter;
      device.packetId = `${deviceId}-${decoded.counter}`;
      device.layersReceived = { 1: false, 2: false, 3: false };
      device.layerTimestamps = { 1: null, 2: null, 3: null };
      device.acknowledgedLayers = { 1: false, 2: false, 3: false };
      if (decoded.header.scenario === 2) {
        device.hasFineLocation = false;
      }
    }

    let counterLayers = this.seenCountersPerDevice.get(deviceId);
    if (!counterLayers) {
      counterLayers = new Map();
      this.seenCountersPerDevice.set(deviceId, counterLayers);
    }
    let layerSet = counterLayers.get(decoded.counter);
    if (!layerSet) {
      layerSet = new Set();
      counterLayers.set(decoded.counter, layerSet);
    }
    layerSet.add(decoded.layer);

    device.lastHeardAt = now;
    device.silent = false;
    device.silentReason = null;
    device.layersReceived[decoded.layer] = true;
    device.layerTimestamps[decoded.layer] = now;

    // Record timeline arrival timestamp
    timeline.bytesReceived += frame.byteLength;
    if (decoded.layer === 1 && timeline.layer1AtMs === null) {
      timeline.layer1AtMs = relativeMs;
      if (timeline.timeToFirstUsableAlertMs === null) {
        timeline.timeToFirstUsableAlertMs = relativeMs;
      }
    } else if (decoded.layer === 2 && timeline.layer2AtMs === null) {
      timeline.layer2AtMs = relativeMs;
    } else if (decoded.layer === 3 && timeline.layer3AtMs === null) {
      timeline.layer3AtMs = relativeMs;
    }

    timeline.events.push({
      type: 'layer_received',
      atMs: now,
      relativeMs,
      layer: decoded.layer,
      deviceId,
      counter: decoded.counter,
      byteLength: frame.byteLength,
      note: `Layer ${decoded.layer} complete (${frame.byteLength} B, #${decoded.counter})`,
    });

    // 3. Run rule-based Decision Agent logic per layer
    const acks: AckFrame[] = [];
    let action: DecisionAction = 'wait_next_layer';
    let reason = '';

    if (decoded.layer === 1) {
      const def = EVENT_CODEBOOK[decoded.payload.eventCode];
      const prevLevel = device.alertLevel;
      device.eventCode = def.code;
      device.eventLabel = def.label;
      device.scenario = decoded.header.scenario;

      if (def.code === 34) {
        device.sosCancelled = true;
        device.alertLevel = 'normal';
        action = 'cancel_sos';
        reason = `SOS CANCELLED (code 34, replacesEarlier=${decoded.header.replacesEarlier}) by user ${deviceId} — prior emergency closed`;
      } else if (def.code === 35) {
        device.sosCancelled = false;
        device.alertLevel = 'normal';
        action = 'mark_safe';
        reason = `User ${deviceId} sent "I am safe" check-in (code 35) — cleared alert`;
      } else if (def.code === 90) {
        device.alertLevel = 'fault';
        action = 'mark_sensor_fault';
        reason = `Sensor fault suspected (code 90) on device ${deviceId} — logged as maintenance fault, NOT a flood alarm`;
      } else if (def.code === 10 || def.code === 20) {
        device.alertLevel = 'normal';
        if (prevLevel !== 'normal') {
          action = 'lower_alert';
          reason = `Normal heartbeat (code ${def.code}) from device ${deviceId} -> alert lowered back to normal`;
        } else {
          action = 'keep_normal';
          reason = `Heartbeat (code ${def.code}) from device ${deviceId} -> healthy and normal`;
        }
      } else if (def.code === 91) {
        device.alertLevel = SEVERITY_RANK[prevLevel] > SEVERITY_RANK.watch ? prevLevel : 'watch';
        action = 'raise_alarm';
        reason = `Low battery (code 91) reported by device ${deviceId}`;
      } else {
        // Elevated flood/air/SOS alert
        device.sosCancelled = false;
        const nextSeverity = def.severity;
        if (SEVERITY_RANK[nextSeverity] < SEVERITY_RANK[prevLevel] && prevLevel !== 'fault') {
          action = 'lower_alert';
          reason = `${def.label} (code ${def.code}) from device ${deviceId} -> stepped alert down from ${prevLevel} to ${nextSeverity}`;
        } else {
          action = 'raise_alarm';
          reason = `Layer 1 alert from device ${deviceId}: ${def.label} (code ${def.code}, priority ${def.priority})`;
        }
        device.alertLevel = nextSeverity;
        if (def.code >= 30 && def.code <= 33) {
          const packetId = device.packetId ?? `${deviceId}-${decoded.counter}`;
          this.storage.recordAlert({
            room: this.room,
            packetId,
            deviceId,
            disasterType: 'environmental',
            severity: nextSeverity,
            title: def.label,
            reason,
            acked: true,
            createdAt: now,
          });
          this.stats.deliveredAlertsCount = this.storage.getRoomCounts(this.room).alertsCount;
        }
      }

      acks.push(this.makeAck(1, deviceId, decoded.counter, 1));
      device.acknowledgedLayers[1] = true;
    } else if (decoded.layer === 2) {
      if (decoded.payload.kind === 'water_air') {
        const sensor = getDisasterSensorById(deviceId);
        device.band = decoded.payload.band;
        device.value = decoded.payload.value;
        const displayVal = sensor
          ? unpackSensorWireValue(sensor, decoded.payload.value)
          : decoded.payload.value;
        device.displayValue = displayVal;
        const unit = sensor?.unit ?? (decoded.header.scenario === 1 ? 'AQI' : 'cm');
        const bandText = WATER_AIR_BAND_LABELS[decoded.payload.band];

        if (!layerSet.has(1)) {
          action = 'request_resend';
          reason = `Layer 2 arrived (${displayVal} ${unit}, band: ${bandText}) for #${decoded.counter}, but Layer 1 is missing -> requested resend of Layer 1`;
          acks.push(this.makeAck(4, deviceId, decoded.counter, 1));
        } else if (decoded.payload.band === 2 && device.eventCode !== 90) {
          device.alertLevel = 'critical';
          action = 'raise_alarm';
          reason = `${sensor?.title ?? `Device ${deviceId}`} DANGER (${displayVal} ${unit})`;
        } else if (decoded.payload.band === 1 && device.eventCode !== 90) {
          device.alertLevel = 'warning';
          action = 'raise_alarm';
          reason = `${sensor?.title ?? `Device ${deviceId}`} EARLY WARNING (${displayVal} ${unit})`;
        } else if (decoded.payload.band === 0 && device.eventCode !== 90) {
          device.alertLevel = 'normal';
          action = 'keep_normal';
          reason = `${sensor?.title ?? `Device ${deviceId}`} normal reading (${displayVal} ${unit})`;
        } else {
          action = device.alertLevel === 'normal' ? 'keep_normal' : 'raise_alarm';
          reason = `Layer 2 confirmed severity on device ${deviceId}: ${bandText} (${displayVal} ${unit})`;
        }

        // Record history & persist to SQLite database
        const pointStatus: 'normal' | 'early_warning' | 'danger' =
          device.alertLevel === 'critical'
            ? 'danger'
            : device.alertLevel === 'warning' || device.alertLevel === 'watch'
              ? 'early_warning'
              : 'normal';
        device.history = [
          ...(device.history ?? []),
          { value: displayVal, timestamp: now, status: pointStatus },
        ].slice(-24);

        this.stats.readingsReceivedCount++;
        const packetId = device.packetId ?? `${deviceId}-${decoded.counter}`;
        this.storage.recordReading({
          room: this.room,
          packetId,
          deviceId,
          disasterType: sensor?.disasterType ?? 'flood',
          eventCode: device.eventCode ?? 11,
          value: displayVal,
          unit,
          alertLevel: device.alertLevel,
          sourceKind: device.sourceKind ?? 'simulated',
          createdAt: now,
        });
        if (device.alertLevel === 'critical' || device.alertLevel === 'warning') {
          this.storage.recordAlert({
            room: this.room,
            packetId,
            deviceId,
            disasterType: sensor?.disasterType ?? 'flood',
            severity: device.alertLevel,
            title: sensor?.title ?? `Device ${deviceId}`,
            reason,
            acked: true,
            createdAt: now,
          });
          this.stats.deliveredAlertsCount = this.storage.getRoomCounts(this.room).alertsCount;
        }
      } else {
        // SOS coarse location
        device.latitude = decoded.payload.latitude;
        device.longitude = decoded.payload.longitude;
        device.hasFineLocation = false;
        this.coarseSosByCounter.set(`${deviceId}:${decoded.counter}`, {
          lat: decoded.payload.latitude,
          lon: decoded.payload.longitude,
        });

        if (!layerSet.has(1)) {
          action = 'request_resend';
          reason = `SOS Layer 2 coarse location arrived (${decoded.payload.latitude.toFixed(2)}, ${decoded.payload.longitude.toFixed(2)}), requesting missing Layer 1`;
          acks.push(this.makeAck(4, deviceId, decoded.counter, 1));
        } else {
          action = device.sosCancelled ? 'cancel_sos' : 'raise_alarm';
          reason = `Layer 2 ~1 km coarse area decoded for user ${deviceId}: (${decoded.payload.latitude.toFixed(2)}, ${decoded.payload.longitude.toFixed(2)})`;
        }
      }

      acks.push(this.makeAck(2, deviceId, decoded.counter, 2));
      device.acknowledgedLayers[2] = true;
    } else {
      // Layer 3
      if (decoded.payload.kind === 'water_air') {
        device.ratePer10Min = decoded.payload.ratePer10Min;
        device.batteryPercent = decoded.payload.batteryPercent;
        device.confirmed = decoded.payload.confirmed;
        device.minutesSinceStart = decoded.payload.minutesSinceStart;
        const unit = decoded.header.scenario === 1 ? 'AQI' : 'cm';
        const sign = decoded.payload.ratePer10Min >= 0 ? '+' : '';

        if (!layerSet.has(1)) {
          action = 'request_resend';
          reason = `Layer 3 arrived before Layer 1 on #${decoded.counter} -> requested resend of Layer 1`;
          acks.push(this.makeAck(4, deviceId, decoded.counter, 1));
        } else {
          action = device.alertLevel === 'normal' ? 'keep_normal' : 'raise_alarm';
          reason = `Layer 3 detail for device ${deviceId}: ${sign}${decoded.payload.ratePer10Min} ${unit}/10m, ${decoded.payload.confirmed ? 'confirmed by 2nd reading' : 'unconfirmed'}, battery ${decoded.payload.batteryPercent}%`;
        }
      } else {
        // SOS fine location & rescuer details
        const coarse = this.coarseSosByCounter.get(`${deviceId}:${decoded.counter}`);
        if (coarse) {
          const coarseLatIdx = Math.round((coarse.lat + 90) * 100);
          const coarseLonIdx = Math.round((coarse.lon + 180) * 100);
          const combined = decodeCoordinates(
            coarseLatIdx,
            coarseLonIdx,
            decoded.payload.fineLatDecimals,
            decoded.payload.fineLonDecimals
          );
          device.latitude = combined.latitude;
          device.longitude = combined.longitude;
          device.hasFineLocation = true;
        }
        device.locationAgeMinutes = decoded.payload.locationAgeMinutes;
        device.accuracyBand = decoded.payload.accuracyBand;
        device.moving = decoded.payload.moving;
        device.batteryLevel = decoded.payload.batteryLevel;
        device.peopleCount = decoded.payload.peopleCount;

        if (!layerSet.has(1)) {
          action = 'request_resend';
          reason = `SOS Layer 3 arrived before Layer 1 on #${decoded.counter} -> requested resend of Layer 1`;
          acks.push(this.makeAck(4, deviceId, decoded.counter, 1));
        } else {
          action = device.sosCancelled ? 'cancel_sos' : 'raise_alarm';
          reason = `Layer 3 fine rescuer context received for user ${deviceId} (~10 m coords, ${ACCURACY_BAND_LABELS[decoded.payload.accuracyBand]})`;
        }
      }

      acks.push(this.makeAck(3, deviceId, decoded.counter, 3));
      device.acknowledgedLayers[3] = true;
    }

    device.summaryText = buildDeviceSummary(device);

    const ackNow = now;
    const ackRel = Math.max(0, ackNow - timeline.openedAt);
    timeline.ackSentAtMs = ackRel;
    for (const ack of acks) {
      timeline.events.push({
        type: 'ack_sent',
        atMs: ackNow,
        relativeMs: ackRel,
        layer: (ack.layerNumber || undefined) as LayerNumber | undefined,
        deviceId,
        counter: decoded.counter,
        note: `Sent ACK ${ack.ackCode} for L${ack.layerNumber} #${decoded.counter}`,
      });
    }

    const decision = this.recordDecision({
      timestamp: now,
      deviceId,
      counter: decoded.counter,
      layerNumber: decoded.layer,
      action,
      reason,
      eventCode: decoded.layer === 1 ? decoded.payload.eventCode : device.eventCode ?? undefined,
      alertLevel: device.alertLevel,
    });

    return {
      acks,
      ackBytesList: acks.map(encodeAck),
      decoded,
      decision,
      deviceId,
    };
  }

  /**
   * Checks continuous-heartbeat devices (water/air gauges) for missing heartbeats.
   * Returns newly marked-silent decisions so the server can push live updates.
   */
  checkSilentDevices(now = Date.now()): DecisionLogEntry[] {
    const newAlerts: DecisionLogEntry[] = [];
    for (const device of this.devices.values()) {
      // Only monitor continuous-heartbeat sensors (water/air); SOS devices send only on button press
      if (device.scenario === 2) continue;
      if (device.lastHeardAt === null || device.silent) continue;

      const elapsedMs = now - device.lastHeardAt;
      if (elapsedMs >= this.silentTimeoutMs) {
        device.silent = true;
        device.alertLevel = 'silent';
        const secs = Math.round(elapsedMs / 1000);
        const reason = `Device ${device.deviceId} marked SILENT: no heartbeat received for ${secs} s (threshold ${Math.round(this.silentTimeoutMs / 1000)} s)`;
        device.silentReason = reason;
        device.summaryText = reason;

        newAlerts.push(
          this.recordDecision({
            timestamp: now,
            deviceId: device.deviceId,
            counter: device.lastCounter,
            layerNumber: null,
            action: 'mark_silent',
            reason,
            alertLevel: 'silent',
          })
        );
      }
    }
    return newAlerts;
  }

  private guessDeviceForScenario(scenario: ScenarioGroup): number {
    for (const id of this.knownDevices) {
      if (getDeviceScenarioFromId(id) === scenario) return id;
    }
    if (scenario === 2) return DEVICE_ID_RANGES.sos.demoDefault;
    if (scenario === 1) return DEVICE_ID_RANGES.air.demoDefault;
    return DEVICE_ID_RANGES.water.demoDefault;
  }

  reset(): void {
    this.devices.clear();
    this.highestCounterSeen.clear();
    this.seenCountersPerDevice.clear();
    this.coarseSosByCounter.clear();
    this.decisions = [];
    this.timelines = [];
    this.activeWindowId = null;
    this.storage.clearRoom(this.room);
    this.stats = {
      totalFramesReceived: 0,
      totalFramesRejected: 0,
      totalDuplicatesIgnored: 0,
      totalAcksSent: 0,
      deliveredAlertsCount: 0,
      readingsReceivedCount: 0,
    };
  }

  getSnapshot(): RoomDashboardState {
    const devicesObj: Record<number, DeviceStatusSnapshot> = {};
    for (const [id, d] of this.devices.entries()) {
      devicesObj[id] = {
        ...d,
        history: d.history ? [...d.history] : [],
        layersReceived: { ...d.layersReceived },
        layerTimestamps: { ...d.layerTimestamps },
        acknowledgedLayers: { ...d.acknowledgedLayers },
      };
    }
    return {
      room: this.room,
      silentTimeoutMs: this.silentTimeoutMs,
      devices: devicesObj,
      decisions: [...this.decisions],
      timelines: this.timelines.map((t) => ({
        ...t,
        events: [...t.events],
      })),
      activeWindowId: this.activeWindowId,
      stats: { ...this.stats },
    };
  }
}
