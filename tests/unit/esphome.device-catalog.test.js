import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import catalog from '../../src/esphome/device_catalog.js';
import probeRoutes from '../../src/api/esphome/probe_routes.js';

const {
  parseDeviceTree,
  listEspHomeDevices,
  searchDevices,
  resetCatalogCache,
} = catalog;
const { mountProbeRoutes } = probeRoutes;

const TREE = [
  { path: 'src/docs/devices', type: 'tree' },
  { path: 'src/docs/devices/ADS-WSM-1A', type: 'tree' },
  { path: 'src/docs/devices/ADS-WSM-1A/index.md', type: 'blob' },
  { path: 'src/docs/devices/ADS-WSM-1A/board.jpg', type: 'blob' },
  { path: 'src/docs/devices/ADS-WSM-1A/ADS-WSM-1A.yaml', type: 'blob' },
  { path: 'src/docs/devices/KinCony-A16', type: 'tree' },
  { path: 'src/docs/devices/KinCony-A16/index.md', type: 'blob' },
  { path: 'src/docs/devices/no-files', type: 'tree' },
  { path: 'src/docs/other/ignored', type: 'tree' },
  { path: 'README.md', type: 'blob' },
];

describe('parseDeviceTree', () => {
  it('lists device folders, detects YAML and sorts by title', () => {
    const devices = parseDeviceTree(TREE);
    expect(devices.map((d) => d.name)).toEqual(['ADS-WSM-1A', 'KinCony-A16', 'no-files']);

    const ads = devices[0];
    expect(ads).toMatchObject({ yamlFile: 'ADS-WSM-1A.yaml', hasIndex: true });
    expect(ads.pageUrl).toBe('https://devices.esphome.io/devices/ADS-WSM-1A');
    expect(ads.repoUrl).toContain('/src/docs/devices/ADS-WSM-1A');
    expect(devices[1]).toMatchObject({ yamlFile: null, hasIndex: true });
  });

  it('returns an empty list for junk input', () => {
    expect(parseDeviceTree(null)).toEqual([]);
    expect(parseDeviceTree([{ path: 'src/docs/devices' }])).toEqual([]);
  });
});

describe('searchDevices', () => {
  const devices = [
    { name: 'KinCony-A16', title: 'KinCony A16' },
    { name: 'Sonoff-Basic', title: 'Sonoff Basic' },
    { name: 'Sonoff-TH', title: 'Sonoff TH' },
  ];

  it('filters case-insensitively and paginates', () => {
    const result = searchDevices(devices, { q: 'sonoff', limit: 1, offset: 1 });
    expect(result.count).toBe(2);
    expect(result.devices).toHaveLength(1);
    expect(result.devices[0].name).toBe('Sonoff-TH');
  });

  it('caps the page size', () => {
    const result = searchDevices(devices, { limit: 5000 });
    expect(result.limit).toBe(200);
    expect(result.count).toBe(3);
  });
});

describe('listEspHomeDevices', () => {
  beforeEach(() => resetCatalogCache());

  function makeCachePath() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-catalog-'));
    return path.join(dir, 'device_catalog.json');
  }

  it('fetches the tree once, parses it and writes a disk cache', async () => {
    const cachePath = makeCachePath();
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ tree: TREE }) };
    };

    const first = await listEspHomeDevices({ cachePath, fetchImpl });
    expect(first).toMatchObject({ ok: true, count: 3, source: 'esphome-devices' });
    expect(fs.existsSync(cachePath)).toBe(true);

    const second = await listEspHomeDevices({ cachePath, fetchImpl });
    expect(second.ok).toBe(true);
    expect(second.cached).toBe(true);
    expect(calls).toBe(1);
  });

  it('falls back to the disk cache when GitHub is unreachable', async () => {
    const cachePath = makeCachePath();
    fs.writeFileSync(cachePath, JSON.stringify({ ts: 1, devices: [{ name: 'Cached-01', title: 'Cached 01' }] }));

    const result = await listEspHomeDevices({
      cachePath,
      fetchImpl: async () => { throw new Error('offline'); },
    });

    expect(result).toMatchObject({ ok: true, count: 1, stale: true });
    expect(result.devices[0].name).toBe('Cached-01');
  });

  it('reports catalog_unreachable when there is no cache', async () => {
    const result = await listEspHomeDevices({
      cachePath: null,
      fetchImpl: async () => { throw new Error('offline'); },
    });
    expect(result).toMatchObject({ ok: false, error: 'catalog_unreachable' });
  });

  it('reports a bad HTTP status', async () => {
    const result = await listEspHomeDevices({
      cachePath: null,
      fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }),
    });
    expect(result).toMatchObject({ ok: false, error: 'catalog_unreachable' });
    expect(result.detail).toContain('403');
  });
});

function createApp() {
  const routes = [];
  return {
    routes,
    get(path, ...handlers) { routes.push({ method: 'GET', path, handlers }); },
    post(path, ...handlers) { routes.push({ method: 'POST', path, handlers }); },
  };
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function findHandler(app, routePath) {
  const row = app.routes.find((r) => r.method === 'GET' && r.path === routePath);
  if (!row) throw new Error(`route not found: ${routePath}`);
  return row.handlers[row.handlers.length - 1];
}

describe('GET /api/esphome/device-catalog', () => {
  it('filters and paginates the catalog', async () => {
    const app = createApp();
    mountProbeRoutes({
      app,
      dataDir: '/data',
      requireEngineerAccess: (_q, _s, next) => next && next(),
      listDevicesFn: async () => ({
        ok: true,
        source: 'esphome-devices',
        count: 2,
        devices: [
          { name: 'Sonoff-Basic', title: 'Sonoff Basic' },
          { name: 'Sonoff-TH', title: 'Sonoff TH' },
        ],
      }),
    });

    const res = createRes();
    await findHandler(app, '/api/esphome/device-catalog')({ query: { q: 'th' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, count: 1 });
    expect(res.body.devices[0].name).toBe('Sonoff-TH');
  });

  it('returns 503 when the catalog is unreachable and uncached', async () => {
    const app = createApp();
    mountProbeRoutes({
      app,
      dataDir: '/data',
      requireEngineerAccess: (_q, _s, next) => next && next(),
      listDevicesFn: async () => ({ ok: false, error: 'catalog_unreachable' }),
    });

    const res = createRes();
    await findHandler(app, '/api/esphome/device-catalog')({ query: {} }, res);
    expect(res.statusCode).toBe(503);
  });
});
