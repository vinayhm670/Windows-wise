import React, { useEffect, useState } from 'react';
import type { ClientRole } from '../../shared/types.js';

interface ServerInfo {
  port: number;
  lanUrls: string[];
  localUrl: string;
}

interface RolePickerProps {
  room: string;
  onChangeRoom: (nextRoom: string) => void;
  onSelectRole: (role: Exclude<ClientRole, 'picker'>) => void;
}

export const RolePicker: React.FC<RolePickerProps> = ({
  room,
  onChangeRoom,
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
        // Offline / non-server static preview fallback
      });
  }, []);

  return (
    <div className="role-picker-wrap">
      <div className="hero-card">
        <div className="pill info" style={{ marginBottom: 12 }}>
          Offline Local-Network Emergency Signalling (No Internet / No Cloud)
        </div>
        <h1 style={{ margin: '0 0 8px', fontSize: '2rem' }}>
          FLOODGUARD 360 • The Short Window
        </h1>
        <p className="muted" style={{ maxWidth: 680, margin: '0 auto 18px', fontSize: '0.98rem' }}>
          Multi-calamity Natural Disaster Intelligence &amp; SWBP Emergency Signalling: even when
          network connectivity fails, local monitoring continues and delivers critical alerts first
          when the next 3-second window opens.
        </p>

        <div className="flex-wrap" style={{ justifyContent: 'center', marginBottom: 18 }}>
          <label htmlFor="room-code" className="muted" style={{ fontWeight: 600 }}>
            Optional Room Code (pairs Laptop A &amp; Laptop B):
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

        <div className="role-grid">
          <button className="role-btn" onClick={() => onSelectRole('sender')}>
            <h2>I am the Sender</h2>
            <p>
              Run on <strong>Laptop A</strong>. Simulates the Flood Gauge (automatic) or
              SOS Beacon (manual), enforces the short window gate &amp; 40 B/s link limit.
            </p>
          </button>

          <button className="role-btn" onClick={() => onSelectRole('receiver')}>
            <h2>I am the Receiver</h2>
            <p>
              Run on <strong>Laptop B</strong>. Displays the backend Decision Agent, live
              alert level, rescuer summary, window timeline, and missing-heartbeat monitor.
            </p>
          </button>

          <button className="role-btn" onClick={() => onSelectRole('solo')}>
            <h2>Solo demo (Fallback)</h2>
            <p>
              Shows Sender and Receiver side-by-side on one screen over localhost if
              the two-laptop hotspot/LAN link fails.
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
                <strong>Share This URL (Cloud or Same Device):</strong>{' '}
                <span className="mono">{window.location.origin}</span>
              </div>
              {window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' ? (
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
                Open the same URL and enter the same Room Code on both Laptop A (Sender) and Laptop B (Receiver).
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
