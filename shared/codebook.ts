import type {
  AckCode,
  AckDefinition,
  AccuracyBand,
  BatteryLevel,
  EventCode,
  EventDefinition,
  ScenarioGroup,
  WaterAirBand,
} from './types.js';

/**
 * shared/codebook.ts is the ONLY place where event meanings, priority scores,
 * device ID ranges, scenario groups, and acknowledgement meanings are defined.
 * Both the sender and the receiver import this table; the table itself is NOT secret.
 */

export const SCENARIO_GROUPS: Record<ScenarioGroup, { id: ScenarioGroup; name: string; label: string }> = {
  0: { id: 0, name: 'water', label: 'Flood & Disaster Sensors' },
  1: { id: 1, name: 'air', label: 'Environmental / Air Sensor' },
  2: { id: 2, name: 'sos', label: 'Personal SOS Beacon' },
};

export const DEVICE_ID_RANGES = {
  water: { min: 1, max: 999, demoDefault: 101, label: 'Disaster gauges (1-999)' },
  air: { min: 1000, max: 1999, demoDefault: 1001, label: 'Environmental / Air sensors (1000-1999)' },
  sos: { min: 2000, max: 65535, demoDefault: 2041, label: 'SOS devices (2000+)' },
} as const;

export const EVENT_CODEBOOK: Record<EventCode, EventDefinition> = {
  // Water / Flood & Multi-Disaster sensor events
  10: {
    code: 10,
    name: 'WATER_NORMAL',
    label: 'Water level normal / heartbeat',
    priority: 10,
    priorityTier: 'LOW',
    scenario: 0,
    severity: 'normal',
    isCancel: false,
    isHeartbeat: true,
  },
  11: {
    code: 11,
    name: 'WATER_WATCH',
    label: 'Normal telemetry / Watch',
    priority: 40,
    priorityTier: 'MEDIUM',
    scenario: 0,
    severity: 'watch',
    isCancel: false,
    isHeartbeat: false,
  },
  12: {
    code: 12,
    name: 'WATER_WARNING',
    label: 'Early Warning: approaching danger',
    priority: 70,
    priorityTier: 'HIGH',
    scenario: 0,
    severity: 'warning',
    isCancel: false,
    isHeartbeat: false,
  },
  13: {
    code: 13,
    name: 'WATER_CRITICAL',
    label: 'Danger: critical disaster threshold',
    priority: 95,
    priorityTier: 'CRITICAL',
    scenario: 0,
    severity: 'critical',
    isCancel: false,
    isHeartbeat: false,
  },

  // Air quality / Environmental events
  20: {
    code: 20,
    name: 'AIR_NORMAL',
    label: 'Air quality normal',
    priority: 10,
    priorityTier: 'LOW',
    scenario: 1,
    severity: 'normal',
    isCancel: false,
    isHeartbeat: true,
  },
  21: {
    code: 21,
    name: 'AIR_WATCH',
    label: 'Air Watch / Telemetry',
    priority: 40,
    priorityTier: 'MEDIUM',
    scenario: 1,
    severity: 'watch',
    isCancel: false,
    isHeartbeat: false,
  },
  22: {
    code: 22,
    name: 'AIR_UNHEALTHY',
    label: 'Air Early Warning / Unhealthy',
    priority: 70,
    priorityTier: 'HIGH',
    scenario: 1,
    severity: 'warning',
    isCancel: false,
    isHeartbeat: false,
  },
  23: {
    code: 23,
    name: 'AIR_HAZARDOUS',
    label: 'Air Danger / Hazardous',
    priority: 95,
    priorityTier: 'CRITICAL',
    scenario: 1,
    severity: 'critical',
    isCancel: false,
    isHeartbeat: false,
  },

  // Personal SOS events (Highest CRITICAL priority)
  30: {
    code: 30,
    name: 'SOS_LOST',
    label: 'SOS: Lost',
    priority: 100,
    priorityTier: 'CRITICAL',
    scenario: 2,
    severity: 'critical',
    isCancel: false,
    isHeartbeat: false,
  },
  31: {
    code: 31,
    name: 'SOS_MEDICAL',
    label: 'SOS: Medical emergency',
    priority: 100,
    priorityTier: 'CRITICAL',
    scenario: 2,
    severity: 'critical',
    isCancel: false,
    isHeartbeat: false,
  },
  32: {
    code: 32,
    name: 'SOS_DANGER',
    label: 'SOS: Danger/threat',
    priority: 100,
    priorityTier: 'CRITICAL',
    scenario: 2,
    severity: 'critical',
    isCancel: false,
    isHeartbeat: false,
  },
  33: {
    code: 33,
    name: 'SOS_TRAPPED',
    label: 'SOS: Trapped',
    priority: 100,
    priorityTier: 'CRITICAL',
    scenario: 2,
    severity: 'critical',
    isCancel: false,
    isHeartbeat: false,
  },
  34: {
    code: 34,
    name: 'SOS_CANCELLED',
    label: 'SOS cancelled, replaces earlier SOS',
    priority: 100,
    priorityTier: 'CRITICAL',
    scenario: 2,
    severity: 'normal',
    isCancel: true,
    isHeartbeat: false,
  },
  35: {
    code: 35,
    name: 'SOS_SAFE',
    label: 'I am safe / check-in',
    priority: 40,
    priorityTier: 'MEDIUM',
    scenario: 2,
    severity: 'normal',
    isCancel: false,
    isHeartbeat: false,
  },

  // Device health & sensor integrity events
  90: {
    code: 90,
    name: 'SENSOR_FAULT',
    label: 'Sensor fault suspected',
    priority: 70,
    priorityTier: 'HIGH',
    scenario: 0,
    severity: 'fault',
    isCancel: false,
    isHeartbeat: false,
  },
  91: {
    code: 91,
    name: 'LOW_BATTERY',
    label: 'Low battery',
    priority: 10,
    priorityTier: 'LOW',
    scenario: 0,
    severity: 'watch',
    isCancel: false,
    isHeartbeat: false,
  },
};

