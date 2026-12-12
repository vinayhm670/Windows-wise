export type ScenarioGroup = 0 | 1 | 2; // 0 = water, 1 = air, 2 = SOS
export type LayerNumber = 1 | 2 | 3;

export type EventCode =
  | 10 | 11 | 12 | 13
  | 20 | 21 | 22 | 23
  | 30 | 31 | 32 | 33 | 34 | 35
  | 90 | 91;

export type AckCode = 1 | 2 | 3 | 4 | 5 | 6;

export type WaterAirBand = 0 | 1 | 2; // 0 = normal, 1 = high, 2 = danger
export type AccuracyBand = 0 | 1 | 2 | 3; // 0 = ~10m, 1 = ~30m, 2 = ~100m, 3 = ~300m+
export type BatteryLevel = 0 | 1 | 2; // 0 = ok, 1 = low, 2 = critical

export type SeverityLevel = 'normal' | 'watch' | 'warning' | 'critical' | 'fault' | 'silent';

export type PriorityTier = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type DisasterType =
  | 'flood'
  | 'earthquake'
  | 'landslide'
  | 'cyclone'
  | 'forest_fire'
  | 'tsunami'
  | 'heavy_rain'
  | 'drought'
  | 'extreme_temp'
  | 'environmental';

export type SensorSourceKind = 'simulated' | 'hardware';

export interface HistoricalReadingPoint {
  value: number;
  timestamp: number;
  status: 'normal' | 'early_warning' | 'danger';
}

export interface DisasterSensorDefinition {
  deviceId: number;
  disasterType: DisasterType;
  title: string;
  locationName: string;
  latitude: number;
  longitude: number;
  mapX: number; // 0..100 SVG map percentage
  mapY: number; // 0..100 SVG map percentage
  unit: string;
  valueScale: number; // Multiplier to pack decimals into uint16 (e.g., 10 for 5.4 M -> 54)
  thresholdMode: 'above' | 'below';
  normalRangeText: string;
  earlyWarningThreshold: number;
  dangerThreshold: number;
  baselineValue: number;
  stepIncrement: number;
  defaultSourceKind: SensorSourceKind;
  scenario: ScenarioGroup;
}

export interface EventDefinition {
  code: EventCode;
  name: string;
  label: string;
  priority: number;
  priorityTier: PriorityTier;
  scenario: ScenarioGroup;
  severity: Exclude<SeverityLevel, 'silent'>;
  isCancel: boolean;
  isHeartbeat: boolean;
}

export interface AckDefinition {
  code: AckCode;
  name: string;
  label: string;
}

export interface LayerHeader {
  layer: LayerNumber;
  scenario: ScenarioGroup;
  replacesEarlier: boolean;
  reserved: number; // 3 bits (0-7), kept 0 in normal operation
}

export interface Layer1Payload {
  eventCode: EventCode;
  deviceId: number;
}

export interface Layer2WaterAirPayload {
  kind: 'water_air';
  band: WaterAirBand;
  value: number; // Water level in cm, or AQI 0-500
}

export interface Layer2SosPayload {
  kind: 'sos';
  latitude: number; // Coarse degrees (0.01 deg resolution, ~1.1 km)
  longitude: number;
}

export type Layer2Payload = Layer2WaterAirPayload | Layer2SosPayload;

export interface Layer3WaterAirPayload {
  kind: 'water_air';
  ratePer10Min: number; // Signed int8 (-128..127)
  batteryPercent: number; // 0..100 (7 bits)
  confirmed: boolean; // 1 bit: confirmed by a second reading
  minutesSinceStart: number; // uint16
}

export interface Layer3SosPayload {
  kind: 'sos';
  fineLatDecimals: number; // 0..99 (hundredths of a coarse 0.01 deg step -> ~11m)
  fineLonDecimals: number; // 0..99
  locationAgeMinutes: number; // uint8 (0..255)
  accuracyBand: AccuracyBand; // 2 bits
  moving: boolean; // 1 bit
  batteryLevel: BatteryLevel; // 2 bits
  peopleCount: number; // 3 bits (0..7)
}

export type Layer3Payload = Layer3WaterAirPayload | Layer3SosPayload;

export type DecodedLayer =
  | {
      layer: 1;
      header: LayerHeader;
      counter: number;
      payload: Layer1Payload;
      tagHex: string;
    }
  | {
      layer: 2;
      header: LayerHeader;
      counter: number;
      payload: Layer2Payload;
      tagHex: string;
    }
  | {
      layer: 3;
      header: LayerHeader;
      counter: number;
      payload: Layer3Payload;
      tagHex: string;
    };

/**
 * High-level semantic message created by the field device (flood gauge or SOS button)
 * before it gets packed into 1, 2, or 3 independent binary layers.
 */
export interface TelemetryMessageInput {
  deviceId: number;
  scenario: ScenarioGroup;
  counter: number;
  replacesEarlier: boolean;
  eventCode: EventCode;
  // Water / Air fields
  band?: WaterAirBand;
  value?: number;
  ratePer10Min?: number;
  batteryPercent?: number;
  confirmed?: boolean;
  minutesSinceStart?: number;
  // SOS fields
  latitude?: number;
  longitude?: number;
  locationAgeMinutes?: number;
  accuracyBand?: AccuracyBand;
  moving?: boolean;
  batteryLevel?: BatteryLevel;
  peopleCount?: number;
}

