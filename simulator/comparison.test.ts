import { describe, expect, it } from 'vitest';
import { runComparisonSweep } from './comparison.js';

describe('comparison simulator', () => {
  it('runs >= 500 trials per window length and proves 3-layer design beats FIFO & priority-only in short windows', () => {
    const summary = runComparisonSweep({ trialsPerPoint: 500 });
    expect(summary.config.trialsPerPoint).toBeGreaterThanOrEqual(500);

    // At 0.4 s window (16 B budget at 40 B/s):
    // Layer 1 (10 B) succeeds overwhelmingly, whereas monolithic 31B priority-only and FIFO cannot complete!
    const at04 = summary.points.filter((p) => p.windowSeconds === 0.4);
    const layered04 = at04.find((p) => p.strategy === 'layered_value_first')!;
    const prio04 = at04.find((p) => p.strategy === 'priority_only')!;
    const fifo04 = at04.find((p) => p.strategy === 'fifo')!;

    expect(layered04.criticalDeliveryRate).toBeGreaterThan(0.95);
    expect(prio04.criticalDeliveryRate).toBe(0);
    expect(fifo04.criticalDeliveryRate).toBe(0);
    expect(layered04.ciLow).toBeLessThanOrEqual(layered04.criticalDeliveryRate);
    expect(layered04.ciHigh).toBeGreaterThanOrEqual(layered04.criticalDeliveryRate);

    // At 2.0 s window: our design delivers faster time-to-first-usable-alert than priority-only and beats FIFO delivery rate
    const at20 = summary.points.filter((p) => p.windowSeconds === 2.0);
    const layered20 = at20.find((p) => p.strategy === 'layered_value_first')!;
    const prio20 = at20.find((p) => p.strategy === 'priority_only')!;
    const fifo20 = at20.find((p) => p.strategy === 'fifo')!;

    expect(layered20.meanTimeToFirstUsableAlertMs!).toBeLessThan(prio20.meanTimeToFirstUsableAlertMs!);
    expect(layered20.criticalDeliveryRate).toBeGreaterThan(fifo20.criticalDeliveryRate);
  });
});
