import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';

const { initDB } = dbModule;

const MAC = 'aa:bb:cc:dd:ee:ff';
const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-identity-merge-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  return api;
}

function seedCard(api, name, mac = null) {
  api.upsertEspHomeRegistry({ deviceId: name, createIfMissing: true, retained: false, status: 'online' });
  if (mac) api.db.prepare(`UPDATE esphome_devices SET mac_address=? WHERE name=?`).run(mac, name);
}

function seedData(api, name) {
  const ts = Date.now();
  api.db.prepare(`INSERT INTO io (device_id, key, group_name, type, name, created_ts) VALUES (?,?,?,?,?,?)`)
    .run(name, 'relay_1', 'state', 'relay', 'Relay 1', ts);
  api.db.prepare(`INSERT INTO pending_io (device_id, key, group_name, first_seen, last_seen) VALUES (?,?,?,?,?)`)
    .run(name, 'di_1', 'tele', ts, ts);
  api.db.prepare(`INSERT INTO device_state (device_id, key, value, ts) VALUES (?,?,?,?)`)
    .run(name, 'state.relay_1', 'ON', ts);
}

function counts(api, name) {
  return {
    io: api.db.prepare(`SELECT COUNT(*) AS c FROM io WHERE device_id=?`).get(name).c,
    pending: api.db.prepare(`SELECT COUNT(*) AS c FROM pending_io WHERE device_id=?`).get(name).c,
    state: api.db.prepare(`SELECT COUNT(*) AS c FROM device_state WHERE device_id=?`).get(name).c,
  };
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

describe('ESPHome duplicate identity merges', () => {
  it('moves IO to the surviving card when a MAC identity update merges an old card', () => {
    const api = openTempDb();
    seedCard(api, 'old-card', MAC);
    seedData(api, 'old-card');
    seedCard(api, 'new-card');

    api.updateEspHomeIdentity('new-card', { mac_address: MAC.toUpperCase() });

    expect(counts(api, 'new-card')).toEqual({ io: 1, pending: 1, state: 1 });
    expect(counts(api, 'old-card')).toEqual({ io: 0, pending: 0, state: 0 });

    const oldRow = api.db.prepare(`SELECT deleted_at FROM esphome_devices WHERE name=?`).get('old-card');
    expect(oldRow.deleted_at).toBeTruthy();
  });

  it('merges IO before deleting same-MAC duplicates', () => {
    const api = openTempDb();
    seedCard(api, 'old-card', MAC);
    seedData(api, 'old-card');
    seedCard(api, 'new-card', MAC);

    api.purgeEsphomeSameMacDuplicates('new-card', MAC);

    expect(counts(api, 'new-card')).toEqual({ io: 1, pending: 1, state: 1 });
    const oldRow = api.db.prepare(`SELECT id FROM esphome_devices WHERE name=?`).get('old-card');
    expect(oldRow).toBeUndefined();
  });
});
