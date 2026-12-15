import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';

const { initDB } = dbModule;
const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-display-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  return api;
}

afterEach(() => {
  while (openHandles.length) {
    const h = openHandles.pop();
    try { if (h.open) h.close(); } catch {}
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('display-only device rename', () => {
  it('changes friendly_name without touching device_id, topic root or IO routing', () => {
    const api = openTempDb();
    const ts = Date.now();
    api.upsertEspHomeRegistry({ deviceId: 'kc868_a16', createIfMissing: true, status: 'online' });
    api.db.prepare(`UPDATE esphome_devices SET mqtt_topic_root=?, friendly_name=? WHERE name=?`)
      .run('elaris/kc868_a16', 'kc868_a16', 'kc868_a16');
    api.db.prepare(`
      INSERT INTO io (device_id, key, group_name, type, name, created_ts, command_topic, state_topic)
      VALUES (?,?,?,?,?,?,?,?)
    `).run('kc868_a16', 'relay_1', 'state', 'relay', 'Relay 1', ts, 'kc868_a16/switch/relay_1/command', 'kc868_a16/switch/relay_1/state');

    const out = api.setDeviceDisplayName('kc868_a16', 'ÎœÎ·Ï‡Î±Î½Î¿ÏƒÏ„Î¬ÏƒÎ¹Î¿');
    expect(out).toEqual({ ok: true, device_id: 'kc868_a16', friendly_name: 'ÎœÎ·Ï‡Î±Î½Î¿ÏƒÏ„Î¬ÏƒÎ¹Î¿' });

    const dev = api.db.prepare(`SELECT name, friendly_name, mqtt_topic_root FROM esphome_devices WHERE name=?`).get('kc868_a16');
    expect(dev).toEqual({ name: 'kc868_a16', friendly_name: 'ÎœÎ·Ï‡Î±Î½Î¿ÏƒÏ„Î¬ÏƒÎ¹Î¿', mqtt_topic_root: 'elaris/kc868_a16' });

    const io = api.db.prepare(`SELECT device_id, key, command_topic, state_topic FROM io WHERE device_id=? AND key=?`).get('kc868_a16', 'relay_1');
    expect(io).toEqual({
      device_id: 'kc868_a16',
      key: 'relay_1',
      command_topic: 'kc868_a16/switch/relay_1/command',
      state_topic: 'kc868_a16/switch/relay_1/state',
    });

    // Empty label falls back to the technical name.
    const cleared = api.setDeviceDisplayName('kc868_a16', '   ');
    expect(cleared).toEqual({ ok: true, device_id: 'kc868_a16', friendly_name: 'kc868_a16' });
  });

  it('returns device_not_found for unknown devices', () => {
    const api = openTempDb();
    expect(api.setDeviceDisplayName('nope', 'X')).toEqual({ ok: false, error: 'device_not_found' });
  });
});
