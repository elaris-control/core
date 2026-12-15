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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-alias-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  return api;
}

function aliasTarget(api, alias) {
  const row = api.db.prepare(`SELECT device_id FROM device_aliases WHERE alias=?`).get(String(alias).toLowerCase());
  return row ? row.device_id : null;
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

describe('canonical device identity (aliases)', () => {
  it('registers a MAC alias when a card learns its MAC', () => {
    const api = openTempDb();
    api.upsertEspHomeRegistry({ deviceId: 'boiler', createIfMissing: true, retained: false, status: 'online' });
    api.updateEspHomeIdentity('boiler', { mac_address: MAC.toUpperCase() });

    expect(aliasTarget(api, MAC)).toBe('boiler');
    expect(api.resolveDeviceId(MAC.toUpperCase())).toBe('boiler');
  });

  it('keeps the old name pointing at the card after a rename', () => {
    const api = openTempDb();
    api.upsertEspHomeRegistry({ deviceId: 'old-name', createIfMissing: true, retained: false, status: 'online' });
    api.db.prepare(`INSERT INTO io (device_id, key, group_name, type, name, created_ts) VALUES (?,?,?,?,?,?)`)
      .run('old-name', 'relay_1', 'state', 'relay', 'Relay 1', Date.now());

    api.renameEspHomeDevice('old-name', 'new-name');

    expect(aliasTarget(api, 'old-name')).toBe('new-name');
    expect(api.resolveDeviceId('old-name')).toBe('new-name');
    // A late message on the old topic must land on the renamed card.
    expect(api.db.prepare(`SELECT COUNT(*) AS c FROM io WHERE device_id=?`).get('new-name').c).toBe(1);
  });

  it('routes pending rows for an old name to the canonical card', () => {
    const api = openTempDb();
    api.upsertEspHomeRegistry({ deviceId: 'boiler', createIfMissing: true, retained: false, status: 'online' });
    api.renameEspHomeDevice('boiler', 'boiler-v2');

    const result = api.noteDeviceAndMaybePendingIO({
      deviceId: 'boiler', group: 'tele', key: 'temp', value: '21', ts: Date.now(), retained: false,
    });

    expect(result.deviceId).toBe('boiler-v2');
    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(1);
    expect(pending[0].device_id).toBe('boiler-v2');
  });

  it('resolves a HA identifier that is a MAC to the canonical card', () => {
    const api = openTempDb();
    api.upsertEspHomeRegistry({ deviceId: 'boiler', createIfMissing: true, retained: false, status: 'online' });
    api.updateEspHomeIdentity('boiler', { mac_address: MAC });

    const result = api.noteHaDiscoveryEntity({
      topic: 'homeassistant/sensor/node1/flow/config',
      payload: JSON.stringify({
        object_id: 'flow',
        device: { identifiers: [MAC.toUpperCase()] },
        state_topic: 'boiler/flow',
      }),
      ts: Date.now(),
    });

    expect(result.ok).toBe(true);
    expect(result.deviceId).toBe('boiler');
    expect(api.listPendingIO.all().every((row) => row.device_id === 'boiler')).toBe(true);
  });
});
