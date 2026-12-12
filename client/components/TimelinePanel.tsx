import React from 'react';
import type { WindowTimelineRecord } from '../../shared/types.js';

interface TimelinePanelProps {
  timelines: WindowTimelineRecord[];
}

export const TimelinePanel: React.FC<TimelinePanelProps> = ({ timelines }) => {
  const latest = timelines[0] ?? null;

  return (
    <div className="card">
      <div className="card-header">
        <h3 className="card-title">Window Arrival Timeline (Measured Real Times)</h3>
        {latest?.timeToFirstUsableAlertMs !== null && latest?.timeToFirstUsableAlertMs !== undefined ? (
          <span className="pill ok">
            Time to first usable alert: {latest.timeToFirstUsableAlertMs} ms
          </span>
        ) : (
          <span className="pill">No usable layer landed yet</span>
        )}
      </div>

      {!latest ? (
        <p className="muted">
          Open a transmission window on the Sender to record real Layer 1 / 2 / 3 arrival timestamps.
        </p>
      ) : (
        <div>
          <div className="grid-3" style={{ marginBottom: 10 }}>
            <div className="stat-box">
              <div className="stat-label">Window Duration</div>
              <div className="stat-value">
                {latest.durationMs !== null ? `${latest.durationMs} ms` : 'Open...'}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-label">First Usable Alert (L1)</div>
              <div className="stat-value" style={{ color: 'var(--green)' }}>
                {latest.layer1AtMs !== null ? `${latest.layer1AtMs} ms` : '—'}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Layers Landed</div>
              <div className="stat-value">
                {[
                  latest.layer1AtMs !== null ? 'L1' : null,
                  latest.layer2AtMs !== null ? 'L2' : null,
                  latest.layer3AtMs !== null ? 'L3' : null,
                ]
                  .filter(Boolean)
                  .join(' → ') || 'None'}{' '}
                <span className="muted">({latest.bytesReceived} B)</span>
              </div>
            </div>
          </div>

          {/* Visual horizontal ms bar */}
          {(() => {
            const spanMs = Math.max(
              latest.durationMs ?? 1,
              latest.layer3AtMs ?? 0,
              latest.layer2AtMs ?? 0,
              latest.layer1AtMs ?? 0,
              latest.ackSentAtMs ?? 0,
              400
            );
            const pct = (ms: number | null) =>
              ms === null ? null : Math.min(98, Math.max(2, (ms / spanMs) * 100));

            const markers = [
              { label: `L1 ${latest.layer1AtMs}ms`, left: pct(latest.layer1AtMs), color: '#22c55e' },
              { label: `L2 ${latest.layer2AtMs}ms`, left: pct(latest.layer2AtMs), color: '#38bdf8' },
              { label: `L3 ${latest.layer3AtMs}ms`, left: pct(latest.layer3AtMs), color: '#a855f7' },
              {
                label: latest.durationMs !== null ? `Close ${latest.durationMs}ms` : null,
                left: pct(latest.durationMs),
                color: '#f97316',
              },
            ].filter((m) => m.left !== null && m.label !== null);

            return (
              <div className="timeline-track" style={{ paddingBottom: 30 }}>
                <div className="timeline-bar">
                  <div
                    className="timeline-marker"
                    style={{ left: '0%', background: '#94a3b8' }}
                  >
                    <span className="timeline-marker-label" style={{ left: 16 }}>
                      Open 0ms
                    </span>
                  </div>
                  {markers.map((m, idx) => (
                    <div
                      key={idx}
                      className="timeline-marker"
                      style={{ left: `${m.left}%`, background: m.color }}
                    >
                      <span className="timeline-marker-label" style={{ color: m.color }}>
                        {m.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="log-list" style={{ maxHeight: 160, marginTop: 10 }}>
            {latest.events.map((ev, idx) => (
              <div key={idx} className="log-item">
                <span className="mono" style={{ color: 'var(--accent)', marginRight: 8 }}>
                  t = {ev.relativeMs} ms
                </span>
                <span>{ev.note}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {timelines.length > 1 && (
        <details style={{ marginTop: 10 }}>
          <summary className="muted" style={{ cursor: 'pointer' }}>
            Previous windows ({timelines.length - 1})
          </summary>
          <table style={{ marginTop: 6 }}>
            <thead>
              <tr>
                <th>Window</th>
                <th>Duration</th>
                <th>L1</th>
                <th>L2</th>
                <th>L3</th>
                <th>Bytes</th>
              </tr>
            </thead>
            <tbody>
              {timelines.slice(1, 7).map((w) => (
                <tr key={w.windowId}>
                  <td className="mono">{w.windowId.slice(0, 12)}</td>
                  <td>{w.durationMs !== null ? `${w.durationMs} ms` : 'Open'}</td>
                  <td>{w.layer1AtMs !== null ? `${w.layer1AtMs} ms` : '—'}</td>
                  <td>{w.layer2AtMs !== null ? `${w.layer2AtMs} ms` : '—'}</td>
                  <td>{w.layer3AtMs !== null ? `${w.layer3AtMs} ms` : '—'}</td>
                  <td>{w.bytesReceived} B</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
};
