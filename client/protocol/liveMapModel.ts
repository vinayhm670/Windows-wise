import { DISASTER_SENSORS } from '../../shared/disasters.js';
import type {
  DisasterType,
  RoomDashboardState,
  SensorSourceKind,
} from '../../shared/types.js';
import type { LocalSensorState } from './disasterEngine.js';
import type { QueuedMessage } from './priorityQueue.js';

export type LiveMapNetworkState =
  | 'ONLINE'
  | 'OFFLINE'
  | 'WAITING FOR NETWORK WINDOW';

export type LiveMapFilter = 'all' | DisasterType | 'sos';

export interface LiveMapMarkerData {
  deviceId: number;
  disasterType: DisasterType | 'sos';
  title: string;
  locationName: string;
  locationSourceLabel: 'SIMULATED LOCATION' | 'HARDWARE GPS';
  sourceKind: SensorSourceKind;
  latitude: number;
  longitude: number;
  currentReading: number | null;
  unit: string;
  severityLabel: 'NORMAL' | 'EARLY WARNING' | 'DANGER – EXTREME SEVERITY' | 'OFFLINE';
  markerColor: 'green' | 'yellow' | 'red' | 'grey';
  isDanger: boolean;
  networkStatus: LiveMapNetworkState;
  deliveryStatus: 'DELIVERED (ACKED)' | 'PENDING IN QUEUE' | 'IDLE';
  pendingPacketId: string | null;
  ackedPacketId: string | null;
  lastUpdatedAt: number | null;
  normalRangeText: string;
}

export interface LiveMapSummary {
  totalSensors: number;
  normalCount: number;
  dangerCount: number;
  offlineCount: number;
  pendingEmergencyMessages: number;
  deliveredAckedCount: number;
  globalNetworkState: LiveMapNetworkState;
}

export const LIVE_MAP_FILTER_OPTIONS: Array<{ value: LiveMapFilter; label: string }> = [
  { value: 'all', label: 'All Disasters' },
  { value: 'flood', label: 'Flood' },
  { value: 'earthquake', label: 'Earthquake' },
  { value: 'landslide', label: 'Landslide' },
  { value: 'cyclone', label: 'Cyclone' },
  { value: 'forest_fire', label: 'Forest Fire' },
  { value: 'tsunami', label: 'Tsunami' },
  { value: 'heavy_rain', label: 'Heavy Rainfall' },
  { value: 'drought', label: 'Drought' },
  { value: 'extreme_temp', label: 'Extreme Temp' },
  { value: 'environmental', label: 'Other / Environmental' },
  { value: 'sos', label: 'SOS Beacons' },
];

