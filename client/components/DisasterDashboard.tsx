import React, { useState } from 'react';
import { DISASTER_SENSORS } from '../../shared/disasters.js';
import type {
  DeviceStatusSnapshot,
  DisasterSensorDefinition,
  HistoricalReadingPoint,
  RoomDashboardState,
  SensorSourceKind,
} from '../../shared/types.js';
import type { LocalSensorState } from '../protocol/disasterEngine.js';

interface DisasterDashboardProps {
  role: 'sender' | 'receiver' | 'solo';
  networkOnline: boolean;
  localSensors?: Record<number, LocalSensorState>;
  dashboard: RoomDashboardState | null;
  pendingEmergencyPackets: number;
  deliveredBySenderCount: number;
  onToggleSourceKind?: (deviceId: number) => void;
  onInjectDisasterTest?: (deviceId: number, value: number) => void;
}

type UnifiedStatus = 'normal' | 'early_warning' | 'danger' | 'disconnected';

interface UnifiedSensorCardData {
  def: DisasterSensorDefinition;
  currentValue: number;
  status: UnifiedStatus;
  sourceKind: SensorSourceKind;
  connectivityLabel: string;
  lastUpdatedAt: number | null;
  history: HistoricalReadingPoint[];
  acked: boolean;
  packetId?: string;
}

function statusColor(status: UnifiedStatus): string {
  if (status === 'danger') return '#ef4444';
  if (status === 'early_warning') return '#eab308';
  if (status === 'disconnected') return '#64748b';
  return '#22c55e';
}

function statusLabel(status: UnifiedStatus): string {
  if (status === 'danger') return 'DANGER';
  if (status === 'early_warning') return 'EARLY WARNING';
  if (status === 'disconnected') return 'DISCONNECTED';
  return 'NORMAL';
}

function MiniSparkline({ points, color }: { points: HistoricalReadingPoint[]; color: string }) {
  if (points.length < 2) {
    return <span className="muted" style={{ fontSize: '0.75rem' }}>Collecting history...</span>;
  }
  const w = 180;
  const h = 38;
  const vals = points.map((p) => p.value);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);
  const pts = points
    .map((p, idx) => {
      const x = (idx / (points.length - 1)) * (w - 8) + 4;
      const y = h - 4 - ((p.value - minV) / span) * (h - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 38, background: '#020617', borderRadius: 6 }}>
      <polyline fill="none" stroke={color} strokeWidth={2} points={pts} />
    </svg>
  );
}

