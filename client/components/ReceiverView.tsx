import React, { useEffect, useRef, useState } from 'react';
import { lookupEvent } from '../../shared/codebook.js';
import type { RoomDashboardState, SeverityLevel } from '../../shared/types.js';
import { TimelinePanel } from './TimelinePanel.js';

interface ReceiverViewProps {
  connected: boolean;
  paired: boolean;
  dashboard: RoomDashboardState | null;
  sendControl: (payload: Record<string, unknown>) => boolean;
}

function severityBadgeClass(level: SeverityLevel): string {
  return `badge badge-${level}`;
}

function playAlertBeep(critical: boolean) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = critical ? 'square' : 'sine';
    osc.frequency.value = critical ? 880 : 620;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (critical ? 0.28 : 0.16));
  } catch {
    // Ignore autoplay restrictions before user gesture
  }
}

export const ReceiverView: React.FC<ReceiverViewProps> = ({
  connected,
  paired,
  dashboard,
  sendControl,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [timeoutSecInput, setTimeoutSecInput] = useState<number>(15);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const lastAlertIdRef = useRef<string | null>(null);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (dashboard?.silentTimeoutMs) {
      setTimeoutSecInput(Math.round(dashboard.silentTimeoutMs / 1000));
    }
  }, [dashboard?.silentTimeoutMs]);

  useEffect(() => {
    const latest = dashboard?.decisions[0];
    if (!latest || latest.id === lastAlertIdRef.current) return;
    lastAlertIdRef.current = latest.id;
    if (
      soundEnabled &&
      (latest.action === 'raise_alarm' ||
        latest.action === 'mark_sensor_fault' ||
        latest.action === 'mark_silent')
    ) {
      playAlertBeep(latest.alertLevel === 'critical');
    }
  }, [dashboard?.decisions, soundEnabled]);

  const devices = dashboard ? Object.values(dashboard.devices) : [];
  const activeAlerts = devices.filter((d) => d.alertLevel !== 'normal');

  const formatAge = (ts: number | null) => {
    if (!ts) return 'never';
    const sec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (sec < 60) return `${sec} s ago`;
    return `${Math.floor(sec / 60)} min ${sec % 60} s ago`;
  };

  return (
    <div>
      {/* Live Emergency Notification Banner */}
      {activeAlerts.length > 0 && (
        <div
          className={`alert-banner ${activeAlerts.some((d) => d.alertLevel === 'critical') ? 'critical' : 'warning'}`}
        >
          <div className="flex-wrap" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <strong style={{ fontSize: '1.05rem' }}>
              LIVE ALERT NOTIFICATION ({activeAlerts.length} active)
            </strong>
            <span className="pill bad">Attention Required</span>
          </div>
          {activeAlerts.map((d) => (
            <div key={d.deviceId} style={{ marginTop: 4, fontSize: '0.95rem' }}>
              <span className={severityBadgeClass(d.alertLevel)} style={{ marginRight: 8 }}>
                {d.alertLevel === 'critical' ? 'DANGER – EXTREME SEVERITY' : d.alertLevel}
              </span>
              <strong>{d.summaryText}</strong>
            </div>
          ))}
        </div>
      )}

      {/* Receiver Header & Controls */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">Receiver Station &amp; Rule-Based Decision Agent</h3>
            <div className="muted">
              {connected
                ? paired
                  ? 'Linked to Sender — receiving encrypted binary layers'
                  : 'Listening on room — waiting for Sender'
                : 'Reconnecting to Node backend...'}
            </div>
          </div>

          <div className="flex-wrap">
            <button
              className={`btn btn-sm ${soundEnabled ? 'btn-primary' : ''}`}
              onClick={() => setSoundEnabled((s) => !s)}
            >
              Alert Chime: {soundEnabled ? 'ON' : 'OFF'}
            </button>
            <label className="muted">Silent timeout (s):</label>
            <input
              type="number"
              className="input-inline mono"
              style={{ width: 64 }}
              min={3}
              max={120}
              value={timeoutSecInput}
              onChange={(e) => {
                const sec = Number(e.target.value) || 15;
                setTimeoutSecInput(sec);
                sendControl({ type: 'set_silent_timeout', timeoutMs: sec * 1000 });
              }}
            />
            <button
              className="btn btn-sm"
              onClick={() => sendControl({ type: 'reset_room' })}
            >
              Reset Receiver State
            </button>
          </div>
        </div>

        <div className="kpi-grid">
          <div className="stat-box">
            <div className="stat-label">Active Devices</div>
            <div className="stat-value">{devices.length}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Layers Processed</div>
            <div className="stat-value">{dashboard?.stats.totalFramesReceived ?? 0}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Readings Received</div>
            <div className="stat-value">{dashboard?.stats.readingsReceivedCount ?? 0}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Delivered Alerts (ACKed)</div>
            <div className="stat-value" style={{ color: '#38bdf8' }}>
              {dashboard?.stats.deliveredAlertsCount ?? 0}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Corrupt / Cut Rejected</div>
            <div className="stat-value" style={{ color: 'var(--orange)' }}>
              {dashboard?.stats.totalFramesRejected ?? 0}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Duplicates / Replays Ignored</div>
            <div className="stat-value" style={{ color: 'var(--accent)' }}>
              {dashboard?.stats.totalDuplicatesIgnored ?? 0}
            </div>
          </div>
        </div>
      </div>

      {/* Live Device Cards */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Active Field Devices &amp; Rescuer View ({devices.length})</h3>
        </div>

        {devices.length === 0 ? (
          <p className="muted">
            No packets decoded yet. Open a window on Laptop A / Sender to see devices appear layer by layer.
          </p>
        ) : (
          <div className="two-col">
            {devices.map((d) => {
              const evDef = d.eventCode !== null ? lookupEvent(d.eventCode) : null;
              return (
                <div
                  key={d.deviceId}
                  className="stat-box"
                  style={{
                    padding: 14,
                    borderColor:
                      d.alertLevel === 'critical'
                        ? '#dc2626'
                        : d.alertLevel === 'warning'
                          ? '#ea580c'
                          : d.alertLevel === 'fault'
                            ? '#9333ea'
                            : 'var(--border)',
                  }}
                >
                  <div className="card-header" style={{ marginBottom: 6 }}>
                    <div>
                      <strong>
                        {d.scenario === 2
                          ? `SOS User ${d.deviceId}`
                          : d.disasterTitle ?? `Gauge ${d.deviceId}`}
                      </strong>{' '}
                      <span className="muted">
                        (#{d.deviceId} • {evDef ? `Code ${evDef.code}` : 'Pending'})
                      </span>
                    </div>
                    <div className="flex-wrap">
                      {d.scenario !== 2 && (
                        <span className="pill" style={{ fontSize: '0.7rem' }}>
                          {d.sourceKind === 'hardware' ? 'REAL HARDWARE' : 'SIMULATED'}
                        </span>
                      )}
                      <span className={severityBadgeClass(d.alertLevel)}>
                        {d.alertLevel === 'critical'
                          ? 'DANGER'
                          : d.alertLevel === 'warning' || d.alertLevel === 'watch'
                            ? 'EARLY WARNING'
                            : d.alertLevel}
                      </span>
                    </div>
                  </div>

                  {/* Plain-English status / rescuer sentence */}
                  <div style={{ fontSize: '0.96rem', fontWeight: 600, marginBottom: 8 }}>
                    {d.summaryText}
                  </div>

                  <div className="muted" style={{ marginBottom: 8 }}>
                    Last heard: <strong>{formatAge(d.lastHeardAt)}</strong> • Packet:{' '}
                    <span className="mono">{d.packetId ?? `#${d.lastCounter ?? '—'}`}</span>
                    {d.locationName && ` • ${d.locationName}`}
                    {d.history && d.history.length > 1 && (
                      <div>
                        Recent readings:{' '}
                        <span className="mono">
                          {d.history
                            .slice(-6)
                            .map((h) => h.value)
                            .join(' → ')}{' '}
                          {d.unit ?? ''}
                        </span>
                      </div>
                    )}
                    {d.scenario === 2 && d.latitude !== null && d.longitude !== null && (
                      <span>
                        {' '}
                        • Coords ({d.hasFineLocation ? '~10 m' : '~1 km'}):{' '}
                        <span className="mono">
                          {d.latitude.toFixed(d.hasFineLocation ? 4 : 2)},{' '}
                          {d.longitude.toFixed(d.hasFineLocation ? 4 : 2)}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Per-layer receipt + ACK status */}
                  <div className="flex-wrap">
                    {([1, 2, 3] as const).map((layerNum) => {
                      const got = d.layersReceived[layerNum];
                      const acked = d.acknowledgedLayers[layerNum];
                      return (
                        <span
                          key={layerNum}
                          className={`pill ${got ? 'ok' : ''}`}
                          style={{ fontSize: '0.74rem' }}
                        >
                          Layer {layerNum}: {got ? (acked ? 'ACKed' : 'Received') : 'Waiting'}
                          {d.layerTimestamps[layerNum]
                            ? ` (${formatAge(d.layerTimestamps[layerNum])})`
                            : ''}
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Measured Real-Time Timeline */}
      <TimelinePanel timelines={dashboard?.timelines ?? []} />

      {/* Decision Agent Log */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">
            Decision Agent Log ({dashboard?.decisions.length ?? 0})
          </h3>
          <span className="muted">Rule-based decisions with plain-English reasons</span>
        </div>

        <div className="log-list">
          {!dashboard || dashboard.decisions.length === 0 ? (
            <p className="muted">No backend decisions logged yet.</p>
          ) : (
            dashboard.decisions.map((entry) => (
              <div key={entry.id} className={`log-item ${entry.alertLevel}`}>
                <div className="flex-wrap" style={{ justifyContent: 'space-between' }}>
                  <span>
                    <span className="mono muted" style={{ marginRight: 8 }}>
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                    <strong>{entry.action.toUpperCase()}</strong>
                    {entry.deviceId > 0 && ` • Dev ${entry.deviceId}`}
                    {entry.layerNumber && ` • L${entry.layerNumber}`}
                    {entry.counter !== null && ` #${entry.counter}`}
                  </span>
                  <span className={severityBadgeClass(entry.alertLevel)}>
                    {entry.alertLevel}
                  </span>
                </div>
                <div style={{ marginTop: 3 }}>{entry.reason}</div>
              </div>
            ))
          )}
        </div>

        <p className="muted" style={{ marginTop: 10, marginBottom: 0, fontSize: '0.78rem' }}>
          Honesty note: Delivery over unpredictable short windows is never guaranteed. Loss,
          mid-layer cuts, and tampering are detected via 4-byte GCM tags + per-layer counters and
          recovered in the next window.
        </p>
      </div>
    </div>
  );
};
