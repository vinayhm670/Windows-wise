import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AckFrame, ClientRole, RoomDashboardState } from '../shared/types.js';
import { ComparisonView } from './components/ComparisonView.js';
import { ReceiverView } from './components/ReceiverView.js';
import { RolePicker } from './components/RolePicker.js';
import { SenderView } from './components/SenderView.js';
import {
  ShortWindowWsClient,
  type RoomMetaInfo,
  type WsConnectionStatus,
} from './protocol/wsClient.js';

export const App: React.FC = () => {
  const [role, setRole] = useState<ClientRole>('picker');
  const [room, setRoom] = useState<string>('DEMO');
  const [activeTab, setActiveTab] = useState<'live' | 'comparison'>('live');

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

  const wsClientRef = useRef<ShortWindowWsClient | null>(null);

  useEffect(() => {
    if (role === 'picker') {
      wsClientRef.current?.disconnect();
      wsClientRef.current = null;
      setWsStatus('disconnected');
      setDashboard(null);
      return;
    }

    const normalizedRoom = room.trim().toUpperCase() || 'DEMO';
    const client = new ShortWindowWsClient(role, normalizedRoom, {
      onStatusChange: (status) => setWsStatus(status),
      onRoomMeta: (meta) => setRoomMeta(meta),
      onDashboardState: (state) => setDashboard(state),
      onAck: (ack) => {
        const nextSeq = ++ackSeqRef.current;
        setAckFeed((prev) => [...prev.slice(-30), { seq: nextSeq, ack }]);
        setAckHistory((prev) => [ack, ...prev].slice(0, 40));
      },
    });
    wsClientRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      if (wsClientRef.current === client) {
        wsClientRef.current = null;
      }
    };
  }, [role, room]);

  const sendBinary = useCallback((bytes: Uint8Array) => {
    return wsClientRef.current?.sendBinary(bytes) ?? false;
  }, []);

  const sendControl = useCallback((payload: Record<string, unknown>) => {
    return wsClientRef.current?.sendControl(payload) ?? false;
  }, []);

  const handleWindowStateChange = useCallback((open: boolean, remainingMs: number) => {
    setWindowBanner({ open, remainingMs });
  }, []);

  if (role === 'picker') {
    return (
      <div className="app-shell">
        <RolePicker
          room={room}
          onChangeRoom={setRoom}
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
          <span className="topbar-title">ShortWindow</span>
          <span className="pill info">{roleLabel}</span>
          <span className="pill">Room: {roomMeta.room}</span>
        </div>

        <div className="topbar-pills">
          <span className={`pill ${connected ? 'ok' : 'bad'}`}>
            {connected ? 'WS Connected' : wsStatus === 'connecting' ? 'Connecting...' : 'Disconnected'}
          </span>
          <span className={`pill ${roomMeta.paired ? 'ok' : 'warn'}`}>
            {roomMeta.paired
              ? `Paired (${roomMeta.senders}S / ${roomMeta.receivers}R)`
              : `Waiting for peer (${roomMeta.senders}S / ${roomMeta.receivers}R)`}
          </span>
          {(role === 'sender' || role === 'solo') && (
            <span className={`pill ${windowBanner.open ? 'ok' : ''}`}>
              {windowBanner.open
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

        <div style={{ display: activeTab === 'live' ? undefined : 'none' }}>
          {role === 'sender' ? (
            <SenderView
              connected={connected}
              paired={roomMeta.paired}
              room={roomMeta.room}
              highestCounters={roomMeta.highestCounters}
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