export const DisasterDashboard: React.FC<DisasterDashboardProps> = ({
  role,
  networkOnline,
  localSensors,
  dashboard,
  pendingEmergencyPackets,
  deliveredBySenderCount,
  onToggleSourceKind,
  onInjectDisasterTest,
}) => {
  const [selectedDeviceId, setSelectedDeviceId] = useState<number>(101);

  const cards: UnifiedSensorCardData[] = DISASTER_SENSORS.map((def) => {
    const remote: DeviceStatusSnapshot | undefined = dashboard?.devices[def.deviceId];
    const local: LocalSensorState | undefined = localSensors?.[def.deviceId];

    // Prefer remote receiver snapshot on Receiver view; on Sender/Solo, merge remote ACK status with live local reading
    if (role === 'receiver') {
      if (!remote) {
        return {
          def,
          currentValue: def.baselineValue,
          status: 'disconnected',
          sourceKind: def.defaultSourceKind,
          connectivityLabel: 'Awaiting packet from field',
          lastUpdatedAt: null,
          history: [],
          acked: false,
        };
      }
      const st: UnifiedStatus = remote.silent
        ? 'disconnected'
        : remote.alertLevel === 'critical'
          ? 'danger'
          : remote.alertLevel === 'warning' || remote.alertLevel === 'watch'
            ? 'early_warning'
            : 'normal';

      return {
        def,
        currentValue: remote.displayValue ?? remote.value ?? def.baselineValue,
        status: st,
        sourceKind: remote.sourceKind ?? def.defaultSourceKind,
        connectivityLabel: remote.silent ? 'Silent / Disconnected' : 'Connected (ACKed)',
        lastUpdatedAt: remote.lastHeardAt,
        history: remote.history ?? [],
        acked: remote.acknowledgedLayers[2] || remote.acknowledgedLayers[1],
        packetId: remote.packetId,
      };
    }

    // Sender or Solo view: live local sensor state + network connectivity status
    const st: UnifiedStatus = local
      ? local.status === 'danger'
        ? 'danger'
        : local.status === 'early_warning'
          ? 'early_warning'
          : 'normal'
      : 'normal';

    return {
      def,
      currentValue: local?.currentValue ?? def.baselineValue,
      status: st,
      sourceKind: local?.sourceKind ?? def.defaultSourceKind,
      connectivityLabel: networkOnline ? 'Network Online' : 'Offline — Local Monitoring Active',
      lastUpdatedAt: local?.lastUpdatedAt ?? null,
      history: local?.history ?? [],
      acked: Boolean(remote && remote.lastCounter !== null && (remote.acknowledgedLayers[2] || remote.acknowledgedLayers[1])),
      packetId: remote?.packetId,
    };
  });

  const sosDevice = dashboard?.devices[2041];
  const sosActive = Boolean(sosDevice && !sosDevice.sosCancelled && sosDevice.alertLevel === 'critical');

  const normalCount = cards.filter((c) => c.status === 'normal').length;
  const warningCount = cards.filter((c) => c.status === 'early_warning').length;
  const dangerCount = cards.filter((c) => c.status === 'danger').length;
  const disconnectedCount = cards.filter((c) => c.status === 'disconnected').length;
  const activeAlertsCount = warningCount + dangerCount + (sosActive ? 1 : 0);

  const deliveredAlerts =
    dashboard?.stats.deliveredAlertsCount ?? deliveredBySenderCount;
  const readingsReceived =
    dashboard?.stats.readingsReceivedCount ?? dashboard?.stats.totalFramesReceived ?? 0;

  const selectedCard = cards.find((c) => c.def.deviceId === selectedDeviceId) ?? cards[0];

  return (
    <div>
      {/* Executive KPI Strip */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              Natural Disaster Intelligence &amp; Command Dashboard
            </h3>
            <div className="muted">
              Real-time monitoring across 10 natural disaster categories — local detection continues even when network drops
            </div>
          </div>
          <span className={`pill ${networkOnline ? 'ok' : 'warn'}`}>
            Network: {networkOnline ? 'AVAILABLE' : 'INTERRUPTED (LOCAL MODE)'}
          </span>
        </div>

        <div className="kpi-grid">
          <div className="stat-box">
            <div className="stat-label">Total Sensors</div>
            <div className="stat-value">{cards.length}</div>
          </div>
          <div className="stat-box" style={{ borderColor: '#166534' }}>
            <div className="stat-label">Normal (Green)</div>
            <div className="stat-value" style={{ color: '#4ade80' }}>{normalCount}</div>
          </div>
          <div className="stat-box" style={{ borderColor: '#854d0e' }}>
            <div className="stat-label">Early Warning (Yellow)</div>
            <div className="stat-value" style={{ color: '#fde047' }}>{warningCount}</div>
          </div>
          <div className="stat-box" style={{ borderColor: '#991b1b' }}>
            <div className="stat-label">Danger (Red)</div>
            <div className="stat-value" style={{ color: '#f87171' }}>{dangerCount}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Disconnected (Grey)</div>
            <div className="stat-value" style={{ color: '#94a3b8' }}>{disconnectedCount}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Active Alerts</div>
            <div className="stat-value" style={{ color: activeAlertsCount > 0 ? '#f87171' : '#4ade80' }}>
              {activeAlertsCount}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Pending Emergency Pkts</div>
            <div className="stat-value" style={{ color: pendingEmergencyPackets > 0 ? '#fde047' : '#cbd5e1' }}>
              {pendingEmergencyPackets}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Delivered Alerts (ACKed)</div>
            <div className="stat-value" style={{ color: '#38bdf8' }}>{deliveredAlerts}</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Readings Received</div>
            <div className="stat-value">{readingsReceived}</div>
          </div>
        </div>
      </div>

      {/* Live Disaster Monitoring Map */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Live Disaster Monitoring Map (Sensor Locations &amp; Alert Markers)</h3>
          <div className="flex-wrap" style={{ fontSize: '0.78rem' }}>
            <span className="pill ok">Green: Normal</span>
            <span className="pill warn">Yellow: Early Warning</span>
            <span className="pill bad">Red: Danger</span>
            <span className="pill">Grey: Disconnected</span>
          </div>
        </div>

        <div className="two-col" style={{ alignItems: 'start' }}>
          <div style={{ background: '#020617', borderRadius: 10, padding: 10, border: '1px solid var(--border)' }}>
            <svg viewBox="0 0 600 320" style={{ width: '100%', display: 'block' }}>
              {/* Terrain & Grid Backdrop */}
              <rect x="0" y="0" width="600" height="320" fill="#061224" rx="8" />
              {[100, 200, 300, 400, 500].map((x) => (
                <line key={x} x1={x} y1={0} x2={x} y2={320} stroke="#0f2544" strokeDasharray="4 4" />
              ))}
              {[80, 160, 240].map((y) => (
                <line key={y} x1={0} y1={y} x2={600} y2={y} stroke="#0f2544" strokeDasharray="4 4" />
              ))}
              {/* Stylized river & coastline */}
              <path
                d="M 20 90 Q 150 130, 260 150 T 520 210"
                fill="none"
                stroke="#0369a1"
                strokeWidth={10}
                strokeOpacity={0.35}
              />
              <path
                d="M 480 0 Q 520 140, 560 320"
                fill="none"
                stroke="#1e3a8a"
                strokeWidth={18}
                strokeOpacity={0.3}
              />

              {/* Sensor Markers */}
              {cards.map((c) => {
                const cx = (c.def.mapX / 100) * 560 + 20;
                const cy = (c.def.mapY / 100) * 280 + 20;
                const color = statusColor(c.status);
                const isSelected = c.def.deviceId === selectedDeviceId;
                return (
                  <g
                    key={c.def.deviceId}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setSelectedDeviceId(c.def.deviceId)}
                  >
                    {c.status === 'danger' && (
                      <circle cx={cx} cy={cy} r={18} fill={color} fillOpacity={0.25} />
                    )}
                    <circle
                      cx={cx}
                      cy={cy}
                      r={isSelected ? 10 : 8}
                      fill={color}
                      stroke={isSelected ? '#ffffff' : '#0f172a'}
                      strokeWidth={isSelected ? 2.5 : 1.5}
                    />
                    <text
                      x={cx}
                      y={cy - 12}
                      textAnchor="middle"
                      fill="#e2e8f0"
                      fontSize="10"
                      fontWeight="600"
                    >
                      #{c.def.deviceId} {c.def.disasterType.replace('_', ' ')}
                    </text>
                    <text
                      x={cx}
                      y={cy + 20}
                      textAnchor="middle"
                      fill={color}
                      fontSize="10"
                      fontWeight="700"
                    >
                      {c.currentValue} {c.def.unit}
                    </text>
                  </g>
                );
              })}

              {/* SOS Beacon Marker if active */}
              {sosDevice && (
                <g>
                  <circle
                    cx={320}
                    cy={185}
                    r={sosActive ? 16 : 9}
                    fill={sosActive ? '#ef4444' : '#22c55e'}
                    fillOpacity={sosActive ? 0.35 : 0.2}
                  />
                  <circle
                    cx={320}
                    cy={185}
                    r={7}
                    fill={sosActive ? '#ef4444' : '#22c55e'}
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                  <text x={320} y={205} textAnchor="middle" fill="#fca5a5" fontSize="10" fontWeight="700">
                    SOS #{sosDevice.deviceId}
                  </text>
                </g>
              )}
            </svg>
          </div>

          {/* Selected Map Pin Inspector */}
          <div className="stat-box" style={{ padding: 14 }}>
            <div className="card-header" style={{ marginBottom: 6 }}>
              <strong>
                Selected: {selectedCard.def.title} (#{selectedCard.def.deviceId})
              </strong>
              <span
                className="badge"
                style={{
                  background: '#0f172a',
                  color: statusColor(selectedCard.status),
                  border: `1px solid ${statusColor(selectedCard.status)}`,
                }}
              >
                {statusLabel(selectedCard.status)}
              </span>
            </div>
            <div className="muted" style={{ marginBottom: 8 }}>
              {selectedCard.def.locationName} ({selectedCard.def.latitude.toFixed(4)},{' '}
              {selectedCard.def.longitude.toFixed(4)})
            </div>
            <div style={{ fontSize: '1.6rem', fontWeight: 800, color: statusColor(selectedCard.status) }}>
              {selectedCard.currentValue} {selectedCard.def.unit}
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              Thresholds: {selectedCard.def.normalRangeText}
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              Source: <strong>{selectedCard.sourceKind === 'hardware' ? 'REAL HARDWARE' : 'SIMULATED SENSOR'}</strong> •{' '}
              Connectivity: <strong>{selectedCard.connectivityLabel}</strong>
            </div>
            <div style={{ marginTop: 8 }}>
              {selectedCard.def.deviceId === 101 ? (
                <div className="intensity-scale" style={{ margin: 0 }}>
                  {[10, 11, 12, 13, 14, 15, 16, 17].map((val) => {
                    const isDanger = val >= 13;
                    const isActive =
                      selectedCard.currentValue === val ||
                      (val === 17 && selectedCard.currentValue > 17);
                    return (
                      <div
                        key={val}
                        className={`scale-cell ${isDanger ? 'danger' : 'normal'} ${
                          isActive ? 'active' : ''
                        }`}
                        style={{ padding: '6px 2px', fontSize: '0.82rem' }}
                      >
                        {val}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <MiniSparkline points={selectedCard.history} color={statusColor(selectedCard.status)} />
              )}
            </div>
            {onInjectDisasterTest && (
              <div className="flex-wrap" style={{ marginTop: 10 }}>
                <button
                  className="btn btn-sm btn-warning"
                  onClick={() =>
                    onInjectDisasterTest(
                      selectedCard.def.deviceId,
                      selectedCard.def.earlyWarningThreshold
                    )
                  }
                >
                  Test Warning ({selectedCard.def.earlyWarningThreshold} {selectedCard.def.unit})
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() =>
                    onInjectDisasterTest(
                      selectedCard.def.deviceId,
                      selectedCard.def.dangerThreshold
                    )
                  }
                >
                  Test Danger ({selectedCard.def.dangerThreshold} {selectedCard.def.unit})
                </button>
                <button
                  className="btn btn-sm btn-success"
                  onClick={() =>
                    onInjectDisasterTest(
                      selectedCard.def.deviceId,
                      selectedCard.def.baselineValue
                    )
                  }
                >
                  Reset Normal ({selectedCard.def.baselineValue} {selectedCard.def.unit})
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* All 10 Individual Disaster Monitoring Sections */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">All 10 Natural Disaster Sensor Sections</h3>
          <span className="muted">Simulated vs Hardware clearly labelled per sensor</span>
        </div>

        <div className="disaster-grid">
          {cards.map((c) => {
            const color = statusColor(c.status);
            return (
              <div
                key={c.def.deviceId}
                className="stat-box"
                style={{
                  padding: 12,
                  borderColor: c.status === 'normal' ? 'var(--border)' : color,
                }}
              >
                <div className="card-header" style={{ marginBottom: 6 }}>
                  <div>
                    <strong style={{ fontSize: '0.94rem' }}>{c.def.title}</strong>
                    <div className="muted" style={{ fontSize: '0.76rem' }}>
                      ID #{c.def.deviceId} • {c.def.locationName}
                    </div>
                  </div>
                  <span
                    className="badge"
                    style={{
                      background: '#020617',
                      color,
                      border: `1px solid ${color}`,
                    }}
                  >
                    {statusLabel(c.status)}
                  </span>
                </div>

                <div className="flex-wrap" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontSize: '1.35rem', fontWeight: 800, color }}>
                    {c.currentValue} {c.def.unit}
                  </span>
                  <span
                    className={`pill ${c.sourceKind === 'hardware' ? 'info' : ''}`}
                    style={{ fontSize: '0.7rem', cursor: onToggleSourceKind ? 'pointer' : 'default' }}
                    onClick={() => onToggleSourceKind?.(c.def.deviceId)}
                    title={onToggleSourceKind ? 'Click to toggle Simulated vs Hardware tag' : undefined}
                  >
                    {c.sourceKind === 'hardware' ? 'REAL HARDWARE' : 'SIMULATED'}
                  </span>
                </div>

                <div className="muted" style={{ fontSize: '0.76rem', marginBottom: 6 }}>
                  <div>Thresholds: {c.def.normalRangeText}</div>
                  <div>Connectivity: {c.connectivityLabel}</div>
                  <div>
                    Updated:{' '}
                    {c.lastUpdatedAt ? new Date(c.lastUpdatedAt).toLocaleTimeString() : 'Never'}
                    {c.packetId ? ` • Pkt ${c.packetId}` : ''}
                    {c.acked ? ' • ACKed' : ''}
                  </div>
                </div>

                {c.def.deviceId === 101 ? (
                  <div className="intensity-scale" style={{ margin: '6px 0' }}>
                    {[10, 11, 12, 13, 14, 15, 16, 17].map((val) => {
                      const isDanger = val >= 13;
                      const isActive =
                        c.currentValue === val || (val === 17 && c.currentValue > 17);
                      return (
                        <div
                          key={val}
                          className={`scale-cell ${isDanger ? 'danger' : 'normal'} ${
                            isActive ? 'active' : ''
                          }`}
                          style={{ padding: '4px 1px', fontSize: '0.75rem' }}
                        >
                          {val}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <MiniSparkline points={c.history} color={color} />
                )}

                <div className="muted" style={{ fontSize: '0.72rem', marginTop: 4 }}>
                  Recent:{' '}
                  {c.history.length > 0
                    ? c.history
                        .slice(-5)
                        .map((h) => h.value)
                        .join(' → ')
                    : '—'}
                </div>

                {onInjectDisasterTest && (
                  <div className="flex-wrap" style={{ marginTop: 8 }}>
                    <button
                      className="btn btn-sm"
                      onClick={() =>
                        onInjectDisasterTest(
                          c.def.deviceId,
                          Number((c.currentValue + c.def.stepIncrement).toFixed(1))
                        )
                      }
                    >
                      Step ({c.def.stepIncrement >= 0 ? '+' : ''}
                      {c.def.stepIncrement})
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => onInjectDisasterTest(c.def.deviceId, c.def.dangerThreshold)}
                    >
                      Trigger Danger
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => onInjectDisasterTest(c.def.deviceId, c.def.baselineValue)}
                    >
                      Reset
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
