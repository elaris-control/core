import { describe, it, expect } from 'vitest';
import devicesModule from '../../src/api/devices_routes.js';

const { initDevicesRoutes } = devicesModule;

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function callPatch(router, routePath, req = {}) {
  const layer = router.stack.find((l) => l.route && l.route.path === routePath && l.route.methods.patch);
  if (!layer) throw new Error(`PATCH ${routePath} not registered`);
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  const res = createRes();
  handler({ params: {}, body: {}, ...req }, res);
  return res;
}

describe('PATCH /api/devices/:id (display-only rename)', () => {
  const dbApi = {
    db: { prepare: () => ({ get: () => null }) },
    resolveDeviceId: (id) => id,
    setDeviceDisplayName: (id, name) => ({ ok: true, device_id: id, friendly_name: String(name).trim() }),
  };
  const access = {
    getDeviceSiteRef: () => ({ site_id: 1 }),
    canAccessSiteRef: () => true,
  };
  const router = initDevicesRoutes({
    dbApi,
    mqttApi: {},
    engine: {},
    access,
    requireEngineerAccess: (_q, _s, next) => next && next(),
  });

  it('updates friendly_name only', () => {
    const res = callPatch(router, '/:id', { params: { id: 'kc868_a16' }, body: { friendly_name: 'ÎœÎ·Ï‡Î±Î½Î¿ÏƒÏ„Î¬ÏƒÎ¹Î¿' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      device_id: 'kc868_a16',
      friendly_name: 'ÎœÎ·Ï‡Î±Î½Î¿ÏƒÏ„Î¬ÏƒÎ¹Î¿',
      display_only: true,
    });
  });

  it('rejects missing friendly_name with 400', () => {
    const res = callPatch(router, '/:id', { params: { id: 'kc868_a16' }, body: {} });
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ ok: false, error: 'missing_friendly_name' });
  });
});
