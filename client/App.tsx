import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AckFrame, ClientRole, RoomDashboardState } from '../shared/types.js';
import { ComparisonView } from './components/ComparisonView.js';
import { DisasterDashboard } from './components/DisasterDashboard.js';
import { LiveMapView } from './components/LiveMapView.js';
import { ReceiverView } from './components/ReceiverView.js';
import { RolePicker } from './components/RolePicker.js';
import { SenderView, type SenderExternalControls } from './components/SenderView.js';
import {
  createInitialDisasterStates,
  type LocalSensorState,
} from './protocol/disasterEngine.js';
import type { QueuedMessage } from './protocol/priorityQueue.js';
import {
  ShortWindowWsClient,
  type RoomMetaInfo,
  type WsConnectionStatus,
} from './protocol/wsClient.js';

export const App: React.FC = () => {
  const [role, setRole] = useState<ClientRole>('picker');
  const [room, setRoom] = useState<string>('DEMO');
  const [customWsUrl, setCustomWsUrl] = useState<string>(() => {
    try {
      return window.localStorage.getItem('shortwindow_ws_url') ?? '';
    } catch {
      return '';
    }
  });
  const [activeTab, setActiveTab] = useState<'live' | 'live_map' | 'disaster' | 'comparison'>('live');

  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  const [roomMeta, setRoomMeta] = useState<RoomMetaInfo>({
    room: 'DEMO',
    senders: 0,
    receivers: 0,
    paired: false,
  });
  const [dashboard, setDashboard] = useState<RoomDashboardState | null>(null);
  const [ackHistory, setAckHistory] = useState<AckFrame[]>([]);
  const [ackFeed, setAckFeed] = useState<{ seq: number; ack: AckFrame }[]>([]);
  const ackSeqRef = useRef(0);
  const [windowBanner, setWindowBanner] = useState<{ open: boolean; remainingMs: number }>({
    open: false,
    remainingMs: 0,
  });

  // Multi-disaster local intelligence state shared cleanly between Live System and Disaster Dashboard
  const [networkOnline, setNetworkOnline] = useState<boolean>(true);
  const [localSensors, setLocalSensors] = useState<Record<number, LocalSensorState>>(() =>
    createInitialDisasterStates()
  );
  const [pendingEmergencyPackets, setPendingEmergencyPackets] = useState<number>(0);
  const [deliveredBySenderCount, setDeliveredBySenderCount] = useState<number>(0);
  const [queueItems, setQueueItems] = useState<QueuedMessage[]>([]);
  const [ackedPacketByDevice, setAckedPacketByDevice] = useState<Record<number, string>>({});

  const wsClientRef = useRef<ShortWindowWsClient | null>(null);
  const senderExternalRef = useRef<SenderExternalControls | null>(null);

  useEffect(() => {
    if (role === 'picker') {
      wsClientRef.current?.disconnect();
      wsClientRef.current = null;
      setWsStatus('disconnected');
      setDashboard(null);
      return;
    }

    const normalizedRoom = room.trim().toUpperCase() || 'DEMO';
    const client = new ShortWindowWsClient(
      role,
      normalizedRoom,
      {
        onStatusChange: (status) => setWsStatus(status),
        onRoomMeta: (meta) => setRoomMeta(meta),
        onDashboardState: (state) => setDashboard(state),
        onAck: (ack) => {
          const nextSeq = ++ackSeqRef.current;
          setAckFeed((prev) => [...prev.slice(-30), { seq: nextSeq, ack }]);
          setAckHistory((prev) => [ack, ...prev].slice(0, 40));
        },
      },
      customWsUrl
    );
    wsClientRef.current = client;
    void client.connect();

    return () => {
      client.disconnect();
      if (wsClientRef.current === client) {
        wsClientRef.current = null;
      }
    };
  }, [role, room, customWsUrl]);

  const sendBinary = useCallback((bytes: Uint8Array) => {
    return wsClientRef.current?.sendBinary(bytes) ?? false;
  }, []);

  const sendControl = useCallback((payload: Record<string, unknown>) => {
    return wsClientRef.current?.sendControl(payload) ?? false;
  }, []);

  const handleWindowStateChange = useCallback((open: boolean, remainingMs: number) => {
    setWindowBanner({ open, remainingMs });
  }, []);

  const handleUpdateLocalSensor = useCallback((deviceId: number, nextState: LocalSensorState) => {
    setLocalSensors((prev) => ({
      ...prev,
      [deviceId]: nextState,
    }));
  }, []);

  const handleToggleSourceKind = useCallback((deviceId: number) => {
    setLocalSensors((prev) => {
      const existing = prev[deviceId];
      if (!existing) return prev;
      return {
        ...prev,
        [deviceId]: {
          ...existing,
          sourceKind: existing.sourceKind === 'simulated' ? 'hardware' : 'simulated',
        },
      };
    });
  }, []);

  const handleQueueStatsChange = useCallback(
    (
      pending: number,
      delivered: number,
      items: QueuedMessage[],
      ackedMap: Record<number, string>
    ) => {
      setPendingEmergencyPackets(pending);
      setDeliveredBySenderCount(delivered);
      setQueueItems(items);
      setAckedPacketByDevice(ackedMap);
    },
    []
  );

  const registerExternalControls = useCallback((controls: SenderExternalControls) => {
    senderExternalRef.current = controls;
  }, []);

  const handleChangeCustomWsUrl = useCallback((nextUrl: string) => {
    setCustomWsUrl(nextUrl);
    try {
      window.localStorage.setItem('shortwindow_ws_url', nextUrl);
    } catch {
      // Ignore storage errors
    }
  }, []);

  if (role === 'picker') {
    return (
      <div className="app-shell">
        <RolePicker
          room={room}
          customWsUrl={customWsUrl}
          onChangeRoom={setRoom}
          onChangeCustomWsUrl={handleChangeCustomWsUrl}
          onSelectRole={(chosen) => {
            setRole(chosen);
            setActiveTab('live');
          }}
        />
      </div>
    );
  }

  const connected = wsStatus === 'connected';
  const roleLabel =
    role === 'sender'
      ? 'Sender (Laptop A)'
      : role === 'receiver'
        ? 'Receiver (Laptop B)'
        : 'Solo Demo (Both Views)';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <span className="topbar-title">FLOODGUARD 360 • ShortWindow</span>
          <span className="pill info">{roleLabel}</span>
          <span className="pill">Room: {roomMeta.room}</span>
        </div>

        <div className="topbar-pills">
          <span className={`pill ${connected ? 'ok' : 'bad'}`}>
            {connected
              ? roomMeta.transportMode === 'vercel_local'
                ? 'Vercel Local Engine'
                : 'WS Connected'
              : wsStatus === 'connecting'
                ? 'Connecting...'
                : 'Disconnected'}
          </span>
          <span className={`pill ${roomMeta.paired ? 'ok' : 'warn'}`}>
            {roomMeta.paired
              ? `Paired (${roomMeta.senders}S / ${roomMeta.receivers}R)`
              : `Waiting for peer (${roomMeta.senders}S / ${roomMeta.receivers}R)`}
          </span>
          {(role === 'sender' || role === 'solo') && (
            <span className={`pill ${!networkOnline ? 'bad' : windowBanner.open ? 'ok' : ''}`}>
              {!networkOnline
                ? 'Network OFFLINE (Local)'
                : windowBanner.open
                  ? `Window OPEN (${(windowBanner.remainingMs / 1000).toFixed(1)}s)`
                  : 'Window CLOSED'}
            </span>
          )}
        </div>

        <div className="nav-tabs">
          <button
            className={`btn btn-sm ${activeTab === 'live' ? 'btn-primary' : ''}`}
            onClick={() => setActiveTab('live')}
          >
            Live System
          </button>
          <button
            className={`btn btn-sm ${activeTab === 'live_map' ? 'btn-primary' : ''}`}
            onClick={() => setActiveTab('live_map')}
          >
            Live Map
          </button>
          <button
            className={`btn btn-sm ${activeTab === 'disaster' ? 'btn-primary' : ''}`}
            onClick={() => setActiveTab('disaster')}
          >
            Disaster Dashboard &amp; Map
          </button>
          <button
            className={`btn btn-sm ${activeTab === 'comparison' ? 'btn-primary' : ''}`}
            onClick={() => setActiveTab('comparison')}
          >
            Comparison &amp; Proof
          </button>
          <button className="btn btn-sm" onClick={() => setRole('picker')}>
            Switch Role
          </button>
        </div>
      </header>

      <main className="main-container">
        {activeTab === 'comparison' && <ComparisonView />}

        {activeTab === 'live_map' && (
          <LiveMapView
            role={role}
            wsConnected={connected}
            networkOnline={networkOnline}
            windowOpen={windowBanner.open}
            windowRemainingMs={windowBanner.remainingMs}
            localSensors={localSensors}
            dashboard={dashboard}
            queueItems={queueItems}
            ackedPacketByDevice={ackedPacketByDevice}
            onChangeNetworkOnline={role !== 'receiver' ? setNetworkOnline : undefined}
            onOpenWindowNow={
              role !== 'receiver' ? () => senderExternalRef.current?.openWindowNow() : undefined
            }
            onInjectDisasterReading={
              role !== 'receiver'
                ? (devId, val) => senderExternalRef.current?.injectDisasterReading(devId, val)
                : undefined
            }
            onResetFloodToTen={
              role !== 'receiver' ? () => senderExternalRef.current?.resetFloodToTen() : undefined
            }
          />
        )}

        {activeTab === 'disaster' && (
          <DisasterDashboard
            role={role}
            networkOnline={networkOnline}
            localSensors={localSensors}
            dashboard={dashboard}
            pendingEmergencyPackets={pendingEmergencyPackets}
            deliveredBySenderCount={deliveredBySenderCount}
            onToggleSourceKind={role !== 'receiver' ? handleToggleSourceKind : undefined}
            onInjectDisasterTest={
              role !== 'receiver'
                ? (devId, val) => senderExternalRef.current?.injectDisasterReading(devId, val)
                : undefined
            }
          />
        )}

        <div style={{ display: activeTab === 'live' ? undefined : 'none' }}>
          {role === 'sender' ? (
            <SenderView
              connected={connected}
              paired={roomMeta.paired}
              room={roomMeta.room}
              highestCounters={roomMeta.highestCounters}
              networkOnline={networkOnline}
              onChangeNetworkOnline={setNetworkOnline}
              localSensors={localSensors}
              onUpdateLocalSensor={handleUpdateLocalSensor}
              onToggleSourceKind={handleToggleSourceKind}
              onQueueStatsChange={handleQueueStatsChange}
              registerExternalControls={registerExternalControls}
              sendBinary={sendBinary}
              sendControl={sendControl}
              ackFeed={ackFeed}
              ackHistory={ackHistory}
              onWindowStateChange={handleWindowStateChange}
            />
          ) : role === 'receiver' ? (
            <ReceiverView
              connected={connected}
              paired={roomMeta.paired}
              dashboard={dashboard}
              sendControl={sendControl}
            />
          ) : (
            <div className="solo-split">
              <SenderView
                connected={connected}
                paired={roomMeta.paired}
                room={roomMeta.room}
                highestCounters={roomMeta.highestCounters}
                networkOnline={networkOnline}
                onChangeNetworkOnline={setNetworkOnline}
                localSensors={localSensors}
                onUpdateLocalSensor={handleUpdateLocalSensor}
                onToggleSourceKind={handleToggleSourceKind}
                onQueueStatsChange={handleQueueStatsChange}
                registerExternalControls={registerExternalControls}
                sendBinary={sendBinary}
                sendControl={sendControl}
                ackFeed={ackFeed}
                ackHistory={ackHistory}
                onWindowStateChange={handleWindowStateChange}
              />
              <ReceiverView
                connected={connected}
                paired={roomMeta.paired}
                dashboard={dashboard}
                sendControl={sendControl}
              />
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
