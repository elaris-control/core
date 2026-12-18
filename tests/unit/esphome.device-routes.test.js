import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import deviceRoutesModule from '../../src/api/esphome/device_routes.js';

const { mountDeviceRoutes } = deviceRoutesModule;

function createApp() {
  const routes = [];
  return {
    routes,
    get(path, ...handlers) { routes.push({ method: 'GET', path, handlers }); },
    post(path, ...handlers) { routes.push({ method: 'POST', path, handlers }); },
    patch(path, ...handlers) { routes.push({ method: 'PATCH', path, handlers }); },
    delete(path, ...handlers) { routes.push({ method: 'DELETE', path, handlers }); },
  };
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    contentType: null,
    sentText: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    type(value) { this.contentType = value; return this; },
    send(text) { this.sentText = text; return this; },
  };
}

function findRoute(app, method, routePath) {
  const row = app.routes.find((r) => r.method === method && r.path === routePath);
  if (!row) throw new Error(`route not found: ${method} ${routePath}`);
  return row.handlers[row.handlers.length - 1];
}

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-esphome-device-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('ESPHome device routes', () => {
  it('returns empty devices list when DB is unavailable', () => {
    const app = createApp();
    mountDeviceRoutes({
      app,
      db: null,
      cfgDir: makeTempDir(),
      requireEngineerAccess: (_req, _res, next) => next && next(),
      access: null,
      stmts: { getDevicesByName: null },
    });

    const handler = findRoute(app, 'GET', '/api/esphome/devices');
    const res = createRes();
    handler({}, res);

    expect(res.body).toEqual({ devices: [] });
  });

  it('reads saved YAML by device name', () => {
    const cfgDir = makeTempDir();
    fs.writeFileSync(path.join(cfgDir, 'test_node.yaml'), 'esphome:\n  name: test_node\n', 'utf8');
    const app = createApp();
    mountDeviceRoutes({
      app,
      db: null,
      cfgDir,
      requireEngineerAccess: (_req, _res, next) => next && next(),
      access: null,
      stmts: { getDevicesByName: null },
    });

    const handler = findRoute(app, 'GET', '/api/esphome/yaml/:name');
    const res = createRes();
    handler({ params: { name: 'test_node' } }, res);

    expect(res.contentType).toBe('text/plain');
    expect(res.sentText).toContain('name: test_node');
  });

  it('saves and lists redacted config snapshots', () => {
    const cfgDir = makeTempDir();
    const app = createApp();
    mountDeviceRoutes({
      app,
      db: null,
      cfgDir,
      requireEngineerAccess: (_req, _res, next) => next && next(),
      access: null,
      stmts: { getDevicesByName: null },
    });

    const saveHandler = findRoute(app, 'POST', '/api/esphome/configs');
    const listHandler = findRoute(app, 'GET', '/api/esphome/configs');

    const saveRes = createRes();
    saveHandler({ body: { device_name: 'test_node', wifi_pass: 'secret', mqtt_host: '192.168.1.2' } }, saveRes);
    expect(saveRes.body).toEqual({ ok: true });

    const listRes = createRes();
    listHandler({}, listRes);
    expect(listRes.body.configs).toHaveLength(1);
    expect(listRes.body.configs[0]).toEqual(expect.objectContaining({ device_name: 'test_node', mqtt_host: '192.168.1.2' }));
  });

  it('deletes a device with approved IO, module mappings and scenes', async () => {
    const cfgDir = makeTempDir();
    fs.writeFileSync(path.join(cfgDir, 'test_node.yaml'), 'esphome:\n  name: test_node\n', 'utf8');
    const db = new Database(':memory:');
    db.exec(`
      CREATE TABLE esphome_devices (id INTEGER PRIMARY KEY, site_id INTEGER, name TEXT, mqtt_topic_root TEXT, ip_address TEXT, hostname TEXT);
      CREATE TABLE esphome_install_jobs (id INTEGER PRIMARY KEY, esphome_device_id INTEGER);
      CREATE TABLE esphome_generated_configs (id INTEGER PRIMARY KEY, esphome_device_id INTEGER);
      CREATE TABLE esphome_device_overrides (id INTEGER PRIMARY KEY, esphome_device_id INTEGER);
      CREATE TABLE pending_io (id INTEGER PRIMARY KEY, device_id TEXT, key TEXT, group_name TEXT);
      CREATE TABLE blocked_io (id INTEGER PRIMARY KEY, device_id TEXT, group_name TEXT, key TEXT);
      CREATE TABLE device_state (device_id TEXT, key TEXT);
      CREATE TABLE device_site (device_id TEXT, site_id INTEGER);
      CREATE TABLE io (id INTEGER PRIMARY KEY, device_id TEXT, key TEXT);
      CREATE TABLE events (id INTEGER PRIMARY KEY, device_id TEXT, topic TEXT);
      CREATE TABLE module_mappings (io_id INTEGER, module_id TEXT);
      CREATE TABLE io_runtime_overrides (io_id INTEGER, value TEXT);
      CREATE TABLE scenes (id INTEGER PRIMARY KEY, actions_json TEXT);
    `);
    db.prepare('INSERT INTO esphome_devices (id, site_id, name, mqtt_topic_root) VALUES (?, ?, ?, ?)').run(80, 1, 'test_node', 'elaris/test_node');
    db.prepare('INSERT INTO io (id, device_id, key) VALUES (?, ?, ?)').run(10, 'test_node', 'relay_1');
    db.prepare('INSERT INTO module_mappings (io_id, module_id) VALUES (?, ?)').run(10, 'lighting');
    db.prepare('INSERT INTO scenes (id, actions_json) VALUES (?, ?)').run(1, JSON.stringify([{ type: 'send_command', io_id: 10 }]));
    db.prepare('INSERT INTO pending_io (device_id, key, group_name) VALUES (?, ?, ?)').run('test_node', 'relay_2', 'state');
    db.prepare('INSERT INTO device_state (device_id, key) VALUES (?, ?)').run('test_node', 'state.relay_1');

    const app = createApp();
    mountDeviceRoutes({
      app,
      db,
      cfgDir,
      mqttApi: null,
      nativeSessions: null,
      requireEngineerAccess: (_req, _res, next) => next && next(),
      access: null,
      stmts: { getDevicesByName: null },
    });

    const handler = findRoute(app, 'DELETE', '/api/esphome/devices/:id');
    const res = createRes();
    await handler({ params: { id: '80' } }, res);

    expect(res.body).toEqual(expect.objectContaining({ ok: true, removed: 1, purged: true }));
    expect(db.prepare('SELECT COUNT(*) AS n FROM esphome_devices').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM io').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM module_mappings').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pending_io').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM device_state').get().n).toBe(0);
    expect(JSON.parse(db.prepare('SELECT actions_json FROM scenes WHERE id=1').get().actions_json)[0].io_id).toBeNull();
    expect(fs.existsSync(path.join(cfgDir, 'test_node.yaml'))).toBe(false);
    db.close();
  });
});
