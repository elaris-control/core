import { describe, it, expect } from 'vitest';
import routesModule from '../../src/api/esphome/discovery_settings_routes.js';

const { mountDiscoverySettingsRoutes, normalizeDiscoveryFilter, parseBoolSetting } = routesModule;

function createApp() {
  const routes = [];
  return {
    routes,
    get(path, ...handlers) { routes.push({ method: 'GET', path, handlers }); },
    patch(path, ...handlers) { routes.push({ method: 'PATCH', path, handlers }); },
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

function route(app, method, path) {
  const row = app.routes.find((r) => r.method === method && r.path === path);
  if (!row) throw new Error(`missing ${method} ${path}`);
  return row.handlers[row.handlers.length - 1];
}

function fakeDb() {
  const map = new Map();
  return {
    map,
    getAppSetting(key, fallback = null) { return map.has(key) ? map.get(key) : fallback; },
    setAppSetting(key, value) { if (value == null) map.delete(key); else map.set(key, String(value)); },
  };
}

async function call(handler, req = {}) {
  const res = createRes();
  await handler({ query: {}, body: {}, params: {}, ...req }, res);
  return res;
}

describe('discovery settings API', () => {
  it('normalizes filter and boolean values', () => {
    expect(normalizeDiscoveryFilter(' kincony, , boiler ')).toBe('kincony, boiler');
    expect(normalizeDiscoveryFilter(['a', ' b '])).toBe('a, b');
    expect(normalizeDiscoveryFilter('')).toBe('');
    expect(normalizeDiscoveryFilter('x'.repeat(2001))).toBeNull();
    expect(parseBoolSetting('0', true)).toBe(false);
    expect(parseBoolSetting('off', true)).toBe(false);
    expect(parseBoolSetting(null, true)).toBe(true);
  });

  it('returns defaults and saves partial updates immediately', async () => {
    const app = createApp();
    const dbApi = fakeDb();
    mountDiscoverySettingsRoutes({ app, requireEngineerAccess: (_q, _s, next) => next && next(), dbApi });
    const get = route(app, 'GET', '/api/esphome/discovery-settings');
    const patch = route(app, 'PATCH', '/api/esphome/discovery-settings');

    const initial = await call(get);
    expect(initial.body).toEqual({ ok: true, ha_discovery_filter: '', esphome_autodiscover: true });

    const saved = await call(patch, { body: { ha_discovery_filter: 'kincony, boiler', esphome_autodiscover: false } });
    expect(saved.statusCode).toBe(200);
    expect(saved.body).toEqual({ ok: true, ha_discovery_filter: 'kincony, boiler', esphome_autodiscover: false });
    expect(dbApi.map.get('esphome_autodiscover')).toBe('0');

    // Empty filter deletes the setting (import-all default).
    const cleared = await call(patch, { body: { ha_discovery_filter: '' } });
    expect(cleared.body.ha_discovery_filter).toBe('');
    expect(dbApi.map.has('ha_discovery_filter')).toBe(false);
  });

  it('validates before writing and rejects empty/invalid updates', async () => {
    const app = createApp();
    const dbApi = fakeDb();
    mountDiscoverySettingsRoutes({ app, requireEngineerAccess: (_q, _s, next) => next && next(), dbApi });
    const patch = route(app, 'PATCH', '/api/esphome/discovery-settings');

    const tooLong = await call(patch, { body: { esphome_autodiscover: false, ha_discovery_filter: 'x'.repeat(501) } });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.body.error).toBe('filter_too_long');
    // No partial write: autodiscover was not stored.
    expect(dbApi.map.has('esphome_autodiscover')).toBe(false);

    const empty = await call(patch, { body: {} });
    expect(empty.statusCode).toBe(400);
    expect(empty.body.error).toBe('no_fields');
  });
});
