import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';

const { initDB } = dbModule;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-ha-identity-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  return api;
}

function coverPayload(identifier) {
  return JSON.stringify({
    object_id: 'blind1',
    device: { identifiers: [identifier], name: 'Living Blind' },
    command_topic: 'zigbee/blind1/set',
    state_topic: 'zigbee/blind1/state',
  });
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

describe('HA discovery identity resolution', () => {
  it('attaches facets to the existing card when the identifier is its MAC', () => {
    const api = openTempDb();

    // A card created by our own MQTT path, later enriched with a MAC.
    api.upsertEspHomeRegistry({ deviceId: 'boiler', createIfMissing: true, retained: false, status: 'online' });
    api.updateEspHomeIdentity('boiler', { mac_address: 'AA:BB:CC:DD:EE:FF' });

    const result = api.noteHaDiscoveryEntity({
      topic: 'homeassistant/cover/node1/blind1/config',
      payload: coverPayload('aa:bb:cc:dd:ee:ff'),
      ts: Date.now(),
    });

    expect(result.ok).toBe(true);
    expect(result.deviceId).toBe('boiler');
    expect(api.listPendingIO.all().every((row) => row.device_id === 'boiler')).toBe(true);

    const devices = api.db.prepare(`SELECT name FROM esphome_devices WHERE deleted_at IS NULL`).all().map((r) => r.name);
    expect(devices).toContain('boiler');
    expect(devices).not.toContain('aa:bb:cc:dd:ee:ff');
  });

  it('keeps the identifier as the device id when it is not a MAC', () => {
    const api = openTempDb();
    const result = api.noteHaDiscoveryEntity({
      topic: 'homeassistant/cover/node1/blind1/config',
      payload: coverPayload('esp-abc'),
      ts: Date.now(),
    });
    expect(result.deviceId).toBe('esp-abc');
  });

  it('respects the ha_discovery_filter allowlist', () => {
    const api = openTempDb();
    api.setAppSetting('ha_discovery_filter', 'kincony, boiler');

    const filtered = api.noteHaDiscoveryEntity({
      topic: 'homeassistant/cover/node1/blind1/config',
      payload: coverPayload('esp-abc'),
      ts: Date.now(),
    });
    expect(filtered).toMatchObject({ ok: false, reason: 'filtered' });
    expect(api.listPendingIO.all()).toHaveLength(0);

    const allowed = api.noteHaDiscoveryEntity({
      topic: 'homeassistant/cover/node1/blind1/config',
      payload: JSON.stringify({
        object_id: 'blind1',
        device: { identifiers: ['kincony-a16'] },
        command_topic: 'zigbee/blind1/set',
      }),
      ts: Date.now(),
    });
    expect(allowed.ok).toBe(true);
    expect(api.listPendingIO.all().length).toBeGreaterThan(0);
  });
});
