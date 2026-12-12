import { layerSizes } from '../shared/binaryFormat.js';
import type { StrategyTrialMetrics } from '../shared/types.js';

export interface ComparisonConfig {
  windowLengthsSec: number[];
  trialsPerPoint: number; // At least 500 per prompt spec
  linkSpeedBps: number; // Default 40 B/s
  minBacklogMessages: number; // Missed routine readings before critical event
  maxBacklogMessages: number;
  seed: number;
}

export const DEFAULT_COMPARISON_CONFIG: ComparisonConfig = {
  windowLengthsSec: [0.3, 0.4, 0.5, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0],
  trialsPerPoint: 500,
  linkSpeedBps: 40,
  minBacklogMessages: 4,
  maxBacklogMessages: 10,
  seed: 202604,
};

/**
 * Deterministic Mulberry32 PRNG so judges and tests get reproducible trials.
 */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 95% Wilson score confidence interval for delivery rate across N Bernoulli trials.
 */
function wilsonConfidenceInterval(successes: number, total: number): { low: number; high: number } {
  if (total === 0) return { low: 0, high: 0 };
  const z = 1.96;
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total)) / denom;
  return {
    low: Math.max(0, Number((center - margin).toFixed(4))),
    high: Math.min(1, Number((center + margin).toFixed(4))),
  };
}

export interface ComparisonSummary {
  config: ComparisonConfig;
  points: StrategyTrialMetrics[];
}

/**
 * Compares three strategies on IDENTICAL generated trials and IDENTICAL windows:
 * (a) FIFO: sends buffered routine readings oldest first, critical reading last.
 * (b) Priority-only: sends critical reading first, but as a monolithic un-layered 31B/32B message.
 * (c) Our full 3-layer value-first design: sends critical Layer 1 (10B) first, then Layer 2, then Layer 3.
 */
export function runComparisonSweep(
  partialConfig: Partial<ComparisonConfig> = {}
): ComparisonSummary {
  const config: ComparisonConfig = {
    ...DEFAULT_COMPARISON_CONFIG,
    ...partialConfig,
    trialsPerPoint: Math.max(500, partialConfig.trialsPerPoint ?? DEFAULT_COMPARISON_CONFIG.trialsPerPoint),
  };

  const rng = createRng(config.seed);
  const floodSizes = layerSizes(0); // L1=10B, full=31B
  const sosSizes = layerSizes(2); // L1=10B, full=32B
  const points: StrategyTrialMetrics[] = [];

  for (const windowSec of config.windowLengthsSec) {
    const accum = {
      fifo: { delivered: 0, timeSumMs: 0, bytesSum: 0 },
      priority_only: { delivered: 0, timeSumMs: 0, bytesSum: 0 },
      layered_value_first: { delivered: 0, timeSumMs: 0, bytesSum: 0 },
    };

    for (let t = 0; t < config.trialsPerPoint; t++) {
      // Identical scenario parameters per trial
      const isSos = rng() < 0.35;
      const fullCriticalBytes = isSos ? sosSizes.fullMessageTotal : floodSizes.fullMessageTotal; // 32 or 31
      const layer1Bytes = isSos ? sosSizes.layer1 : floodSizes.layer1; // 10

      // Backlog of routine un-layered readings queued during earlier missed windows
      const backlogCount =
        config.minBacklogMessages +
        Math.floor(rng() * (config.maxBacklogMessages - config.minBacklogMessages + 1));
      const routineMessageBytes = floodSizes.fullMessageTotal; // 31B per buffered reading

      // Realistic link jitter / radio wake-up settle delay (0 to 70 ms) + slight rate variance (±10%)
      const syncDelayMs = rng() * 70;
      const effectiveBps = config.linkSpeedBps * (0.9 + rng() * 0.2);
      const usableWindowMs = Math.max(0, windowSec * 1000 - syncDelayMs);
      const windowCapacityBytes = Math.floor((usableWindowMs / 1000) * effectiveBps);

      // (a) FIFO: must transmit all backlog routine readings BEFORE the critical message
      const fifoBytesRequired = backlogCount * routineMessageBytes + fullCriticalBytes;
      if (windowCapacityBytes >= fifoBytesRequired) {
        accum.fifo.delivered++;
        accum.fifo.timeSumMs += syncDelayMs + (fifoBytesRequired / effectiveBps) * 1000;
        accum.fifo.bytesSum += fifoBytesRequired;
      } else {
        accum.fifo.bytesSum += windowCapacityBytes;
      }

      // (b) Priority-only: jumps critical message to front, but sends whole 31-32B atomically
      if (windowCapacityBytes >= fullCriticalBytes) {
        accum.priority_only.delivered++;
        accum.priority_only.timeSumMs += syncDelayMs + (fullCriticalBytes / effectiveBps) * 1000;
        accum.priority_only.bytesSum += fullCriticalBytes;
      } else {
        accum.priority_only.bytesSum += windowCapacityBytes;
      }

      // (c) Full 3-layer value-first design: critical Layer 1 (10B) lands first -> usable alert immediately!
      if (windowCapacityBytes >= layer1Bytes) {
        accum.layered_value_first.delivered++;
        accum.layered_value_first.timeSumMs += syncDelayMs + (layer1Bytes / effectiveBps) * 1000;
        accum.layered_value_first.bytesSum += Math.min(fullCriticalBytes, windowCapacityBytes);
      } else {
        accum.layered_value_first.bytesSum += windowCapacityBytes;
      }
    }

    const strategies: ('fifo' | 'priority_only' | 'layered_value_first')[] = [
      'fifo',
      'priority_only',
      'layered_value_first',
    ];

    for (const strategy of strategies) {
      const s = accum[strategy];
      const ci = wilsonConfidenceInterval(s.delivered, config.trialsPerPoint);
      points.push({
        windowSeconds: windowSec,
        strategy,
        trials: config.trialsPerPoint,
        criticalDeliveryRate: Number((s.delivered / config.trialsPerPoint).toFixed(4)),
        ciLow: ci.low,
        ciHigh: ci.high,
        meanTimeToFirstUsableAlertMs:
          s.delivered > 0 ? Math.round(s.timeSumMs / s.delivered) : null,
        meanBytesSentForCritical: Math.round(s.bytesSum / config.trialsPerPoint),
      });
    }
  }

  return { config, points };
}
