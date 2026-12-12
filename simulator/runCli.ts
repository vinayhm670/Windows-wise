import { runComparisonSweep } from './comparison.js';

const summary = runComparisonSweep({ trialsPerPoint: 500 });
console.log(
  `Short-Window Strategy Comparison (${summary.config.trialsPerPoint} random trials per point @ ${summary.config.linkSpeedBps} B/s)`
);
console.table(
  summary.points.map((p) => ({
    windowSec: p.windowSeconds,
    strategy: p.strategy,
    deliveryPct: `${(p.criticalDeliveryRate * 100).toFixed(1)}%`,
    ci95: `[${(p.ciLow * 100).toFixed(1)}%, ${(p.ciHigh * 100).toFixed(1)}%]`,
    firstAlertMs: p.meanTimeToFirstUsableAlertMs ?? 'N/A',
    avgBytes: p.meanBytesSentForCritical,
  }))
);
