import type { DisasterSensorDefinition, EventCode, WaterAirBand } from './types.js';

/**
 * Complete catalog of the 10 monitored natural disaster categories.
 * Each sensor maps onto the SWBP 3-layer binary protocol via its deviceId and valueScale
 * so decimal measurements (e.g. 5.4 M earthquake or 2.6 m tsunami) pack cleanly into uint16.
 */
export const DISASTER_SENSORS: DisasterSensorDefinition[] = [
  {
    deviceId: 101,
    disasterType: 'flood',
    title: 'Flood & Rising Water Levels',
    locationName: 'River Sector A — Bridge Gauge',
    latitude: 12.9716,
    longitude: 77.5946,
    mapX: 22,
    mapY: 36,
    unit: 'level',
    valueScale: 1,
    thresholdMode: 'above',
    normalRangeText: '10–12 NORMAL | 13–17 DANGER – EXTREME SEVERITY',
    earlyWarningThreshold: 13,
    dangerThreshold: 13,
    baselineValue: 10,
    stepIncrement: 1,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 102,
    disasterType: 'earthquake',
    title: 'Earthquakes',
    locationName: 'Fault Ridge Station B',
    latitude: 13.0211,
    longitude: 77.6412,
    mapX: 46,
    mapY: 20,
    unit: 'M',
    valueScale: 10,
    thresholdMode: 'above',
    normalRangeText: '< 3.5 M Normal | >= 5.0 M Danger',
    earlyWarningThreshold: 3.5,
    dangerThreshold: 5.0,
    baselineValue: 1.8,
    stepIncrement: 0.6,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 103,
    disasterType: 'landslide',
    title: 'Landslides',
    locationName: 'Hillside Slope C',
    latitude: 12.942,
    longitude: 77.531,
    mapX: 16,
    mapY: 66,
    unit: 'mm/h',
    valueScale: 1,
    thresholdMode: 'above',
    normalRangeText: '< 15 mm/h Normal | >= 30 mm/h Danger',
    earlyWarningThreshold: 15,
    dangerThreshold: 30,
    baselineValue: 4,
    stepIncrement: 4,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 104,
    disasterType: 'cyclone',
    title: 'Cyclones & Extreme Winds',
    locationName: 'Coastal Tower D',
    latitude: 12.995,
    longitude: 77.71,
    mapX: 82,
    mapY: 28,
    unit: 'km/h',
    valueScale: 1,
    thresholdMode: 'above',
    normalRangeText: '< 62 km/h Normal | >= 90 km/h Danger',
    earlyWarningThreshold: 62,
    dangerThreshold: 90,
    baselineValue: 26,
    stepIncrement: 12,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 105,
    disasterType: 'forest_fire',
    title: 'Forest Fires',
    locationName: 'Pine Reserve East',
    latitude: 13.05,
    longitude: 77.68,
    mapX: 72,
    mapY: 54,
    unit: '°C',
    valueScale: 1,
    thresholdMode: 'above',
    normalRangeText: '< 45 °C Normal | >= 65 °C Danger',
    earlyWarningThreshold: 45,
    dangerThreshold: 65,
    baselineValue: 31,
    stepIncrement: 7,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 106,
    disasterType: 'tsunami',
    title: 'Tsunamis',
    locationName: 'Offshore Buoy F',
    latitude: 12.905,
    longitude: 77.74,
    mapX: 88,
    mapY: 74,
    unit: 'm',
    valueScale: 10,
    thresholdMode: 'above',
    normalRangeText: '< 1.2 m Normal | >= 2.5 m Danger',
    earlyWarningThreshold: 1.2,
    dangerThreshold: 2.5,
    baselineValue: 0.5,
    stepIncrement: 0.4,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 107,
    disasterType: 'heavy_rain',
    title: 'Heavy Rainfall',
    locationName: 'Catchment Basin G',
    latitude: 12.96,
    longitude: 77.57,
    mapX: 38,
    mapY: 48,
    unit: 'mm/h',
    valueScale: 1,
    thresholdMode: 'above',
    normalRangeText: '< 30 mm/h Normal | >= 60 mm/h Danger',
    earlyWarningThreshold: 30,
    dangerThreshold: 60,
    baselineValue: 8,
    stepIncrement: 9,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 108,
    disasterType: 'drought',
    title: 'Drought Conditions',
    locationName: 'Dryland Aquifer H',
    latitude: 13.08,
    longitude: 77.52,
    mapX: 28,
    mapY: 16,
    unit: '%',
    valueScale: 1,
    thresholdMode: 'below',
    normalRangeText: '>= 30% Moisture Normal | < 18% Danger',
    earlyWarningThreshold: 29,
    dangerThreshold: 18,
    baselineValue: 46,
    stepIncrement: -5,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 109,
    disasterType: 'extreme_temp',
    title: 'Extreme Temperatures',
    locationName: 'Urban Heat Station J',
    latitude: 12.93,
    longitude: 77.62,
    mapX: 56,
    mapY: 78,
    unit: '°C',
    valueScale: 1,
    thresholdMode: 'above',
    normalRangeText: '< 38 °C Normal | >= 44 °C Danger',
    earlyWarningThreshold: 38,
    dangerThreshold: 44,
    baselineValue: 32,
    stepIncrement: 3,
    defaultSourceKind: 'simulated',
    scenario: 0,
  },
  {
    deviceId: 1001,
    disasterType: 'environmental',
    title: 'Other Environmental Emergencies',
    locationName: 'Industrial Hazmat / Air K',
    latitude: 12.99,
    longitude: 77.6,
    mapX: 54,
    mapY: 40,
    unit: 'AQI',
    valueScale: 1,
    thresholdMode: 'above',
    normalRangeText: '< 100 AQI Normal | >= 201 AQI Danger',
    earlyWarningThreshold: 100,
    dangerThreshold: 201,
    baselineValue: 48,
    stepIncrement: 25,
    defaultSourceKind: 'simulated',
    scenario: 1,
  },
];

