import React, { useMemo, useState } from 'react';
import { runComparisonSweep } from '../../simulator/comparison.js';

export const ComparisonView: React.FC = () => {
  const [trialsPerPoint, setTrialsPerPoint] = useState<number>(500);
  const [linkSpeedBps, setLinkSpeedBps] = useState<number>(40);
  const [minBacklog, setMinBacklog] = useState<number>(4);
  const [maxBacklog, setMaxBacklog] = useState<number>(10);

  const summary = useMemo(
    () =>
      runComparisonSweep({
        trialsPerPoint,
        linkSpeedBps,
        minBacklogMessages: minBacklog,
        maxBacklogMessages: Math.max(minBacklog, maxBacklog),
      }),
    [trialsPerPoint, linkSpeedBps, minBacklog, maxBacklog]
  );

  const windows = summary.config.windowLengthsSec;

  const getSeries = (strategy: 'fifo' | 'priority_only' | 'layered_value_first') =>
    windows.map((w) => summary.points.find((p) => p.windowSeconds === w && p.strategy === strategy)!);

  const fifoSeries = getSeries('fifo');
  const prioSeries = getSeries('priority_only');
  const layeredSeries = getSeries('layered_value_first');

  // SVG chart dimensions
  const width = 760;
  const height = 340;
  const padL = 56;
  const padR = 24;
  const padT = 24;
  const padB = 46;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xFor = (w: number) => {
    const minW = windows[0];
    const maxW = windows[windows.length - 1];
    return padL + ((w - minW) / (maxW - minW)) * plotW;
  };
  const yFor = (rate: number) => padT + (1 - rate) * plotH;

  const linePath = (series: typeof fifoSeries) =>
    series
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${xFor(pt.windowSeconds).toFixed(1)} ${yFor(pt.criticalDeliveryRate).toFixed(1)}`)
      .join(' ');

  const ciPolygonPath = (series: typeof fifoSeries) => {
    const upper = series.map((pt) => `${xFor(pt.windowSeconds).toFixed(1)},${yFor(pt.ciHigh).toFixed(1)}`);
    const lower = [...series]
      .reverse()
      .map((pt) => `${xFor(pt.windowSeconds).toFixed(1)},${yFor(pt.ciLow).toFixed(1)}`);
    return [...upper, ...lower].join(' ');
  };

  const avgFirstAlert = (series: typeof fifoSeries) => {
    const valid = series
      .map((s) => s.meanTimeToFirstUsableAlertMs)
      .filter((v): v is number => v !== null);
    if (valid.length === 0) return 'N/A';
    return `${Math.round(valid.reduce((a, b) => a + b, 0) / valid.length)} ms`;
  };

  return (
    <div>
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              Proof: FIFO vs Priority-Only vs 3-Layer Value-First Design
            </h3>
            <div className="muted">
              Identical random trials ({summary.config.trialsPerPoint} trials per window length) on
              identical windows @ {linkSpeedBps} B/s with {minBacklog}–{Math.max(minBacklog, maxBacklog)} backlogged routine readings
            </div>
          </div>
        </div>

        <div className="grid-3" style={{ marginBottom: 14 }}>
          <div>
            <label className="muted">
              Trials per window length: <strong>{trialsPerPoint}</strong> (min 500)
            </label>
            <input
              type="range"
              min={500}
              max={2000}
              step={250}
              value={trialsPerPoint}
              onChange={(e) => setTrialsPerPoint(Number(e.target.value))}
              style={{ width: '100%' }}
            />
          </div>
          <div>
            <label className="muted">
              Link Speed: <strong>{linkSpeedBps} B/s</strong>
            </label>
            <input
              type="range"
              min={20}
              max={80}
              step={5}
              value={linkSpeedBps}
              onChange={(e) => setLinkSpeedBps(Number(e.target.value))}
              style={{ width: '100%' }}
            />
          </div>
          <div>
            <label className="muted">
              Missed-window routine backlog: <strong>{minBacklog}–{Math.max(minBacklog, maxBacklog)} msgs</strong>
            </label>
            <div className="flex-wrap" style={{ marginTop: 4 }}>
              <input
                type="number"
                className="input-inline mono"
                style={{ width: 60 }}
                min={1}
                max={15}
                value={minBacklog}
                onChange={(e) => setMinBacklog(Number(e.target.value) || 1)}
              />
              <span className="muted">to</span>
              <input
                type="number"
                className="input-inline mono"
                style={{ width: 60 }}
                min={minBacklog}
                max={20}
                value={maxBacklog}
                onChange={(e) => setMaxBacklog(Number(e.target.value) || minBacklog)}
              />
            </div>
          </div>
        </div>

        <div className="grid-3" style={{ marginBottom: 14 }}>
          <div className="stat-box" style={{ borderColor: '#22c55e' }}>
            <div className="stat-label">Our 3-Layer Design</div>
            <div className="stat-value" style={{ color: '#4ade80' }}>
              {(layeredSeries.find((p) => p.windowSeconds === 0.4)?.criticalDeliveryRate ?? 0) * 100}% @ 0.4 s
            </div>
            <div className="muted">
              Mean time to first alert: {avgFirstAlert(layeredSeries)} • 10 B Layer 1
            </div>
          </div>

          <div className="stat-box" style={{ borderColor: '#38bdf8' }}>
            <div className="stat-label">Priority-Only (Unlayered 31B)</div>
            <div className="stat-value" style={{ color: '#7dd3fc' }}>
              {(prioSeries.find((p) => p.windowSeconds === 0.4)?.criticalDeliveryRate ?? 0) * 100}% @ 0.4 s
            </div>
            <div className="muted">
              Mean time to first alert: {avgFirstAlert(prioSeries)} • needs full 31 B
            </div>
          </div>

          <div className="stat-box" style={{ borderColor: '#f97316' }}>
            <div className="stat-label">FIFO (Oldest First)</div>
            <div className="stat-value" style={{ color: '#fdba74' }}>
              {((fifoSeries.find((p) => p.windowSeconds === 5.0)?.criticalDeliveryRate ?? 0) * 100).toFixed(1)}% @ 5.0 s
            </div>
            <div className="muted">
              Mean time to first alert: {avgFirstAlert(fifoSeries)} • stuck behind backlog
            </div>
          </div>
        </div>

        {/* SVG Chart with 95% Wilson Confidence Bands */}
        <div style={{ overflowX: 'auto', background: '#020617', borderRadius: 10, padding: 10, border: '1px solid var(--border)' }}>
          <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', maxWidth: 860, display: 'block', margin: '0 auto' }}>
            {[0, 0.25, 0.5, 0.75, 1.0].map((r) => (
              <g key={r}>
                <line
                  x1={padL}
                  y1={yFor(r)}
                  x2={width - padR}
                  y2={yFor(r)}
                  stroke="#1e293b"
                  strokeDasharray="4 4"
                />
                <text x={padL - 8} y={yFor(r) + 4} fill="#94a3b8" fontSize="11" textAnchor="end">
                  {Math.round(r * 100)}%
                </text>
              </g>
            ))}

            {windows.map((w) => (
              <g key={w}>
                <line
                  x1={xFor(w)}
                  y1={padT}
                  x2={xFor(w)}
                  y2={height - padB}
                  stroke="#0f172a"
                />
                <text x={xFor(w)} y={height - padB + 18} fill="#94a3b8" fontSize="11" textAnchor="middle">
                  {w}s
                </text>
              </g>
            ))}

            <text x={padL + plotW / 2} y={height - 6} fill="#cbd5e1" fontSize="12" textAnchor="middle">
              Window Duration (seconds) — 95% Wilson Confidence Bands Shaded
            </text>

            {/* Confidence bands */}
            <polygon points={ciPolygonPath(fifoSeries)} fill="#f97316" fillOpacity={0.18} />
            <polygon points={ciPolygonPath(prioSeries)} fill="#38bdf8" fillOpacity={0.18} />
            <polygon points={ciPolygonPath(layeredSeries)} fill="#22c55e" fillOpacity={0.22} />

            {/* Lines */}
            <path d={linePath(fifoSeries)} fill="none" stroke="#f97316" strokeWidth={2.5} />
            <path d={linePath(prioSeries)} fill="none" stroke="#38bdf8" strokeWidth={2.5} />
            <path d={linePath(layeredSeries)} fill="none" stroke="#22c55e" strokeWidth={3} />

            {/* Points */}
            {fifoSeries.map((pt) => (
              <circle key={`f-${pt.windowSeconds}`} cx={xFor(pt.windowSeconds)} cy={yFor(pt.criticalDeliveryRate)} r={4} fill="#f97316" />
            ))}
            {prioSeries.map((pt) => (
              <circle key={`p-${pt.windowSeconds}`} cx={xFor(pt.windowSeconds)} cy={yFor(pt.criticalDeliveryRate)} r={4} fill="#38bdf8" />
            ))}
            {layeredSeries.map((pt) => (
              <circle key={`l-${pt.windowSeconds}`} cx={xFor(pt.windowSeconds)} cy={yFor(pt.criticalDeliveryRate)} r={4.5} fill="#22c55e" />
            ))}
          </svg>

          <div className="flex-wrap" style={{ justifyContent: 'center', marginTop: 8 }}>
            <span className="pill ok">Our 3-Layer Value-First Design</span>
            <span className="pill info">Priority-Only (Unlayered 31B)</span>
            <span className="pill warn">FIFO (Oldest Readings First)</span>
          </div>
        </div>

        {/* Full Metrics Table */}
        <div style={{ overflowX: 'auto', marginTop: 14 }}>
          <table>
            <thead>
              <tr>
                <th>Window</th>
                <th>Our 3-Layer Rate (95% CI)</th>
                <th>Our 1st Alert</th>
                <th>Priority-Only Rate</th>
                <th>Prio 1st Alert</th>
                <th>FIFO Rate</th>
                <th>FIFO Bytes Sent</th>
              </tr>
            </thead>
            <tbody>
              {windows.map((w, i) => {
                const l = layeredSeries[i];
                const p = prioSeries[i];
                const f = fifoSeries[i];
                return (
                  <tr key={w}>
                    <td className="mono">{w.toFixed(1)} s</td>
                    <td style={{ color: '#4ade80', fontWeight: 700 }}>
                      {(l.criticalDeliveryRate * 100).toFixed(1)}%{' '}
                      <span className="muted">
                        [{(l.ciLow * 100).toFixed(0)}–{(l.ciHigh * 100).toFixed(0)}%]
                      </span>
                    </td>
                    <td>{l.meanTimeToFirstUsableAlertMs !== null ? `${l.meanTimeToFirstUsableAlertMs} ms` : '—'}</td>
                    <td style={{ color: '#7dd3fc' }}>
                      {(p.criticalDeliveryRate * 100).toFixed(1)}%
                    </td>
                    <td>{p.meanTimeToFirstUsableAlertMs !== null ? `${p.meanTimeToFirstUsableAlertMs} ms` : '—'}</td>
                    <td style={{ color: '#fdba74' }}>
                      {(f.criticalDeliveryRate * 100).toFixed(1)}%
                    </td>
                    <td>{f.meanBytesSentForCritical} B</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
