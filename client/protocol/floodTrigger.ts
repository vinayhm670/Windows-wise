import type { EventCode, WaterAirBand } from '../../shared/types.js';

export interface FloodTriggerConfig {
  hardDangerCm: number; // Forces code 13 regardless of learned baseline
  hysteresisReadings: number; // Consecutive lower readings required before stepping down
  spikeJumpThresholdCm: number; // Single-step jump flagged as sensor fault (code 90)
  baselineWindowSize: number; // Number of normal readings used to learn site baseline
}

export const DEFAULT_FLOOD_CONFIG: FloodTriggerConfig = {
  hardDangerCm: 200,
  hysteresisReadings: 3,
  spikeJumpThresholdCm: 60,
  baselineWindowSize: 12,
};

export interface FloodReadingDecision {
  eventCode: EventCode;
  band: WaterAirBand;
  waterLevelCm: number;
  ratePer10Min: number;
  confirmed: boolean;
  sensorFault: boolean;
  reason: string;
  learnedBaselineCm: number;
  watchThresholdCm: number;
  warningThresholdCm: number;
  criticalThresholdCm: number;
  consecutiveLowerCount: number;
}

export interface FloodMonitorState {
  baselineSamples: number[];
  recentReadings: { cm: number; minute: number }[];
  currentCode: 10 | 11 | 12 | 13;
  consecutiveSameOrHigher: number;
  consecutiveLowerCount: number;
  lastValidCm: number;
  faultActive: boolean;
}

