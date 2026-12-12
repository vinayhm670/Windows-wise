import React, { useEffect, useState } from 'react';
import type { ClientRole } from '../../shared/types.js';

interface ServerInfo {
  port: number;
  serverless?: boolean;
  lanUrls: string[];
  localUrl: string;
}

interface RolePickerProps {
  room: string;
  customWsUrl: string;
  onChangeRoom: (nextRoom: string) => void;
  onChangeCustomWsUrl: (nextUrl: string) => void;
  onSelectRole: (role: Exclude<ClientRole, 'picker'>) => void;
}

export const RolePicker: React.FC<RolePickerProps> = ({
  room,
  customWsUrl,
  onChangeRoom,
  onChangeCustomWsUrl,
  onSelectRole,
}) => {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);

  useEffect(() => {
    fetch('/api/info')
      .then((r) => r.json())
      .then((data) => {
        if (data?.ok) setServerInfo(data as ServerInfo);
      })
      .catch(() => {
        // Offline / static preview fallback
      });
  }, []);

  const isVercelServerless = Boolean(serverInfo?.serverless);

  return (
    <div className="role-picker-wrap">
      <div className="hero-card">
        <div className="pill info" style={{ marginBottom: 12 }}>
          {isVercelServerless
            ? 'Hosted on Vercel (Solo In-Browser Engine + Optional External WS Backend)'
            : 'Offline Local-Network Emergency Signalling (No Internet / No Cloud)'}
        </div>
        <h1 style={{ margin: '0 0 8px', fontSize: '2rem' }}>
          FLOODGUARD 360 • The Short Window
        </h1>
        <p className="muted" style={{ maxWidth: 680, margin: '0 auto 18px', fontSize: '0.98rem' }}>
          Multi-calamity Natural Disaster Intelligence &amp; SWBP Emergency Signalling: even when
          network connectivity fails, local monitoring continues and delivers critical alerts first
          when the next 3-second window opens.
        </p>

        <div className="flex-wrap" style={{ justifyContent: 'center', marginBottom: 14 }}>
          <label htmlFor="room-code" className="muted" style={{ fontWeight: 600 }}>
            Room Code (pairs Laptop A &amp; Laptop B):
          </label>
          <input
            id="room-code"
            className="input-inline mono"
            style={{ width: 130, textTransform: 'uppercase', textAlign: 'center', fontWeight: 700 }}
            value={room}
            onChange={(e) => onChangeRoom(e.target.value.toUpperCase())}
            placeholder="DEMO"
            maxLength={12}
          />
        </div>

        {isVercelServerless && (
          <div
            className="stat-box"
            style={{
              marginBottom: 16,
              textAlign: 'left',
              maxWidth: 660,
              marginLeft: 'auto',
              marginRight: 'auto',
              borderColor: '#0284c7',
            }}
          >
            <div style={{ fontSize: '0.86rem', marginBottom: 6 }}>
              <strong>Vercel Mode Note:</strong> Vercel serverless hosting does not support
              persistent WebSockets natively. Use <strong>Solo demo</strong> right here (all
              features work live in-browser!), or paste a Render/Railway backend URL below to pair
              two laptops over Vercel:
            </div>
            <div className="flex-wrap">
              <input
                type="text"
                className="input-inline mono"
                style={{ flex: 1, minWidth: 260 }}
                value={customWsUrl}
                onChange={(e) => onChangeCustomWsUrl(e.target.value)}
                placeholder="Optional WS Backend URL (e.g. wss://floodguard-shortwindow.onrender.com)"
              />
            </div>
          </div>
        )}

        <div className="role-grid">
          <button className="role-btn" onClick={() => onSelectRole('sender')}>
            <h2>I am the Sender</h2>
            <p>
              Run on <strong>Laptop A</strong>. Simulates the Flood Sensor (10–17), all 10
              disasters &amp; SOS Beacon, enforces the 3-second window gate &amp; 40 B/s link.
            </p>
          </button>

          <button className="role-btn" onClick={() => onSelectRole('receiver')}>
            <h2>I am the Receiver</h2>
            <p>
              Run on <strong>Laptop B</strong>. Displays the backend Decision Agent, live
              disaster alerts, rescuer summary, window timeline, and missing-heartbeat monitor.
            </p>
          </button>

          <button
            className="role-btn"
            style={isVercelServerless ? { borderColor: '#22c55e' } : undefined}
            onClick={() => onSelectRole('solo')}
          >
            <h2>Solo demo {isVercelServerless ? '(Recommended on Vercel)' : '(Fallback)'}</h2>
            <p>
              Shows Sender and Receiver side-by-side on one screen—runs live over localhost or
              directly in-browser on Vercel.
            </p>
          </button>
        </div>

        {serverInfo && (
          <div
            className="stat-box"
            style={{ marginTop: 22, textAlign: 'left', display: 'inline-block', minWidth: 320 }}
          >
            <div className="stat-label">Two-Laptop Setup</div>
            <div style={{ marginTop: 4, fontSize: '0.88rem' }}>
              <div>
                <strong>Share This URL:</strong>{' '}
                <span className="mono">{window.location.origin}</span>
              </div>
              {!isVercelServerless &&
              (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') ? (
                <div style={{ marginTop: 4 }}>
                  <strong>Other Laptop (Offline LAN):</strong>{' '}
                  {serverInfo.lanUrls.length > 0 ? (
                    <span className="mono">{serverInfo.lanUrls.join(' or ')}</span>
                  ) : (
                    <span className="muted">Connect to hotspot/LAN to see LAN IP</span>
                  )}
                </div>
              ) : null}
              <div className="muted" style={{ marginTop: 4 }}>
                {isVercelServerless && !customWsUrl
                  ? 'Without an external WS backend URL, Solo demo runs everything live on one screen.'
                  : 'Open the same URL and enter the same Room Code on both Laptop A (Sender) and Laptop B (Receiver).'}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
