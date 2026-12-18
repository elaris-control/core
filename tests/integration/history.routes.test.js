import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';
import ioRoutesModule from '../../src/api/io_routes.js';

const { initDB } = dbModule;
const { initIoRoutes, initHistoryRoutes } = ioRoutesModule;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-history-'));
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

function callHistory(router, ioId, hours) {
  const layer = router.stack.find((l) => l.route && l.route.path === '/:io_id/history' && l.route.methods.get);
  if (!layer) throw new Error('GET /:io_id/history not registered');
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  const res = createRes();
  handler({ params: { io_id: String(ioId) }, query: { hours: String(hours) }, headers: {} }, res);
  return res;
}

function insertIo(api, row) {
  const ts = Date.now();
  const info = api.db.prepare(`
    INSERT INTO io(device_id, key, group_name, type, name, created_ts, enabled)
    VALUES(?, ?, ?, ?, ?, ?, 1)
  `).run(row.device_id, row.key, row.group_name, row.type, row.name, ts);
  return Number(info.lastInsertRowid);
}

function insertEvent(api, deviceId, topic, payload, ts) {
  api.db.prepare(`INSERT INTO events(device_id, topic, payload, ts) VALUES(?,?,?,?)`).run(deviceId, topic, payload, ts);
}

function insertRollup(api, ioId, bucketStart, bucketSize, avg, last, count = 2) {
  api.db.prepare(`
    INSERT INTO io_history_rollups(io_id, bucket_start_ts, bucket_size, min_value, max_value, avg_value, last_value, sample_count, created_ts)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(ioId, bucketStart, bucketSize, avg, last, avg, last, count, Date.now());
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

describe('GET /api/io/:id/history', () => {
  function makeRouter(api) {
    return initIoRoutes({
      db: api.db,
      engine: {},
      access: {
        getIoSiteRef: () => ({ site: 1 }),
        canAccessSiteRef: () => true,
      },
      requireLogin: (_req, _res, next) => next && next(),
      requireEngineerAccess: (_req, _res, next) => next && next(),
    });
  }

  it('returns real numeric values for telemetry sensors and uses rollups', () => {
    const api = openTempDb();
    const ioId = insertIo(api, { device_id: 'dev-1', key: 'ht_1', group_name: 'tele', type: 'sensor', name: 'HT_1' });
    const now = Date.now();
    insertEvent(api, 'dev-1', 'elaris/dev-1/tele/ht_1', '21.5', now - 2500);
    insertEvent(api, 'dev-1', 'elaris/dev-1/tele/ht_1', '22.5', now - 1500);
    insertRollup(api, ioId, now - 60000, '5m', 21.4, 21.5);
    insertRollup(api, ioId, now - 2 * 3600000, '1h', 20.5, 20.9);
    insertRollup(api, ioId, now - 2 * 86400000, '1d', 19.5, 19.9);
    const router = makeRouter(api);

    const raw = callHistory(router, ioId, 1);
    expect(raw.statusCode).toBe(200);
    expect(raw.body.source).toBe('raw');
    expect(raw.body.points.map((p) => p.v)).toEqual([21.5, 22.5]);

    const fiveMin = callHistory(router, ioId, 24);
    expect(fiveMin.body.source).toBe('rollup_5m');
    expect(fiveMin.body.points.map((p) => p.v)).toEqual([21.4]);

    const hourly = callHistory(router, ioId, 168);
    expect(hourly.body.source).toBe('rollup_1h');
    expect(hourly.body.points.map((p) => p.v)).toEqual([20.5]);

    const daily = callHistory(router, ioId, 2160);
    expect(daily.body.source).toBe('rollup_1d');
    expect(daily.body.points.map((p) => p.v)).toEqual([19.5]);
  });

  it('includes ha_config in the site IO list for Floor Plan facet detection', () => {
    const api = openTempDb();
    api.db.prepare('INSERT INTO sites(name, is_private, created_ts) VALUES(?, 0, ?)').run('Test Site', Date.now());
    const siteId = api.db.prepare('SELECT id FROM sites LIMIT 1').get().id;
    api.db.prepare('INSERT INTO device_site(device_id, site_id, assigned_ts) VALUES(?, ?, ?)').run('dev-1', siteId, Date.now());
    const info = api.db.prepare(`
      INSERT INTO io(device_id, key, group_name, type, name, created_ts, enabled, ha_config)
      VALUES(?, ?, ?, ?, ?, ?, 1, ?)
    `).run('dev-1', 'blind1', 'state', 'di', 'Blind', Date.now(), JSON.stringify({ _elaris: { component: 'cover', role: 'state' } }));
    expect(info.lastInsertRowid).toBeTruthy();
    const router = initHistoryRoutes({
      db: api.db,
      access: {
        getSiteRef: (id) => ({ site_id: Number(id) }),
        canAccessSiteRef: () => true,
      },
      requireLogin: (_req, _res, next) => next && next(),
    });
    const layer = router.stack.find((l) => l.route && l.route.path === '/site/:site_id' && l.route.methods.get);
    const res = createRes();
    layer.route.stack[layer.route.stack.length - 1].handle({ params: { site_id: String(siteId) }, headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.ios).toHaveLength(1);
    expect(JSON.parse(res.body.ios[0].ha_config)._elaris.component).toBe('cover');
  });

  it('keeps relay/DI history binary and skips numeric rollups', () => {
    const api = openTempDb();
    const ioId = insertIo(api, { device_id: 'dev-1', key: 'relay_1', group_name: 'state', type: 'relay', name: 'Relay 1' });
    const now = Date.now();
    insertEvent(api, 'dev-1', 'elaris/dev-1/state/relay_1', 'ON', now - 2500);
    insertEvent(api, 'dev-1', 'elaris/dev-1/state/relay_1', 'OFF', now - 1500);
    insertRollup(api, ioId, now - 60000, '5m', 0.5, 0.5, 4);
    const router = makeRouter(api);

    const res = callHistory(router, ioId, 24);
    expect(res.body.source).toBe('raw');
    expect(res.body.points.map((p) => p.v)).toEqual([1, 0]);
  });
});
