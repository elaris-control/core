import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';
import floorplanRoutesModule from '../../src/api/floorplan_routes.js';

const { initDB } = dbModule;
const { initFloorplanRoutes, MAX_LAYOUT_BYTES } = floorplanRoutesModule;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-floorplan-'));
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

function callRoute(router, method, routePath, req = {}) {
  const layer = router.stack.find((l) => l.route && l.route.path === routePath && l.route.methods[method.toLowerCase()]);
  if (!layer) throw new Error(`${method} ${routePath} not registered`);
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  const res = createRes();
  handler({ params: {}, body: {}, headers: {}, ...req }, res);
  return res;
}

function makeRouter(db, { canAccess = true } = {}) {
  return initFloorplanRoutes({
    db,
    access: {
      getSiteRef: (id) => ({ site_id: Number(id), is_private: 0 }),
      canAccessSiteRef: () => canAccess,
    },
    requireLogin: (_req, _res, next) => next && next(),
    requireEngineerAccess: (_req, _res, next) => next && next(),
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

describe('Floor Plan API', () => {
  it('returns an empty v2 layout by default and persists multi-floor markers and shapes', () => {
    const api = openTempDb();
    const router = makeRouter(api.db);

    const empty = callRoute(router, 'GET', '/:site_id', { params: { site_id: '1' } });
    expect(empty.statusCode).toBe(200);
    expect(empty.body.layout).toEqual({
      version: 2,
      floors: [{ id: 'floor-1', name: 'Floor Plan', background: null, bg_fit: 'stretch', markers: [], shapes: [], scenes: [] }],
    });

    const saved = callRoute(router, 'PUT', '/:site_id', {
      params: { site_id: '1' },
      body: {
        layout: {
          version: 2,
          floors: [
            {
              id: 'ground',
              name: 'Ground Floor',
              markers: [
                { io_id: 7, x: 0.25, y: 0.75, label: 'Kitchen light' },
                { io_id: 7, x: 0.2, y: 0.2 },
                { io_id: 'x', x: 0.1, y: 0.1 },
              ],
              shapes: [{ id: 'room-1', type: 'room', x: 0.1, y: 0.1, w: 0.4, h: 0.3, label: 'Kitchen', color: '#1d8cff' }],
            },
            { id: 'upper', name: 'First Floor', markers: [{ io_id: 8, x: 0.5, y: 0.5, label: null }], bg_fit: 'contain', scenes: [4, 4, 'bad', 9] },
          ],
        },
      },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.layout.floors).toHaveLength(2);
    expect(saved.body.layout.floors[0].markers).toEqual([{ io_id: 7, x: 0.25, y: 0.75, label: 'Kitchen light' }]);
    expect(saved.body.layout.floors[0].shapes).toHaveLength(1);
    expect(saved.body.layout.floors[1].markers).toHaveLength(1);
    expect(saved.body.layout.floors[1].bg_fit).toBe('contain');
    expect(saved.body.layout.floors[1].scenes).toEqual([4, 9]);

    const reloaded = callRoute(router, 'GET', '/:site_id', { params: { site_id: '1' } });
    expect(reloaded.body.layout.floors[0].name).toBe('Ground Floor');
    expect(reloaded.body.layout.floors[1].name).toBe('First Floor');
    expect(reloaded.body.layout.floors[0].markers).toHaveLength(1);
  });

  it('migrates a stored v1 layout on read', () => {
    const api = openTempDb();
    const legacy = { version: 1, title: 'Old Floor', background: null, markers: [{ io_id: 3, x: 0.4, y: 0.6, label: 'Lamp' }] };
    api.db.prepare('INSERT INTO app_settings(key, value, updated_ts) VALUES(?, ?, ?)').run('floorplan:1', JSON.stringify(legacy), Date.now());
    const router = makeRouter(api.db);
    const res = callRoute(router, 'GET', '/:site_id', { params: { site_id: '1' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.layout.version).toBe(2);
    expect(res.body.layout.floors[0].name).toBe('Old Floor');
    expect(res.body.layout.floors[0].markers).toEqual([{ io_id: 3, x: 0.4, y: 0.6, label: 'Lamp' }]);
  });

  it('rejects forbidden sites and oversized layouts', () => {
    const api = openTempDb();
    const forbidden = makeRouter(api.db, { canAccess: false });
    const res403 = callRoute(forbidden, 'GET', '/:site_id', { params: { site_id: '1' } });
    expect(res403.statusCode).toBe(403);

    const router = makeRouter(api.db);
    const bg = 'data:image/png;base64,' + 'A'.repeat(230 * 1024);
    const floors = Array.from({ length: 4 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, background: bg }));
    expect(MAX_LAYOUT_BYTES).toBeLessThan(floors.length * bg.length);
    const res413 = callRoute(router, 'PUT', '/:site_id', {
      params: { site_id: '1' },
      body: { layout: { floors } },
    });
    expect(res413.statusCode).toBe(413);
    expect(res413.body.error).toBe('layout_too_large');
  });
});
