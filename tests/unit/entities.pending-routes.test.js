import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';
import entitiesModule from '../../src/api/entities_routes.js';

const { initDB } = dbModule;
const { initEntitiesRoutes } = entitiesModule;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-pending-routes-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  return api;
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

// Call the last handler of a registered GET route (skips the auth middleware).
function callGet(router, routePath, req = {}) {
  const layer = router.stack.find((l) => l.route && l.route.path === routePath && l.route.methods.get);
  if (!layer) throw new Error(`GET ${routePath} not registered`);
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  const res = createRes();
  handler({ query: {}, params: {}, body: {}, headers: {}, ...req }, res);
  return res;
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

describe('GET /pending-io is read-only', () => {
  it('keeps IO rows of a device that has no esphome_devices row (config restore)', () => {
    const api = openTempDb();
    const ts = Date.now();
    api.db.prepare(`INSERT INTO io (device_id, key, group_name, type, name, created_ts) VALUES (?,?,?,?,?,?)`)
      .run('restored-dev', 'relay_1', 'state', 'relay', 'Relay 1', ts);
    api.db.prepare(`INSERT INTO pending_io (device_id, key, group_name, first_seen, last_seen) VALUES (?,?,?,?,?)`)
      .run('restored-dev', 'di_1', 'tele', ts, ts);

    const router = initEntitiesRoutes({ dbApi: api, requireEngineerAccess: (_q, _s, next) => next && next() });
    const res = callGet(router, '/pending-io');

    expect(res.statusCode).toBe(200);
    expect(api.db.prepare(`SELECT COUNT(*) AS c FROM io WHERE device_id=?`).get('restored-dev').c).toBe(1);
    expect(api.db.prepare(`SELECT COUNT(*) AS c FROM pending_io WHERE device_id=?`).get('restored-dev').c).toBe(1);
  });

  it('keeps HA discovery metadata across a pending list load', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({
      topic: 'homeassistant/cover/node1/blind1/config',
      payload: JSON.stringify({
        object_id: 'blind1',
        device: { identifiers: ['esp-blind'] },
        command_topic: 'zigbee/blind1/set',
        state_topic: 'zigbee/blind1/state',
      }),
      ts: Date.now(),
    });

    const router = initEntitiesRoutes({ dbApi: api, requireEngineerAccess: (_q, _s, next) => next && next() });
    callGet(router, '/pending-io');

    const openRow = api.db.prepare(`SELECT * FROM pending_io WHERE key='blind1_open'`).get();
    expect(openRow).toBeTruthy();
    expect(openRow.command_topic).toBe('zigbee/blind1/set');
    expect(openRow.ha_discovery_topic).toBe('homeassistant/cover/node1/blind1/config');
    expect(JSON.parse(openRow.ha_config)._elaris.role).toBe('open');
  });

  it('exposes friendly device names on pending rows and approved entities', () => {
    const api = openTempDb();
    api.upsertEspHomeRegistry({ deviceId: 'esp-x', friendlyName: 'Boiler Room', createIfMissing: true, status: 'online' });
    api.noteDeviceAndMaybePendingIO({ deviceId: 'esp-x', group: 'tele', key: 'temp', value: '21', ts: Date.now(), retained: false });

    const router = initEntitiesRoutes({ dbApi: api, requireEngineerAccess: (_q, _s, next) => next && next() });
    const pendingRes = callGet(router, '/pending-io');
    expect(pendingRes.body.pending.find((row) => row.key === 'temp')).toMatchObject({
      device_id: 'esp-x',
      device_friendly_name: 'Boiler Room',
    });

    const pendingId = api.listPendingIO.all()[0].id;
    api.approvePending({ pending_id: pendingId, name: 'Temp', type: 'sensor' });
    const entRes = callGet(router, '/entities');
    expect(entRes.body.entities.find((row) => row.key === 'temp')).toMatchObject({
      device_id: 'esp-x',
      device_friendly_name: 'Boiler Room',
    });
  });

  it('suggests the discovery IO type for the approve UI', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({
      topic: 'homeassistant/climate/node1/hvac/config',
      payload: JSON.stringify({
        object_id: 'hvac',
        device: { identifiers: ['esp-hvac'] },
        current_temperature_topic: 'hvac/temp',
        temperature_command_topic: 'hvac/temp/set',
        mode_command_topic: 'hvac/mode/set',
        modes: ['off', 'heat'],
      }),
      ts: Date.now(),
    });

    const router = initEntitiesRoutes({ dbApi: api, requireEngineerAccess: (_q, _s, next) => next && next() });
    const res = callGet(router, '/pending-io');
    const byKey = Object.fromEntries(res.body.pending.map((row) => [row.key, row]));

    expect(byKey.hvac.suggested_type).toBe('sensor');
    expect(byKey.hvac_setpoint.suggested_type).toBe('ao');
    expect(byKey.hvac_mode_heat.suggested_type).toBe('relay');
  });

  it('suggests standard ESPHome component types and ignores device status meta', () => {
    const api = openTempDb();
    api.upsertEspHomeRegistry({ deviceId: 'std-dev', createIfMissing: true, status: 'online' });
    const ts = Date.now();
    api.noteDeviceAndMaybePendingIO({ deviceId: 'std-dev', group: 'tele', key: 'exp3_in1', value: 'OFF', ts, retained: false, component: 'binary_sensor' });
    api.noteDeviceAndMaybePendingIO({ deviceId: 'std-dev', group: 'state', key: 'exp3_out1', value: 'OFF', ts, retained: false, component: 'switch' });
    api.noteDeviceAndMaybePendingIO({ deviceId: 'std-dev', group: 'state', key: 'setpoint', value: '21', ts, retained: false, component: 'number' });
    api.noteDeviceAndMaybePendingIO({ deviceId: 'std-dev', group: 'tele', key: 'temp', value: '21.5', ts, retained: false, component: 'sensor' });

    // Legacy meta-status pending rows created by older builds are cleaned on status.
    api.db.prepare(`INSERT INTO pending_io (device_id, key, group_name, first_seen, last_seen) VALUES (?,?,?,?,?)`)
      .run('std-dev', 'status', 'tele', ts, ts);
    const meta = api.noteDeviceAndMaybePendingIO({ deviceId: 'std-dev', group: 'meta', key: 'status', value: 'online', ts, retained: false });

    expect(meta.ok).toBe(false);
    expect(meta.reason).toBe('meta_topic_ignored');

    const router = initEntitiesRoutes({ dbApi: api, requireEngineerAccess: (_q, _s, next) => next && next() });
    const res = callGet(router, '/pending-io');
    const byKey = Object.fromEntries(res.body.pending.map((row) => [row.key, row]));
    expect(byKey.exp3_in1.suggested_type).toBe('di');
    expect(byKey.exp3_out1.suggested_type).toBe('relay');
    expect(byKey.setpoint.suggested_type).toBe('ao');
    expect(byKey.temp.suggested_type).toBe('sensor');
    expect(byKey.status).toBeUndefined();
  });
});