export interface EncodedLayerArtifact {
  layer: LayerNumber;
  bytes: Uint8Array;
  plainBytes: Uint8Array; // Frame with plaintext payload (for demo bit comparison)
  plainBits: string;
  encryptedBits: string;
  byteLength: number;
}

export interface AckFrame {
  deviceId: number;
  counter: number;
  ackCode: AckCode;
  layerNumber: number; // 1-3 for layer ACKs or resend request; 0 otherwise
}

export type DecisionAction =
  | 'raise_alarm'
  | 'lower_alert'
  | 'keep_normal'
  | 'mark_sensor_fault'
  | 'mark_silent'
  | 'ignore_duplicate'
  | 'wait_next_layer'
  | 'request_resend'
  | 'integrity_failed'
  | 'cancel_sos'
  | 'mark_safe';

export interface DecisionLogEntry {
  id: string;
  timestamp: number;
  deviceId: number;
  counter: number | null;
  layerNumber: LayerNumber | null;
  action: DecisionAction;
  reason: string;
  eventCode?: EventCode;
  alertLevel: SeverityLevel;
}

export interface DeviceStatusSnapshot {
  deviceId: number;
  packetId?: string;
  disasterType?: DisasterType;
  disasterTitle?: string;
  locationName?: string;
  unit?: string;
  sourceKind?: SensorSourceKind;
  scenario: ScenarioGroup;
  eventCode: EventCode | null;
  eventLabel: string;
  alertLevel: SeverityLevel;
  silent: boolean;
  silentReason: string | null;
  lastHeardAt: number | null;
  lastCounter: number | null;
  // Per-layer receipt & acknowledgement state for the latest active counter
  layersReceived: {
    1: boolean;
    2: boolean;
    3: boolean;
  };
  layerTimestamps: {
    1: number | null;
    2: number | null;
    3: number | null;
  };
  acknowledgedLayers: {
    1: boolean;
    2: boolean;
    3: boolean;
  };
  // Water / Air / Disaster sensor state
  band: WaterAirBand | null;
  value: number | null;
  displayValue?: number | null;
  ratePer10Min: number | null;
  batteryPercent: number | null;
  confirmed: boolean | null;
  minutesSinceStart: number | null;
  history?: HistoricalReadingPoint[];
  // SOS state
  latitude: number | null; // Coarse or combined coarse+fine when Layer 3 arrives
  longitude: number | null;
  hasFineLocation: boolean;
  locationAgeMinutes: number | null;
  accuracyBand: AccuracyBand | null;
  moving: boolean | null;
  batteryLevel: BatteryLevel | null;
  peopleCount: number | null;
  sosCancelled: boolean;
  summaryText: string;
}

export interface WindowTimelineEvent {
  type: 'window_open' | 'layer_received' | 'ack_sent' | 'window_close' | 'error';
  atMs: number;
  relativeMs: number;
  layer?: LayerNumber;
  deviceId?: number;
  counter?: number;
  byteLength?: number;
  note: string;
}

export interface WindowTimelineRecord {
  windowId: string;
  openedAt: number;
  closedAt: number | null;
  durationMs: number | null;
  layer1AtMs: number | null; // relative to window open
  layer2AtMs: number | null;
  layer3AtMs: number | null;
  ackSentAtMs: number | null;
  timeToFirstUsableAlertMs: number | null;
  bytesReceived: number;
  events: WindowTimelineEvent[];
}

export interface RoomDashboardState {
  room: string;
  silentTimeoutMs: number;
  devices: Record<number, DeviceStatusSnapshot>;
  decisions: DecisionLogEntry[];
  timelines: WindowTimelineRecord[];
  activeWindowId: string | null;
  stats: {
    totalFramesReceived: number;
    totalFramesRejected: number;
    totalDuplicatesIgnored: number;
    totalAcksSent: number;
    deliveredAlertsCount?: number;
    readingsReceivedCount?: number;
  };
}

export type ClientRole = 'picker' | 'sender' | 'receiver' | 'solo';

export interface StrategyTrialMetrics {
  windowSeconds: number;
  strategy: 'fifo' | 'priority_only' | 'layered_value_first';
  trials: number;
  criticalDeliveryRate: number; // 0..1
  ciLow: number; // 95% Wilson CI lower bound
  ciHigh: number; // 95% Wilson CI upper bound
  meanTimeToFirstUsableAlertMs: number | null;
  meanBytesSentForCritical: number;
}

export interface PersistedReadingInput {
  room: string;
  packetId: string;
  deviceId: number;
  disasterType: DisasterType;
  eventCode: number;
  value: number;
  unit: string;
  alertLevel: SeverityLevel;
  sourceKind: SensorSourceKind;
  createdAt: number;
}

export interface PersistedAlertInput {
  room: string;
  packetId: string;
  deviceId: number;
  disasterType: DisasterType;
  severity: SeverityLevel;
  title: string;
  reason: string;
  acked: boolean;
  createdAt: number;
}

export interface DisasterStorageAdapter {
  recordReading(input: PersistedReadingInput): void;
  recordAlert(input: PersistedAlertInput): void;
  getRoomCounts(room: string): { readingsCount: number; alertsCount: number };
  clearRoom(room: string): void;
}
