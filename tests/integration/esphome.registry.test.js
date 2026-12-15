import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';

const { initDB } = dbModule;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-esphome-registry-'));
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

describe('ESPHome registry on first contact', () => {
  it('creates a "seen" device row from a retained config replay', () => {
    const api = openTempDb();

    api.noteDeviceConfig({
      deviceId: 'boiler-01',
      config: {
        name: 'boiler-01',
        entities: [{ key: 'relay_1', type: 'relay', name: 'Relay 1' }],
      },
      ts: Date.now(),
      retained: true,
    });

    const row = api.db.prepare(`SELECT name, status, last_seen_at FROM esphome_devices WHERE name=?`).get('boiler-01');
    expect(row).toBeTruthy();
    expect(row.status).toBe('seen');
    expect(row.last_seen_at).toBeNull();

    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ device_id: 'boiler-01', key: 'relay_1' });
  });

  it('does not duplicate the device row on a second replay', () => {
    const api = openTempDb();
    const config = { name: 'boiler-02', entities: [{ key: 'relay_1', type: 'relay' }] };

    api.noteDeviceConfig({ deviceId: 'boiler-02', config, ts: Date.now(), retained: true });
    api.noteDeviceConfig({ deviceId: 'boiler-02', config, ts: Date.now() + 1000, retained: true });

    const rows = api.db.prepare(`SELECT id FROM esphome_devices WHERE name=?`).all('boiler-02');
    expect(rows).toHaveLength(1);
  });

  it('marks the device online from a live (non-retained) config', () => {
    const api = openTempDb();
    api.noteDeviceConfig({
      deviceId: 'boiler-03',
      config: { name: 'boiler-03', entities: [{ key: 'relay_1', type: 'relay' }] },
      ts: Date.now(),
      retained: false,
    });

    const row = api.db.prepare(`SELECT status, last_seen_at FROM esphome_devices WHERE name=?`).get('boiler-03');
    expect(row.status).toBe('online');
    expect(row.last_seen_at).toBeTruthy();
  });

  it('still does not revive a device the engineer deleted', () => {
    const api = openTempDb();
    api.noteDeviceConfig({
      deviceId: 'boiler-04',
      config: { name: 'boiler-04', entities: [{ key: 'relay_1', type: 'relay' }] },
      ts: Date.now(),
      retained: false,
    });
    api.db.prepare(`UPDATE esphome_devices SET deleted_at=? WHERE name=?`).run(new Date().toISOString(), 'boiler-04');

    api.noteDeviceConfig({
      deviceId: 'boiler-04',
      config: { name: 'boiler-04', entities: [{ key: 'relay_1', type: 'relay' }] },
      ts: Date.now(),
      retained: true,
    });

    const row = api.db.prepare(`SELECT deleted_at FROM esphome_devices WHERE name=?`).get('boiler-04');
    expect(row.deleted_at).toBeTruthy();
  });

  it('does not mark a third-party ESPHome device as ELARIS-managed', () => {
    const api = openTempDb();

    // What the standard-topic discovery path does.
    api.upsertEspHomeRegistry({ deviceId: 'third-party', createIfMissing: true, topicRoot: null, retained: true, status: 'seen' });
    api.touchEspHomeRegistry('third-party', { status: 'online' });

    const row = api.db.prepare(`SELECT name, mqtt_topic_root, status FROM esphome_devices WHERE name=?`).get('third-party');
    expect(row.mqtt_topic_root).toBeNull();
    expect(row.status).toBe('online');

    // No mqtt_topic_root means the pipeline does not skip pending discovery.
    const noted = api.noteDeviceAndMaybePendingIO({
      deviceId: 'third-party', group: 'tele', key: 'temp', value: '21', ts: Date.now(), retained: false,
    });
    expect(noted.ok).toBe(true);
    expect(api.listPendingIO.all().map((r) => r.key)).toContain('temp');
  });

  it('keeps the ELARIS topic root for devices driven by our own firmware', () => {
    const api = openTempDb();
    api.noteDeviceConfig({
      deviceId: 'boiler-05',
      config: { name: 'boiler-05', entities: [{ key: 'relay_1', type: 'relay' }] },
      ts: Date.now(),
      retained: true,
    });
    const row = api.db.prepare(`SELECT mqtt_topic_root FROM esphome_devices WHERE name=?`).get('boiler-05');
    expect(row.mqtt_topic_root).toBe('elaris/boiler-05');
  });
});
