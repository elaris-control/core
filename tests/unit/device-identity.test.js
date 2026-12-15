import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import identity from '../../src/esphome/device_identity.js';
import dbModule from '../../src/db.js';

const { isMacAddress, normalizeMac, renameDeviceIdRows } = identity;
const { initDB } = dbModule;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-identity-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  return api;
}

afterEach(() => {
  while (openHandles.length) {
    const handle = openHandles.pop();
    try { if (handle.open) handle.close(); } catch {}
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('isMacAddress / normalizeMac', () => {
  it('accepts colon and dash forms', () => {
    expect(isMacAddress('AA:BB:CC:DD:EE:FF')).toBe(true);
    expect(isMacAddress('aa-bb-cc-dd-ee-ff')).toBe(true);
    expect(normalizeMac('AA-BB-CC-DD-EE-FF')).toBe('aa:bb:cc:dd:ee:ff');
  });

  it('rejects names, partial MACs and empty values', () => {
    for (const value of ['boiler-01', 'AA:BB:CC', '', null, undefined, 'aa:bb:cc:dd:ee:gg']) {
      expect(isMacAddress(value)).toBe(false);
      expect(normalizeMac(value)).toBeNull();
    }
  });
});

describe('renameDeviceIdRows', () => {
  it('moves io, pending, blocked, state, events and site rows', () => {
    const api = openTempDb();
    const ts = Date.now();

    api.db.prepare(`INSERT INTO io (device_id, key, group_name, type, name, created_ts) VALUES (?,?,?,?,?,?)`)
      .run('old-name', 'relay_1', 'state', 'relay', 'Relay 1', ts);
    api.db.prepare(`INSERT INTO pending_io (device_id, key, group_name, first_seen, last_seen) VALUES (?,?,?,?,?)`)
      .run('old-name', 'di_1', 'tele', ts, ts);
    api.db.prepare(`INSERT INTO blocked_io (device_id, group_name, key, created_ts) VALUES (?,?,?,?)`)
      .run('old-name', 'tele', 'noise', ts);
    api.db.prepare(`INSERT INTO device_state (device_id, key, value, ts) VALUES (?,?,?,?)`)
      .run('old-name', 'tele.temp', '21', ts);
    api.db.prepare(`INSERT INTO events (device_id, topic, payload, ts) VALUES (?,?,?,?)`)
      .run('old-name', 'elaris/old-name/tele/temp', '21', ts);
    api.db.prepare(`INSERT INTO device_site (device_id, site_id, assigned_ts) VALUES (?,?,?)`)
      .run('old-name', 1, ts);

    const result = renameDeviceIdRows(api.db, 'old-name', 'new-name');
    expect(result).toMatchObject({ ok: true, renamed: true });
    expect(result.moved).toBeGreaterThanOrEqual(6);

    const count = (table) => api.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE device_id=?`).get('new-name').c;
    for (const table of ['io', 'pending_io', 'blocked_io', 'device_state', 'events', 'device_site']) {
      expect(count(table)).toBe(1);
      expect(api.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE device_id=?`).get('old-name').c).toBe(0);
    }
  });

  it('is a no-op for empty or identical names', () => {
    const api = openTempDb();
    expect(renameDeviceIdRows(api.db, 'x', 'x')).toMatchObject({ ok: true, renamed: false });
    expect(renameDeviceIdRows(api.db, '', 'y')).toMatchObject({ ok: true, renamed: false });
  });
});
