import { describe, it, expect } from 'vitest';
import retainedRoutesModule from '../../src/api/esphome/retained_routes.js';
import retainedModule from '../../src/esphome/retained_topics.js';

const { mountRetainedRoutes } = retainedRoutesModule;
const { normalizeRetainedPrefix, topicMatchesPrefix } = retainedModule;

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
    expect(topicMatchesPrefix('homeassistant/switch/a/config', 'homeassistant')).toBe(true);
    expect(topicMatchesPrefix('homeassistant/switch/a/config', 'homeassistant/switch')).toBe(true);
    expect(topicMatchesPrefix('homeassistant/switch/a/config', 'homeassistant/cover')).toBe(false);
    expect(topicMatchesPrefix('other/topic', 'homeassistant')).toBe(false);
    expect(topicMatchesPrefix('homeassistant/a', '#')).toBe(true);
    expect(topicMatchesPrefix('$SYS/broker/uptime', '#')).toBe(false);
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

    const postRes = await call(route(app, 'POST', '/api/esphome/retained-topics/clear'), { body: { prefix: 'homeassistant', topics: [] } });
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
    const res = await call(handler, { body: { prefix: 'homeassistant', topics: ['homeassistant/switch/a/config'], confirm: true } });
    expect(res.statusCode).toBe(200);
    expect(seen).toEqual({ url: 'mqtt://broker', prefix: 'homeassistant', topics: ['homeassistant/switch/a/config'] });
    expect(res.body.cleared).toBe(1);
  });

  it('requires confirmation, dry-runs without clearing, and rejects topics outside the prefix', async () => {
    const app = createApp();
    let clearCalls = 0;
    mountRetainedRoutes({
      app,
      requireEngineerAccess: (_q, _s, next) => next && next(),
      listRetainedFn: async () => ({ ok: true }),
      clearRetainedFn: async () => { clearCalls += 1; return { ok: true, cleared: 1 }; },
      mqttUrl: 'mqtt://broker',
    });
    const handler = route(app, 'POST', '/api/esphome/retained-topics/clear');

    const noConfirm = await call(handler, { body: { prefix: 'homeassistant', topics: ['homeassistant/switch/a/config'] } });
    expect(noConfirm.statusCode).toBe(400);
    expect(noConfirm.body.error).toBe('confirmation_required');

    const dryRun = await call(handler, { body: { prefix: 'homeassistant', topics: ['homeassistant/switch/a/config'], dry_run: true } });
    expect(dryRun.statusCode).toBe(200);
    expect(dryRun.body).toMatchObject({ ok: true, dry_run: true, prefix: 'homeassistant', count: 1 });

    const outside = await call(handler, { body: { prefix: 'homeassistant', topics: ['elaris/kc868_a16/config'], confirm: true } });
    expect(outside.statusCode).toBe(400);
    expect(outside.body.error).toBe('topic_outside_prefix');

    expect(clearCalls).toBe(0);
  });
});