export const ACK_CODEBOOK: Record<AckCode, AckDefinition> = {
  1: { code: 1, name: 'ACK_LAYER_1', label: 'Layer 1 received' },
  2: { code: 2, name: 'ACK_LAYER_2', label: 'Layer 2 received' },
  3: { code: 3, name: 'ACK_LAYER_3', label: 'Layer 3 received' },
  4: { code: 4, name: 'ACK_RESEND_LAYER', label: 'Resend the named layer' },
  5: { code: 5, name: 'ACK_INTEGRITY_FAILED', label: 'Integrity check failed' },
  6: { code: 6, name: 'ACK_DUPLICATE_IGNORED', label: 'Duplicate or replay ignored' },
};

export const WATER_AIR_BAND_LABELS: Record<WaterAirBand, string> = {
  0: 'normal',
  1: 'early warning',
  2: 'danger',
};

export const ACCURACY_BAND_LABELS: Record<AccuracyBand, string> = {
  0: 'within about 10 m',
  1: 'within about 30 m',
  2: 'within about 100 m',
  3: 'within about 300 m',
};

export const BATTERY_LEVEL_LABELS: Record<BatteryLevel, string> = {
  0: 'ok',
  1: 'low',
  2: 'critical',
};

export function isValidEventCode(code: number): code is EventCode {
  return Object.prototype.hasOwnProperty.call(EVENT_CODEBOOK, code);
}

export function lookupEvent(code: number): EventDefinition | null {
  return isValidEventCode(code) ? EVENT_CODEBOOK[code] : null;
}

export function isValidAckCode(code: number): code is AckCode {
  return Object.prototype.hasOwnProperty.call(ACK_CODEBOOK, code);
}

export function lookupAck(code: number): AckDefinition | null {
  return isValidAckCode(code) ? ACK_CODEBOOK[code] : null;
}

export function getDeviceScenarioFromId(deviceId: number): ScenarioGroup {
  if (deviceId >= DEVICE_ID_RANGES.sos.min) return 2;
  if (deviceId >= DEVICE_ID_RANGES.air.min) return 1;
  return 0;
}

/**
 * Normal heartbeats (code 10 / 20) send Layer 1 only (10 bytes).
 * All elevated alerts, faults, and SOS actions send all three layers
 * unless battery conservation drops Layer 3.
 */
export function getLayersRequiredForEvent(code: EventCode, lowBattery = false): (1 | 2 | 3)[] {
  const def = EVENT_CODEBOOK[code];
  if (def.isHeartbeat) {
    return [1];
  }
  if (lowBattery) {
    return [1, 2];
  }
  return [1, 2, 3];
}