export function getDisasterSensorById(deviceId: number): DisasterSensorDefinition | undefined {
  return DISASTER_SENSORS.find((s) => s.deviceId === deviceId);
}

export function packSensorWireValue(sensor: DisasterSensorDefinition, displayValue: number): number {
  return Math.max(0, Math.round(displayValue * sensor.valueScale));
}

export function unpackSensorWireValue(sensor: DisasterSensorDefinition, wireValue: number): number {
  if (sensor.valueScale === 1) return wireValue;
  return Number((wireValue / sensor.valueScale).toFixed(1));
}

export interface EvaluatedDisasterStatus {
  status: 'normal' | 'early_warning' | 'danger';
  eventCode: EventCode;
  band: WaterAirBand;
  reason: string;
}

/**
 * Local Disaster Intelligence Engine rules:
 * - Flood (101):
 *   * 10..12 => NORMAL (even when offline, local monitoring continues)
 *   * 13..17 (and >= 13) => DANGER – EXTREME SEVERITY under ANY network condition (code 13, CRITICAL)
 * - Other 9 disasters:
 *   * Crossed dangerThreshold => DANGER (code 13 / 23)
 *   * Crossed earlyWarningThreshold => EARLY WARNING (code 12 / 22)
 *   * Otherwise => NORMAL
 */
export function evaluateDisasterReading(
  sensor: DisasterSensorDefinition,
  displayValue: number,
  networkOnline: boolean
): EvaluatedDisasterStatus {
  const isEnv = sensor.scenario === 1;

  if (sensor.disasterType === 'flood') {
    if (displayValue >= 13) {
      return {
        status: 'danger',
        eventCode: 13,
        band: 2,
        reason: `DANGER DETECTED — EXTREME SEVERITY (Sensor reading ${displayValue} >= 13)${
          networkOnline ? '' : ' during network interruption — CRITICAL packet queued locally'
        }`,
      };
    }
    return {
      status: 'normal',
      eventCode: 11,
      band: 0,
      reason: networkOnline
        ? `Reading ${displayValue}: NORMAL (10–12)`
        : `Reading ${displayValue}: NORMAL (10–12) — network disconnected, local monitoring active`,
    };
  }

  const dangerHit =
    sensor.thresholdMode === 'above'
      ? displayValue >= sensor.dangerThreshold
      : displayValue <= sensor.dangerThreshold;

  const warningHit =
    sensor.thresholdMode === 'above'
      ? displayValue >= sensor.earlyWarningThreshold
      : displayValue <= sensor.earlyWarningThreshold;

  if (dangerHit) {
    return {
      status: 'danger',
      eventCode: isEnv ? 23 : 13,
      band: 2,
      reason: `${sensor.title}: ${displayValue} ${sensor.unit} crossed danger threshold (${sensor.dangerThreshold} ${sensor.unit})`,
    };
  }

  if (warningHit) {
    return {
      status: 'early_warning',
      eventCode: isEnv ? 22 : 12,
      band: 1,
      reason: `${sensor.title}: ${displayValue} ${sensor.unit} triggered early warning (${networkOnline ? 'online' : 'offline local buffer'})`,
    };
  }

  return {
    status: 'normal',
    eventCode: isEnv ? 21 : 11,
    band: 0,
    reason: `${sensor.title}: ${displayValue} ${sensor.unit} normal`,
  };
}
