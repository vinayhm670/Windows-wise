import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomDashboardState } from '../../shared/types.js';
import type { LocalSensorState } from '../protocol/disasterEngine.js';
import {
  LIVE_MAP_FILTER_OPTIONS,
  computeLiveMapState,
  type LiveMapFilter,
  type LiveMapMarkerData,
} from '../protocol/liveMapModel.js';
import type { QueuedMessage } from '../protocol/priorityQueue.js';

interface LiveMapViewProps {
  role: 'sender' | 'receiver' | 'solo';
  wsConnected: boolean;
  networkOnline: boolean;
  windowOpen: boolean;
  windowRemainingMs: number;
  localSensors: Record<number, LocalSensorState>;
  dashboard: RoomDashboardState | null;
  queueItems: QueuedMessage[];
  ackedPacketByDevice: Record<number, string>;
  onChangeNetworkOnline?: (online: boolean) => void;
  onOpenWindowNow?: () => void;
  onInjectDisasterReading?: (deviceId: number, value: number) => void;
  onResetFloodToTen?: () => void;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildPopupHtml(m: LiveMapMarkerData): string {
  const readingText =
    m.currentReading !== null ? `${m.currentReading} ${m.unit}` : 'No reading received yet';
  const dangerHeader = m.isDanger
    ? `<div style="background:#991b1b;color:#fff;padding:4px 6px;border-radius:4px;font-weight:800;margin-bottom:6px;">DANGER DETECTED – EXTREME SEVERITY</div>`
    : '';
  return `
    <div style="min-width:220px;font-family:system-ui,sans-serif;color:#0f172a;font-size:13px;line-height:1.4;">
      ${dangerHeader}
      <div><strong>Sensor ID:</strong> #${m.deviceId}</div>
      <div><strong>Disaster Type:</strong> ${escapeHtml(m.title)}</div>
      <div><strong>Location:</strong> ${escapeHtml(m.locationName)}</div>
      <div style="font-size:11px;color:#475569;">(${m.latitude.toFixed(4)}, ${m.longitude.toFixed(4)} — ${m.locationSourceLabel})</div>
      <div style="margin-top:4px;"><strong>Current Reading:</strong> ${escapeHtml(readingText)}</div>
      <div><strong>Severity:</strong> ${escapeHtml(m.severityLabel)}</div>
      <div><strong>Network Status:</strong> ${escapeHtml(m.networkStatus)}</div>
      <div><strong>Delivery / ACK:</strong> ${escapeHtml(m.deliveryStatus)}${m.pendingPacketId ? ` (${escapeHtml(m.pendingPacketId)})` : m.ackedPacketId ? ` (${escapeHtml(m.ackedPacketId)})` : ''}</div>
    </div>
  `;
}

function createPinIcon(m: LiveMapMarkerData, isSelected: boolean): L.DivIcon {
  const colorCls =
    m.markerColor === 'red'
      ? 'sw-pin-danger'
      : m.markerColor === 'yellow'
        ? 'sw-pin-warning'
        : m.markerColor === 'grey'
          ? 'sw-pin-offline'
          : 'sw-pin-normal';
  const selectedCls = isSelected ? 'sw-pin-selected' : '';
  const valLabel = m.currentReading !== null ? `${m.currentReading}` : '—';
  return L.divIcon({
    className: 'sw-div-icon',
    html: `<div class="sw-map-pin ${colorCls} ${selectedCls}">
      <span class="sw-pin-dot"></span>
      <span class="sw-pin-tag">#${m.deviceId}: ${escapeHtml(valLabel)}</span>
    </div>`,
    iconSize: [86, 30],
    iconAnchor: [43, 15],
    popupAnchor: [0, -14],
  });
}

export const LiveMapView: React.FC<LiveMapViewProps> = ({
  role,
  wsConnected,
  networkOnline,
  windowOpen,
  windowRemainingMs,
  localSensors,
  dashboard,
  queueItems,
  ackedPacketByDevice,
  onChangeNetworkOnline,
  onOpenWindowNow,
  onInjectDisasterReading,
  onResetFloodToTen,
}) => {
  const [filter, setFilter] = useState<LiveMapFilter>('all');
  const [selectedDeviceId, setSelectedDeviceId] = useState<number>(101);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersRef = useRef<Map<number, L.Marker>>(new Map());

  const { markers, summary } = useMemo(
    () =>
      computeLiveMapState({
        role,
        wsConnected,
        networkOnline,
        windowOpen,
        localSensors,
        dashboard,
        queueItems,
        ackedPacketByDevice,
      }),
    [
      role,
      wsConnected,
      networkOnline,
      windowOpen,
      localSensors,
      dashboard,
      queueItems,
      ackedPacketByDevice,
    ]
  );

  const filteredMarkers = useMemo(
    () => (filter === 'all' ? markers : markers.filter((m) => m.disasterType === filter)),
    [markers, filter]
  );

  const dangerMarkers = useMemo(() => markers.filter((m) => m.isDanger), [markers]);
  const selectedMarker =
    filteredMarkers.find((m) => m.deviceId === selectedDeviceId) ??
    markers.find((m) => m.deviceId === selectedDeviceId) ??
    filteredMarkers[0] ??
    markers[0];

  // Initialize Leaflet + OpenStreetMap once on mount
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapInstanceRef.current) return;

