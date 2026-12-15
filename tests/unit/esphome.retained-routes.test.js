import { describe, it, expect } from 'vitest';
import retainedRoutesModule from '../../src/api/esphome/retained_routes.js';
import retainedModule from '../../src/esphome/retained_topics.js';

const { mountRetainedRoutes } = retainedRoutesModule;
const { normalizeRetainedPrefix } = retainedModule;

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

async function call(handler, req = {}) {
  const res = createRes();
  await handler({ query: {}, body: {}, params: {}, ...req }, res);
  return res;
}

describe('retained topic helper routes', () => {
  it('normalizes/validates prefixes', () => {
    expect(normalizeRetainedPrefix('homeassistant')).toBe('homeassistant');
    expect(normalizeRetainedPrefix('/homeassistant/#')).toBe('homeassistant');
    expect(normalizeRetainedPrefix('#')).toBe('#');
    expect(normalizeRetainedPrefix('$SYS')).toBeNull();
    expect(normalizeRetainedPrefix('foo/+/bar')).toBeNull();
    expect(normalizeRetainedPrefix('')).toBeNull();
  });

  it('lists retained topics for a prefix through the engineer-only GET', async () => {
    const app = createApp();
    let seen = null;
    mountRetainedRoutes({
      app,
      requireEngineerAccess: (_q, _s, next) => next && next(),
      listRetainedFn: async (args) => { seen = args; return { ok: true, prefix: args.prefix, count: 1, topics: [{ topic: 'homeassistant/switch/a/config', bytes: 2 }] }; },
      clearRetainedFn: async () => ({ ok: true }),
      mqttUrl: 'mqtt://broker',
    });
    const handler = route(app, 'GET', '/api/esphome/retained-topics');
    const res = await call(handler, { query: { prefix: 'homeassistant' } });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual({ url: 'mqtt://broker', prefix: 'homeassistant' });
    expect(res.body.count).toBe(1);
  });

  it('rejects invalid prefix and empty clear list', async () => {
    const app = createApp();
    mountRetainedRoutes({
      app,
      requireEngineerAccess: (_q, _s, next) => next && next(),
      listRetainedFn: async () => ({ ok: true }),
      clearRetainedFn: async () => ({ ok: true }),
      mqttUrl: 'mqtt://broker',
    });
    const getRes = await call(route(app, 'GET', '/api/esphome/retained-topics'), { query: { prefix: 'foo/+/bar' } });
    expect(getRes.statusCode).toBe(400);
    expect(getRes.body.error).toBe('invalid_prefix');

    const postRes = await call(route(app, 'POST', '/api/esphome/retained-topics/clear'), { body: { topics: [] } });
    expect(postRes.statusCode).toBe(400);
    expect(postRes.body.error).toBe('topics_required');
  });

  it('clears only the selected topics', async () => {
    const app = createApp();
    let seen = null;
    mountRetainedRoutes({
      app,
      requireEngineerAccess: (_q, _s, next) => next && next(),
      listRetainedFn: async () => ({ ok: true }),
      clearRetainedFn: async (args) => { seen = args; return { ok: true, cleared: args.topics.length, topics: args.topics }; },
      mqttUrl: 'mqtt://broker',
    });
    const handler = route(app, 'POST', '/api/esphome/retained-topics/clear');
    const res = await call(handler, { body: { topics: ['homeassistant/switch/a/config'] } });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual({ url: 'mqtt://broker', topics: ['homeassistant/switch/a/config'] });
    expect(res.body.cleared).toBe(1);
  });
});