export function computeLiveMapState(params: {
  role: 'sender' | 'receiver' | 'solo';
  wsConnected: boolean;
  networkOnline: boolean;
  windowOpen: boolean;
  localSensors: Record<number, LocalSensorState>;
  dashboard: RoomDashboardState | null;
  queueItems: QueuedMessage[];
  ackedPacketByDevice: Record<number, string>;
}): { markers: LiveMapMarkerData[]; summary: LiveMapSummary } {
  const {
    role,
    wsConnected,
    networkOnline,
    windowOpen,
    localSensors,
    dashboard,
    queueItems,
    ackedPacketByDevice,
  } = params;

  const globalNetworkState: LiveMapNetworkState =
    role === 'receiver'
      ? wsConnected
        ? 'ONLINE'
        : 'OFFLINE'
      : !networkOnline || !wsConnected
        ? 'OFFLINE'
        : windowOpen
          ? 'ONLINE'
          : 'WAITING FOR NETWORK WINDOW';

  const markers: LiveMapMarkerData[] = DISASTER_SENSORS.map((def) => {
    const remote = dashboard?.devices[def.deviceId];
    const local = localSensors[def.deviceId];
    const queued = queueItems.find((q) => q.deviceId === def.deviceId);
    const ackedId = ackedPacketByDevice[def.deviceId] ?? null;

    if (role === 'receiver') {
      const hasRemote = Boolean(remote && remote.lastHeardAt !== null);
      const isSilent = Boolean(remote?.silent);
      const reading = hasRemote
        ? remote!.displayValue ?? remote!.value ?? def.baselineValue
        : null;

      let markerColor: LiveMapMarkerData['markerColor'] = 'grey';
      let severityLabel: LiveMapMarkerData['severityLabel'] = 'OFFLINE';
      let isDanger = false;

      if (hasRemote && !isSilent) {
        const floodDanger = def.deviceId === 101 && reading !== null && reading >= 13;
        if (remote!.alertLevel === 'critical' || floodDanger) {
          markerColor = 'red';
          severityLabel = 'DANGER – EXTREME SEVERITY';
          isDanger = true;
        } else if (remote!.alertLevel === 'warning' || remote!.alertLevel === 'watch') {
          markerColor = 'yellow';
          severityLabel = 'EARLY WARNING';
        } else {
          markerColor = 'green';
          severityLabel = 'NORMAL';
        }
      }

      const sourceKind = remote?.sourceKind ?? def.defaultSourceKind;
      const acked = Boolean(
        remote &&
          (remote.acknowledgedLayers[1] ||
            remote.acknowledgedLayers[2] ||
            remote.acknowledgedLayers[3])
      );

      return {
        deviceId: def.deviceId,
        disasterType: def.disasterType,
        title: def.title,
        locationName: def.locationName,
        locationSourceLabel: sourceKind === 'hardware' ? 'HARDWARE GPS' : 'SIMULATED LOCATION',
        sourceKind,
        latitude: def.latitude,
        longitude: def.longitude,
        currentReading: reading,
        unit: def.unit,
        severityLabel,
        markerColor,
        isDanger,
        networkStatus: !wsConnected || !hasRemote || isSilent ? 'OFFLINE' : 'ONLINE',
        deliveryStatus: acked ? 'DELIVERED (ACKED)' : 'IDLE',
        pendingPacketId: null,
        ackedPacketId: acked ? remote?.packetId ?? null : null,
        lastUpdatedAt: remote?.lastHeardAt ?? null,
        normalRangeText: def.normalRangeText,
      };
    }

    // Sender or Solo view: live local intelligence + queue + receiver ACK state
    const reading = local?.currentValue ?? def.baselineValue;
    const floodDanger = def.deviceId === 101 && reading >= 13;
    const isDanger = local?.status === 'danger' || floodDanger;
    const isWarning = !isDanger && local?.status === 'early_warning';

    const markerColor: LiveMapMarkerData['markerColor'] = isDanger
      ? 'red'
      : isWarning
        ? 'yellow'
        : 'green';

    const severityLabel: LiveMapMarkerData['severityLabel'] = isDanger
      ? 'DANGER – EXTREME SEVERITY'
      : isWarning
        ? 'EARLY WARNING'
        : 'NORMAL';

    const sourceKind = local?.sourceKind ?? def.defaultSourceKind;

    // Never display DELIVERED before receiver acknowledgement arrives
    let deliveryStatus: LiveMapMarkerData['deliveryStatus'] = 'IDLE';
    if (queued) {
      deliveryStatus = 'PENDING IN QUEUE';
    } else if (ackedId || (remote && (remote.acknowledgedLayers[1] || remote.acknowledgedLayers[2]))) {
      deliveryStatus = 'DELIVERED (ACKED)';
    }

    return {
      deviceId: def.deviceId,
      disasterType: def.disasterType,
      title: def.title,
      locationName: def.locationName,
      locationSourceLabel: sourceKind === 'hardware' ? 'HARDWARE GPS' : 'SIMULATED LOCATION',
      sourceKind,
      latitude: def.latitude,
      longitude: def.longitude,
      currentReading: reading,
      unit: def.unit,
      severityLabel,
      markerColor,
      isDanger,
      networkStatus: globalNetworkState,
      deliveryStatus,
      pendingPacketId: queued?.packetId ?? null,
      ackedPacketId: ackedId ?? remote?.packetId ?? null,
      lastUpdatedAt: local?.lastUpdatedAt ?? null,
      normalRangeText: def.normalRangeText,
    };
  });

  // Include SOS Beacon marker if active/reported with coordinates
  const sosDevice = dashboard?.devices[2041];
  const sosQueued = queueItems.find((q) => q.deviceId >= 2000);
  if (sosDevice && sosDevice.latitude !== null && sosDevice.longitude !== null) {
    const isSosDanger = !sosDevice.sosCancelled && sosDevice.alertLevel === 'critical';
    markers.push({
      deviceId: sosDevice.deviceId,
      disasterType: 'sos',
      title: `Personal SOS Beacon (#${sosDevice.deviceId})`,
      locationName: sosDevice.summaryText,
      locationSourceLabel: 'HARDWARE GPS',
      sourceKind: 'hardware',
      latitude: sosDevice.latitude,
      longitude: sosDevice.longitude,
      currentReading: sosDevice.eventCode,
      unit: 'code',
      severityLabel: isSosDanger ? 'DANGER – EXTREME SEVERITY' : 'NORMAL',
      markerColor: isSosDanger ? 'red' : 'green',
      isDanger: isSosDanger,
      networkStatus: sosQueued ? globalNetworkState : wsConnected ? 'ONLINE' : 'OFFLINE',
      deliveryStatus: sosQueued ? 'PENDING IN QUEUE' : 'DELIVERED (ACKED)',
      pendingPacketId: sosQueued?.packetId ?? null,
      ackedPacketId: sosDevice.packetId ?? null,
      lastUpdatedAt: sosDevice.lastHeardAt,
      normalRangeText: 'Manual SOS Alert Beacon',
    });
  }

  const normalCount = markers.filter((m) => m.markerColor === 'green').length;
  const dangerCount = markers.filter((m) => m.isDanger).length;
  const offlineCount = markers.filter(
    (m) => m.networkStatus === 'OFFLINE' || m.markerColor === 'grey'
  ).length;
  const pendingEmergencyMessages = queueItems.filter(
    (q) => q.priorityTier === 'CRITICAL' || q.priorityTier === 'HIGH'
  ).length;
  const deliveredAckedCount =
    dashboard?.stats.deliveredAlertsCount ??
    Object.keys(ackedPacketByDevice).length;

  return {
    markers,
    summary: {
      totalSensors: markers.length,
      normalCount,
      dangerCount,
      offlineCount,
      pendingEmergencyMessages,
      deliveredAckedCount,
      globalNetworkState,
    },
  };
}