export function createFloodMonitorState(initialBaselineCm = 42): FloodMonitorState {
  // Seed with 4 calm initial site readings so the gauge has a sensible starting baseline
  // and continues adapting to the site's actual calm water level over time.
  const seeded = [
    initialBaselineCm - 1,
    initialBaselineCm,
    initialBaselineCm + 1,
    initialBaselineCm,
  ];
  return {
    baselineSamples: seeded,
    recentReadings: [{ cm: initialBaselineCm, minute: 0 }],
    currentCode: 10,
    consecutiveSameOrHigher: 0,
    consecutiveLowerCount: 0,
    lastValidCm: initialBaselineCm,
    faultActive: false,
  };
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function stdDev(values: number[], avg: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((acc, v) => acc + (v - avg) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Computes site-specific thresholds from the learned normal baseline,
 * clamped below the fixed hard danger level.
 */
export function computeThresholds(
  baselineSamples: number[],
  config: FloodTriggerConfig = DEFAULT_FLOOD_CONFIG
) {
  const learnedBaselineCm = Math.round(mean(baselineSamples));
  const noise = stdDev(baselineSamples, learnedBaselineCm);

  // Offsets adapt slightly to site noise (e.g. tidal or choppy river vs calm canal)
  const watchThresholdCm = Math.min(
    config.hardDangerCm - 30,
    Math.round(learnedBaselineCm + Math.max(22, noise * 2 + 18))
  );
  const warningThresholdCm = Math.min(
    config.hardDangerCm - 15,
    Math.round(learnedBaselineCm + Math.max(50, noise * 3 + 45))
  );
  const criticalThresholdCm = Math.min(
    config.hardDangerCm,
    Math.round(learnedBaselineCm + Math.max(85, noise * 4 + 80))
  );

  return {
    learnedBaselineCm,
    watchThresholdCm,
    warningThresholdCm,
    criticalThresholdCm,
  };
}

/**
 * Evaluates one new water gauge reading using:
 * 1) Sensor fault detection (unphysical spike -> code 90, NOT an alarm)
 * 2) Learned site baseline + rate-of-rise scoring
 * 3) Fixed hard danger ceiling forcing code 13
 * 4) Immediate escalation UP, hysteresis-guarded step DOWN
 * 5) Second-reading confirmation flag for Layer 3
 */
export function evaluateFloodReading(
  state: FloodMonitorState,
  rawWaterLevelCm: number,
  minuteSinceStart: number,
  config: FloodTriggerConfig = DEFAULT_FLOOD_CONFIG
): { nextState: FloodMonitorState; decision: FloodReadingDecision } {
  const clampedCm = Math.max(0, Math.round(rawWaterLevelCm));
  const thresholds = computeThresholds(state.baselineSamples, config);

  // 1. Sensor fault check: an impossible instantaneous jump or out-of-range value
  const jumpCm = Math.abs(clampedCm - state.lastValidCm);
  const isOutOfRange = rawWaterLevelCm < 0 || rawWaterLevelCm > 950;
  const isSpike = jumpCm >= config.spikeJumpThresholdCm;

  if (isOutOfRange || isSpike) {
    // Flag sensor fault (code 90), do NOT poison baseline, do NOT raise flood alarm
    const nextState: FloodMonitorState = {
      ...state,
      faultActive: true,
    };
    return {
      nextState,
      decision: {
        eventCode: 90,
        band: state.currentCode >= 13 ? 2 : state.currentCode >= 11 ? 1 : 0,
        waterLevelCm: clampedCm,
        ratePer10Min: 0,
        confirmed: false,
        sensorFault: true,
        reason: isOutOfRange
          ? `Out-of-range reading (${rawWaterLevelCm} cm) flagged as sensor fault (90)`
          : `Sudden ${jumpCm} cm single-step spike (${state.lastValidCm} -> ${clampedCm} cm) flagged as sensor fault (90), not flood alarm`,
        ...thresholds,
        consecutiveLowerCount: state.consecutiveLowerCount,
      },
    };
  }

  // 2. Estimate rate of change per 10 simulated minutes from recent valid readings
  const prev = state.recentReadings[state.recentReadings.length - 1] ?? {
    cm: clampedCm,
    minute: minuteSinceStart,
  };
  const dtMin = Math.max(1, minuteSinceStart - prev.minute);
  const rawRatePer10Min = Math.round(((clampedCm - prev.cm) / dtMin) * 10);
  const ratePer10Min = Math.max(-128, Math.min(127, rawRatePer10Min));

  // Combine actual level with a bounded forward-looking rise term so fast surges trigger Watch/Warning sooner
  // without jumping straight past Watch on a moderate reading.
  const riseBonusCm = ratePer10Min > 0 ? Math.min(24, Math.round(ratePer10Min * 0.25)) : 0;
  const effectiveCm = clampedCm + riseBonusCm;

  // 3. Classify raw level against learned thresholds + fixed hard danger ceiling
  let targetCode: 10 | 11 | 12 | 13 = 10;
  if (clampedCm >= config.hardDangerCm || effectiveCm >= thresholds.criticalThresholdCm) {
    targetCode = 13;
  } else if (effectiveCm >= thresholds.warningThresholdCm) {
    targetCode = 12;
  } else if (effectiveCm >= thresholds.watchThresholdCm) {
    targetCode = 11;
  }

  // 4. Escalate UP immediately; step DOWN only after N consecutive lower readings (hysteresis)
  let nextCode: 10 | 11 | 12 | 13 = state.currentCode;
  let consecutiveLowerCount = 0;
  let consecutiveSameOrHigher = state.consecutiveSameOrHigher;
  let reason = '';

  if (clampedCm >= config.hardDangerCm) {
    nextCode = 13;
    consecutiveSameOrHigher = state.currentCode === 13 ? state.consecutiveSameOrHigher + 1 : 1;
    reason = `Hard danger level reached (${clampedCm} cm >= ${config.hardDangerCm} cm), forcing Critical (13)`;
  } else if (targetCode > state.currentCode) {
    nextCode = targetCode;
    consecutiveSameOrHigher = 1;
    reason = `Level ${clampedCm} cm (+${ratePer10Min} cm/10m) crossed threshold -> escalated to ${nextCode}`;
  } else if (targetCode === state.currentCode) {
    nextCode = state.currentCode;
    consecutiveSameOrHigher = targetCode > 10 ? state.consecutiveSameOrHigher + 1 : 0;
    reason =
      targetCode === 10
        ? `Normal heartbeat (${clampedCm} cm near baseline ${thresholds.learnedBaselineCm} cm)`
        : `Sustained at level ${nextCode} (${clampedCm} cm, confirmed=${consecutiveSameOrHigher >= 2})`;
  } else {
    // targetCode < state.currentCode -> apply hysteresis before stepping down
    consecutiveLowerCount = state.consecutiveLowerCount + 1;
    if (consecutiveLowerCount >= config.hysteresisReadings) {
      nextCode = (state.currentCode - 1) as 10 | 11 | 12 | 13;
      consecutiveLowerCount = 0;
      consecutiveSameOrHigher = nextCode > 10 ? 1 : 0;
      reason = `Water stayed lower for ${config.hysteresisReadings} consecutive readings -> stepped down to ${nextCode}`;
    } else {
      nextCode = state.currentCode;
      consecutiveSameOrHigher = state.currentCode > 10 ? state.consecutiveSameOrHigher + 1 : 0;
      reason = `Holding ${state.currentCode} (hysteresis ${consecutiveLowerCount}/${config.hysteresisReadings} lower readings before step-down)`;
    }
  }

  // 5. Update learned baseline ONLY when water is calm (targetCode === 10 and steady)
  const nextBaselineSamples = [...state.baselineSamples];
  if (targetCode === 10 && Math.abs(ratePer10Min) <= 6) {
    nextBaselineSamples.push(clampedCm);
    if (nextBaselineSamples.length > config.baselineWindowSize) {
      nextBaselineSamples.shift();
    }
  }

  const nextRecent = [...state.recentReadings, { cm: clampedCm, minute: minuteSinceStart }].slice(-6);
  const band: WaterAirBand = nextCode >= 13 ? 2 : nextCode >= 11 ? 1 : 0;
  const confirmed = nextCode === 10 ? true : consecutiveSameOrHigher >= 2;

  const updatedThresholds = computeThresholds(nextBaselineSamples, config);

  return {
    nextState: {
      baselineSamples: nextBaselineSamples,
      recentReadings: nextRecent,
      currentCode: nextCode,
      consecutiveSameOrHigher,
      consecutiveLowerCount,
      lastValidCm: clampedCm,
      faultActive: false,
    },
    decision: {
      eventCode: nextCode,
      band,
      waterLevelCm: clampedCm,
      ratePer10Min,
      confirmed,
      sensorFault: false,
      reason,
      ...updatedThresholds,
      consecutiveLowerCount,
    },
  };
}

/**
 * Simulates physical river/drain level change for one reading tick from rain intensity (0-100).
 */
export function stepWaterLevel(currentCm: number, rainIntensity: number, baselineCm = 42): number {
  const rain = Math.max(0, Math.min(100, rainIntensity));
  // Natural drainage pulls slowly toward baseline when rain is low
  const drainagePull = currentCm > baselineCm ? Math.min(6, (currentCm - baselineCm) * 0.08) : 0;
  // Heavy rain adds water non-linearly
  const inflow = rain <= 15 ? 0 : ((rain - 15) / 85) * 24;
  const next = currentCm + inflow - drainagePull;
  return Math.max(15, Math.min(350, Math.round(next)));
}
