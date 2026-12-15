import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';

const { initDB } = dbModule;

// Real SQLite in a temp directory — no fake DB here. This is the safety net for
// the schema, the migrations and the pending → approved IO transition.
const tempDirs = [];
const openHandles = [];

function makeTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-db-'));
  tempDirs.push(dir);
  return path.join(dir, 'elaris.db');
}

function openDb(dbPath) {
  const api = initDB(dbPath);
  openHandles.push(api.db);
  return api;
}

function tableNames(api) {
  return api.db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`)
    .all()
    .map((row) => row.name);
}

function migrationNames(api) {
  return api.db
    .prepare(`SELECT name FROM schema_migrations ORDER BY name`)
    .all()
    .map((row) => row.name);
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

describe('initDB on a real SQLite file', () => {
  it('creates the schema, seeds the default site and records migrations', () => {
    const api = openDb(makeTempDbPath());

    const tables = tableNames(api);
    for (const expected of [
      'device_state',
      'devices',
      'events',
      'io',
      'pending_io',
      'sites',
      'device_site',
      'blocked_io',
      'app_settings',
      'zones',
      'module_instances',
      'module_mappings',
      'esphome_devices',
      'schema_migrations',
    ]) {
      expect(tables).toContain(expected);
    }

    expect(api.db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(api.db.pragma('journal_mode', { simple: true })).toBe('wal');

    const migrations = migrationNames(api);
    expect(migrations).toContain('core_indexes_v1');
    expect(migrations).toContain('module_instances_active_unique_v1');

    const defaultSite = api.getDefaultSite.get();
    expect(defaultSite).toMatchObject({ name: 'ELARIS Home' });
  });

  it('promotes a pending IO into io and clears the pending row', () => {
    const api = openDb(makeTempDbPath());
    const ts = Date.now();

    const noted = api.noteDeviceAndMaybePendingIO({
      deviceId: 'dev-temp-01',
      group: 'tele',
      key: 'temp_room',
      value: '19.5',
      ts,
    });
    expect(noted.ok).toBe(true);
    expect(noted.reason).toBe('pending_upserted');

    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      device_id: 'dev-temp-01',
      group_name: 'tele',
      key: 'temp_room',
      last_value: '19.5',
    });

    const approved = api.approvePending({
      pending_id: pending[0].id,
      name: 'Room Temp',
      type: 'AI',
      unit: '°C',
    });
    expect(approved.ok).toBe(true);

    expect(api.listPendingIO.all()).toHaveLength(0);
    const ios = api.listIOByDevice.all('dev-temp-01');
    expect(ios).toHaveLength(1);
    expect(ios[0]).toMatchObject({
      device_id: 'dev-temp-01',
      key: 'temp_room',
      group_name: 'tele',
      type: 'AI',
      name: 'Room Temp',
      unit: '°C',
    });
  });

  it('re-noting the same entity updates the pending row instead of duplicating it', () => {
    const api = openDb(makeTempDbPath());

    api.noteDeviceAndMaybePendingIO({
      deviceId: 'dev-temp-02',
      group: 'tele',
      key: 'temp_room',
      value: '19.5',
      ts: Date.now(),
    });
    api.noteDeviceAndMaybePendingIO({
      deviceId: 'dev-temp-02',
      group: 'tele',
      key: 'temp_room',
      value: '20.1',
      ts: Date.now() + 1000,
    });

    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(1);
    expect(pending[0].last_value).toBe('20.1');
  });

  it('persists approved IO, device state and app settings across a reopen', () => {
    const dbPath = makeTempDbPath();
    const first = openDb(dbPath);

    first.noteDeviceAndMaybePendingIO({
      deviceId: 'dev-temp-03',
      group: 'tele',
      key: 'relay_1',
      value: 'ON',
      ts: Date.now(),
    });
    const pending = first.listPendingIO.all();
    expect(pending).toHaveLength(1);
    first.approvePending({ pending_id: pending[0].id, name: 'Relay 1', type: 'DO' });

    first.upsertState.run({ device_id: 'dev-temp-03', key: 'relay_1', value: 'OFF', ts: 1000 });
    first.upsertState.run({ device_id: 'dev-temp-03', key: 'relay_1', value: 'ON', ts: 2000 });
    first.setAppSetting('mqtt_topic_root', 'elaris');

    const migrationsBefore = migrationNames(first);
    first.db.close();

    const second = openDb(dbPath);

    const ios = second.listIOByDevice.all('dev-temp-03');
    expect(ios).toHaveLength(1);
    expect(ios[0]).toMatchObject({ key: 'relay_1', name: 'Relay 1', type: 'DO' });
    expect(second.listPendingIO.all()).toHaveLength(0);

    // Last write wins — reopening must not resurrect the older value.
    expect(second.getDeviceState.all('dev-temp-03')).toEqual([
      { key: 'relay_1', value: 'ON', ts: 2000 },
    ]);

    expect(second.getAppSetting('mqtt_topic_root')).toBe('elaris');

    // Re-running initDB on an existing file must not replay migrations.
    expect(migrationNames(second)).toEqual(migrationsBefore);
    expect(second.getDefaultSite.get()).toMatchObject({ name: 'ELARIS Home' });
  });
});
