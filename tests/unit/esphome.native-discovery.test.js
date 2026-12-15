import { describe, it, expect } from 'vitest';
import discoveryModule from '../../src/esphome/native_discovery.js';
import routesModule from '../../src/api/esphome/native_discovery_routes.js';

const { parseDiscoveryOutput, discoverNativeHosts } = discoveryModule;
const { mountNativeDiscoveryRoutes } = routesModule;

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
function route(app, method, path) {
  const row = app.routes.find((r) => r.method === method && r.path === path);
  if (!row) throw new Error(`missing ${method} ${path}`);
  return row.handlers[row.handlers.length - 1];
}

describe('ESPHome native mDNS discovery', () => {
  it('parses zeroconf hosts and normalizes fields', () => {
    const out = parseDiscoveryOutput(JSON.stringify({
      hosts: [{
        name: 'kc868-a16', hostname: 'kc868-a16.local', addresses: ['192.168.1.48'], port: 6053,
        properties: { mac: 'AA:BB:CC:DD:EE:FF', version: '2026.3.1', platform: 'ESP32', board: 'esp32dev', friendly_name: 'KC868-A16' },
      }],
    }));
    expect(out.hosts).toHaveLength(1);
    expect(out.hosts[0]).toMatchObject({
      name: 'kc868-a16', hostname: 'kc868-a16.local', addresses: ['192.168.1.48'], port: 6053,
      mac: 'AA:BB:CC:DD:EE:FF', version: '2026.3.1', platform: 'ESP32', board: 'esp32dev', friendly_name: 'KC868-A16',
    });
    expect(parseDiscoveryOutput('').error).toBe('empty_output');
    expect(parseDiscoveryOutput('not json').error).toBe('invalid_output');
    expect(parseDiscoveryOutput(JSON.stringify({ error: 'zeroconf_missing' }))).toEqual({ error: 'zeroconf_missing' });
  });

  it('runs the python discovery helper and returns hosts', async () => {
    const calls = [];
    const run = async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { code: 0, stdout: 'noise line\n' + JSON.stringify({ hosts: [{ name: 'node', hostname: 'node.local', addresses: ['192.168.1.9'], port: 6053, properties: {} }] }) + '\n', stderr: '' };
    };
    const out = await discoverNativeHosts({ pythonPath: '/venv/python', timeoutMs: 700, run });
    expect(out).toMatchObject({ ok: true, count: 1 });
    expect(out.hosts[0]).toMatchObject({ name: 'node', addresses: ['192.168.1.9'], port: 6053 });
    expect(calls[0].cmd).toBe('/venv/python');
    expect(calls[0].args[0]).toBe('-c');
  });

  it('reports missing python and helper failures cleanly', async () => {
    expect(await discoverNativeHosts({ dataDir: '/nonexistent-dir-xyz' })).toEqual({ ok: false, error: 'esphome_not_installed' });
    const timeoutOut = await discoverNativeHosts({ pythonPath: '/venv/python', run: async () => ({ timedOut: true }) });
    expect(timeoutOut).toEqual({ ok: false, error: 'timeout' });
    const missingZ = await discoverNativeHosts({ pythonPath: '/venv/python', run: async () => ({ code: 0, stdout: '{"error":"zeroconf_missing"}\n', stderr: '' }) });
    expect(missingZ).toMatchObject({ ok: false, error: 'zeroconf_missing' });
  });

  it('serves GET /api/esphome/native-discovery through the engineer route', async () => {
    const app = createApp();
    mountNativeDiscoveryRoutes({
      app,
      requireEngineerAccess: (_q, _s, next) => next && next(),
      dataDir: '/data',
      discoverFn: async () => ({ ok: true, count: 1, hosts: [{ name: 'kc868-a16', addresses: ['192.168.1.48'], port: 6053 }] }),
    });
    const res = createRes();
    await route(app, 'GET', '/api/esphome/native-discovery')({ query: {}, params: {}, body: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, count: 1, hosts: [{ name: 'kc868-a16' }] });
  });
});