    const map = L.map(container, {
      center: [12.985, 77.62],
      zoom: 11,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    mapInstanceRef.current = map;

    const handleResize = () => {
      map.invalidateSize();
    };
    window.addEventListener('resize', handleResize);
    // Ensure proper Leaflet sizing after initial flexbox/grid paint
    const initTimer = window.setTimeout(() => map.invalidateSize(), 150);

    return () => {
      window.clearTimeout(initTimer);
      window.removeEventListener('resize', handleResize);
      markersRef.current.clear();
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  // Synchronize Leaflet markers live whenever readings, filters, or ACK statuses change
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const visibleIds = new Set(filteredMarkers.map((m) => m.deviceId));

    // Remove markers hidden by active disaster filter
    for (const [id, marker] of markersRef.current.entries()) {
      if (!visibleIds.has(id)) {
        marker.remove();
        markersRef.current.delete(id);
      }
    }

    for (const m of filteredMarkers) {
      const existing = markersRef.current.get(m.deviceId);
      const isSelected = m.deviceId === selectedDeviceId;
      const icon = createPinIcon(m, isSelected);
      const popupHtml = buildPopupHtml(m);

      if (existing) {
        existing.setLatLng([m.latitude, m.longitude]);
        existing.setIcon(icon);
        existing.setPopupContent(popupHtml);
      } else {
        const marker = L.marker([m.latitude, m.longitude], { icon }).addTo(map);
        marker.bindPopup(popupHtml);
        marker.on('click', () => {
          setSelectedDeviceId(m.deviceId);
        });
        markersRef.current.set(m.deviceId, marker);
      }
    }
  }, [filteredMarkers, selectedDeviceId]);

  const netBadgeClass =
    summary.globalNetworkState === 'ONLINE'
      ? 'ok'
      : summary.globalNetworkState === 'WAITING FOR NETWORK WINDOW'
        ? 'warn'
        : 'bad';

  return (
    <div>
      {/* Immediate Danger Banner when any sensor hits >= 13 (Flood) or Danger threshold */}
      {dangerMarkers.length > 0 && (
        <div className="danger-callout" role="alert">
          <div className="flex-wrap" style={{ justifyContent: 'space-between' }}>
            <div>
              <div className="danger-callout-title">
                DANGER DETECTED – EXTREME SEVERITY
              </div>
              <div style={{ marginTop: 4, fontSize: '0.94rem' }}>
                {dangerMarkers.map((d) => (
                  <span key={d.deviceId} style={{ marginRight: 16 }}>
                    <strong>
                      #{d.deviceId} {d.title}
                    </strong>
                    : Reading{' '}
                    <span className="mono">
                      {d.currentReading} {d.unit}
                    </span>{' '}
                    ({d.deliveryStatus})
                  </span>
                ))}
              </div>
            </div>
            <span className={`pill ${netBadgeClass}`}>
              Network: {summary.globalNetworkState}
            </span>
          </div>
        </div>
      )}

      {/* Summary Statistics & Live Network Status */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">Live Disaster Monitoring Map (OpenStreetMap + Leaflet)</h3>
            <div className="muted">
              Green = Normal (Flood 10–12) • Red = Danger (Flood 13–17) • Click any marker for sensor telemetry &amp; ACK state
            </div>
          </div>
          <div className="flex-wrap">
            <span className={`pill ${netBadgeClass}`}>
              {summary.globalNetworkState}
              {windowOpen && networkOnline ? ` (${(windowRemainingMs / 1000).toFixed(1)}s)` : ''}
            </span>
            <span className="pill ok">Delivered (ACKed): {summary.deliveredAckedCount}</span>
          </div>
        </div>

        <div className="kpi-grid">
          <div className="stat-box">
            <div className="stat-label">Total Sensors</div>
            <div className="stat-value">{summary.totalSensors}</div>
          </div>
          <div className="stat-box" style={{ borderColor: '#166534' }}>
            <div className="stat-label">Normal</div>
            <div className="stat-value" style={{ color: '#4ade80' }}>
              {summary.normalCount}
            </div>
          </div>
          <div className="stat-box" style={{ borderColor: '#991b1b' }}>
            <div className="stat-label">Danger</div>
            <div className="stat-value" style={{ color: '#f87171' }}>
              {summary.dangerCount}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">Offline</div>
            <div className="stat-value" style={{ color: '#94a3b8' }}>
              {summary.offlineCount}
            </div>
          </div>
          <div className="stat-box" style={{ borderColor: '#854d0e' }}>
            <div className="stat-label">Pending Emergency Messages</div>
            <div
              className="stat-value"
              style={{ color: summary.pendingEmergencyMessages > 0 ? '#fde047' : '#cbd5e1' }}
            >
              {summary.pendingEmergencyMessages}
            </div>
          </div>
        </div>
      </div>

      {/* Filters & Network Window Controls */}
      <div className="card">
        <div className="card-header" style={{ marginBottom: 8 }}>
          <strong style={{ fontSize: '0.9rem' }}>Filter by Disaster Category</strong>
          {role !== 'receiver' && (
            <div className="flex-wrap">
              {onChangeNetworkOnline && (
                <button
                  className={`btn btn-sm ${networkOnline ? 'btn-warning' : 'btn-success'}`}
                  onClick={() => onChangeNetworkOnline(!networkOnline)}
                >
                  {networkOnline ? 'Simulate Offline (Drop Network)' : 'Restore Network Online'}
                </button>
              )}
              {onOpenWindowNow && (
                <button
                  className="btn btn-sm btn-primary"
                  disabled={!networkOnline || windowOpen}
                  onClick={onOpenWindowNow}
                >
                  Open 3s Window Now
                </button>
              )}
            </div>
          )}
        </div>
        <div className="flex-wrap">
          {LIVE_MAP_FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              className={`btn btn-sm ${filter === opt.value ? 'btn-primary' : ''}`}
              onClick={() => setFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Responsive Map + Selected Marker Inspector */}
      <div className="live-map-layout">
        <div className="card" style={{ padding: 10, marginBottom: 0 }}>
          <div
            ref={mapContainerRef}
            className="leaflet-map-box"
            aria-label="Live Disaster Monitoring Map"
          />
          <div className="muted" style={{ marginTop: 6, fontSize: '0.76rem' }}>
            Note: Locations shown for simulated sensors are fixed simulation coordinates (no random jitter). Offline mode continues tracking markers even if map tiles are cached/unavailable.
          </div>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <div className="card-header">
            <h3 className="card-title">Selected Sensor Details</h3>
            {selectedMarker && (
              <span
                className={`badge ${
                  selectedMarker.markerColor === 'red'
                    ? 'badge-critical'
                    : selectedMarker.markerColor === 'yellow'
                      ? 'badge-watch'
                      : selectedMarker.markerColor === 'grey'
                        ? 'badge-silent'
                        : 'badge-normal'
                }`}
              >
                {selectedMarker.severityLabel}
              </span>
            )}
          </div>

          {!selectedMarker ? (
            <p className="muted">Select a sensor marker on the map.</p>
          ) : (
            <div style={{ display: 'grid', gap: 8, fontSize: '0.88rem' }}>
              {selectedMarker.isDanger && (
                <div className="danger-callout" style={{ padding: 10, marginBottom: 2 }}>
                  <div style={{ fontWeight: 900 }}>DANGER DETECTED – EXTREME SEVERITY</div>
                  <div className="mono" style={{ fontSize: '0.9rem' }}>
                    SENSOR READING: {selectedMarker.currentReading} {selectedMarker.unit}
                  </div>
                </div>
              )}

              <div className="stat-box">
                <div className="stat-label">Sensor ID &amp; Disaster Type</div>
                <div style={{ fontWeight: 700, marginTop: 2 }}>
                  #{selectedMarker.deviceId} — {selectedMarker.title}
                </div>
              </div>

              <div className="stat-box">
                <div className="stat-label">Location ({selectedMarker.locationSourceLabel})</div>
                <div style={{ fontWeight: 600, marginTop: 2 }}>{selectedMarker.locationName}</div>
                <div className="mono muted">
                  {selectedMarker.latitude.toFixed(4)}, {selectedMarker.longitude.toFixed(4)}
                </div>
              </div>

              <div className="grid-2">
                <div className="stat-box">
                  <div className="stat-label">Current Reading</div>
                  <div
                    className="stat-value"
                    style={{
                      color:
                        selectedMarker.markerColor === 'red'
                          ? '#f87171'
                          : selectedMarker.markerColor === 'yellow'
                            ? '#fde047'
                            : selectedMarker.markerColor === 'grey'
                              ? '#94a3b8'
                              : '#4ade80',
                    }}
                  >
                    {selectedMarker.currentReading !== null
                      ? `${selectedMarker.currentReading} ${selectedMarker.unit}`
                      : '—'}
                  </div>
                </div>

                <div className="stat-box">
                  <div className="stat-label">Network Status</div>
                  <div style={{ fontWeight: 700, marginTop: 4 }}>
                    {selectedMarker.networkStatus}
                  </div>
                </div>
              </div>

              <div className="stat-box">
                <div className="stat-label">SWBP Packet Queue &amp; ACK Delivery</div>
                <div style={{ fontWeight: 700, marginTop: 3 }}>
                  {selectedMarker.deliveryStatus}
                </div>
                <div className="muted" style={{ marginTop: 2 }}>
                  {selectedMarker.pendingPacketId
                    ? `Pending packet ${selectedMarker.pendingPacketId} waiting for next 3s window / receiver ACK`
                    : selectedMarker.ackedPacketId
                      ? `Confirmed by Receiver ACK (${selectedMarker.ackedPacketId})`
                      : 'No active emergency packet in queue'}
                </div>
                <div className="muted" style={{ marginTop: 2 }}>
                  Updated:{' '}
                  {selectedMarker.lastUpdatedAt
                    ? new Date(selectedMarker.lastUpdatedAt).toLocaleTimeString()
                    : 'Never'}
                </div>
              </div>

              {role !== 'receiver' && onInjectDisasterReading && selectedMarker.disasterType !== 'sos' && (
                <div className="stat-box">
                  <div className="stat-label" style={{ marginBottom: 6 }}>
                    Test Sensor Updates on Map
                  </div>
                  <div className="flex-wrap">
                    {selectedMarker.deviceId === 101 ? (
                      <>
                        <button
                          className="btn btn-sm"
                          onClick={() =>
                            onInjectDisasterReading(
                              101,
                              Math.min(17, (selectedMarker.currentReading ?? 10) + 1)
                            )
                          }
                        >
                          Step Flood (+1)
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => onInjectDisasterReading(101, 13)}
                        >
                          Set 13 (DANGER)
                        </button>
                        <button
                          className="btn btn-sm btn-success"
                          onClick={() => onResetFloodToTen?.()}
                        >
                          Reset 10
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => {
                            const val =
                              selectedMarker.deviceId === 108
                                ? 14
                                : selectedMarker.deviceId === 102
                                  ? 5.4
                                  : selectedMarker.deviceId === 106
                                    ? 2.8
                                    : (selectedMarker.currentReading ?? 10) + 35;
                            onInjectDisasterReading(selectedMarker.deviceId, val);
                          }}
                        >
                          Trigger Danger
                        </button>
                        <button
                          className="btn btn-sm btn-success"
                          onClick={() => {
                            const def = localSensors[selectedMarker.deviceId]?.definition;
                            if (def) onInjectDisasterReading(def.deviceId, def.baselineValue);
                          }}
                        >
                          Reset Normal
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
