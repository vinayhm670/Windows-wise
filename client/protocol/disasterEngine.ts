import {
  DISASTER_SENSORS,
  evaluateDisasterReading,
  packSensorWireValue,
} from '../../shared/disasters.js';
import type {
  DisasterSensorDefinition,
  HistoricalReadingPoint,
  SensorSourceKind,
  TelemetryMessageInput,
} from '../../shared/types.js';

export interface LocalSensorState {
  definition: DisasterSensorDefinition;
  currentValue: number;
  status: 'normal' | 'early_warning' | 'danger';
  sourceKind: SensorSourceKind;
  connectedToNetwork: boolean;
  lastUpdatedAt: number;
  lastReason: string;
  history: HistoricalReadingPoint[];
}

export function createInitialDisasterStates(): Record<number, LocalSensorState> {
  const now = Date.now();
  const map: Record<number, LocalSensorState> = {};
  for (const def of DISASTER_SENSORS) {
    map[def.deviceId] = {
      definition: def,
      currentValue: def.baselineValue,
      status: 'normal',
      sourceKind: def.defaultSourceKind,
      connectedToNetwork: true,
      lastUpdatedAt: now,
      lastReason: `${def.title} initialized at baseline (${def.baselineValue} ${def.unit})`,
      history: [{ value: def.baselineValue, timestamp: now, status: 'normal' }],
    };
  }
  return map;
}

/**
 * Evaluates a new reading on ANY of the 10 disaster sensors independently of network
 * availability, updates its local history, and builds the SWBP TelemetryMessageInput
 * ready for binary encoding and priority queueing.
 */
export function applyLocalDisasterReading(
  prevState: LocalSensorState,
  nextValue: number,
  options: {
    networkOnline: boolean;
    counter: number;
    minutesSinceStart: number;
    batteryPercent?: number;
    now?: number;
  }
): {
  nextState: LocalSensorState;
  telemetry: TelemetryMessageInput;
  alertTriggered: boolean;
} {
  const now = options.now ?? Date.now();
  const def = prevState.definition;
  const roundedVal =
    def.valueScale === 1 ? Math.round(nextValue) : Number(nextValue.toFixed(1));

  const evaluation = evaluateDisasterReading(def, roundedVal, options.networkOnline);

  const delta = roundedVal - prevState.currentValue;
  const scaledDelta = Math.round(delta * def.valueScale * 4);
  const ratePer10Min = Math.max(-128, Math.min(127, scaledDelta));
  const confirmed = prevState.status === evaluation.status && evaluation.status !== 'normal';

  const nextHistory: HistoricalReadingPoint[] = [
    ...prevState.history,
    { value: roundedVal, timestamp: now, status: evaluation.status },
  ].slice(-24);

  const nextState: LocalSensorState = {
    ...prevState,
    currentValue: roundedVal,
    status: evaluation.status,
    connectedToNetwork: options.networkOnline,
    lastUpdatedAt: now,
    lastReason: evaluation.reason,
    history: nextHistory,
  };

  const telemetry: TelemetryMessageInput = {
    deviceId: def.deviceId,
    scenario: def.scenario,
    counter: options.counter,
    replacesEarlier: evaluation.status !== 'normal',
    eventCode: evaluation.eventCode,
    band: evaluation.band,
    value: packSensorWireValue(def, roundedVal),
    ratePer10Min,
    batteryPercent: options.batteryPercent ?? 88,
    confirmed,
    minutesSinceStart: options.minutesSinceStart,
  };

  return {
    nextState,
    telemetry,
    alertTriggered: evaluation.status !== 'normal',
  };
}
