import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { DisasterType, HistoricalReadingPoint, SensorSourceKind, SeverityLevel } from '../shared/types.js';

export interface PersistedReadingInput {
  room: string;
  packetId: string;
  deviceId: number;
  disasterType: DisasterType;
  eventCode: number;
  value: number;
  unit: string;
  alertLevel: SeverityLevel;
  sourceKind: SensorSourceKind;
  createdAt: number;
}

export interface PersistedAlertInput {
  room: string;
  packetId: string;
  deviceId: number;
  disasterType: DisasterType;
  severity: SeverityLevel;
  title: string;
  reason: string;
  acked: boolean;
  createdAt: number;
}

/**
 * Lightweight SQLite store backed by Node 24's built-in node:sqlite (DatabaseSync).
 * Stores verified sensor readings and deduplicated disaster alerts per packetId.
 */
export class DisasterStorage {
  private db: DatabaseSync;

  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sensor_readings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room TEXT NOT NULL,
        packet_id TEXT NOT NULL,
        device_id INTEGER NOT NULL,
        disaster_type TEXT NOT NULL,
        event_code INTEGER NOT NULL,
        value REAL NOT NULL,
        unit TEXT NOT NULL,
        alert_level TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_readings_room_dev
        ON sensor_readings(room, device_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS disaster_alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        room TEXT NOT NULL,
        packet_id TEXT NOT NULL,
        device_id INTEGER NOT NULL,
        disaster_type TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        reason TEXT NOT NULL,
        acked INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        UNIQUE(room, packet_id, severity)
      );
    `);
  }

  recordReading(input: PersistedReadingInput): void {
    const stmt = this.db.prepare(`
      INSERT INTO sensor_readings (
        room, packet_id, device_id, disaster_type, event_code,
        value, unit, alert_level, source_kind, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      input.room,
      input.packetId,
      input.deviceId,
      input.disasterType,
      input.eventCode,
      input.value,
      input.unit,
      input.alertLevel,
      input.sourceKind,
      input.createdAt
    );
  }

  recordAlert(input: PersistedAlertInput): void {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO disaster_alerts (
        room, packet_id, device_id, disaster_type, severity,
        title, reason, acked, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      input.room,
      input.packetId,
      input.deviceId,
      input.disasterType,
      input.severity,
      input.title,
      input.reason,
      input.acked ? 1 : 0,
      input.createdAt
    );
  }

  getRecentReadings(room: string, deviceId: number, limit = 20): HistoricalReadingPoint[] {
    const stmt = this.db.prepare(`
      SELECT value, created_at, alert_level
      FROM sensor_readings
      WHERE room = ? AND device_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `);
    const rows = stmt.all(room, deviceId, limit) as Array<{
      value: number;
      created_at: number;
      alert_level: string;
    }>;
    return rows
      .reverse()
      .map((r) => ({
        value: Number(r.value),
        timestamp: Number(r.created_at),
        status:
          r.alert_level === 'critical'
            ? 'danger'
            : r.alert_level === 'warning' || r.alert_level === 'watch'
              ? 'early_warning'
              : 'normal',
      }));
  }

  getRoomCounts(room: string): { readingsCount: number; alertsCount: number } {
    const rRow = this.db
      .prepare('SELECT COUNT(*) as cnt FROM sensor_readings WHERE room = ?')
      .get(room) as { cnt: number };
    const aRow = this.db
      .prepare('SELECT COUNT(*) as cnt FROM disaster_alerts WHERE room = ?')
      .get(room) as { cnt: number };
    return {
      readingsCount: Number(rRow?.cnt ?? 0),
      alertsCount: Number(aRow?.cnt ?? 0),
    };
  }

  clearRoom(room: string): void {
    this.db.prepare('DELETE FROM sensor_readings WHERE room = ?').run(room);
    this.db.prepare('DELETE FROM disaster_alerts WHERE room = ?').run(room);
  }
}
