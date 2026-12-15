import { describe, it, expect, beforeEach } from 'vitest';
import probe from '../../src/esphome/device_probe.js';
import probeRoutes from '../../src/api/esphome/probe_routes.js';

const {
  parseEsptoolOutput,
  probePort,
  normalizeBoardsPayload,
  listEspHomeBoards,
  resetBoardsCache,
} = probe;
const { mountProbeRoutes } = probeRoutes;

const ESP32_OUTPUT = [
  'esptool.py v4.7.0',
  'Serial port /dev/ttyUSB0',
  'Connecting....',
  'Detecting chip type... ESP32',
  'Chip is ESP32-D0WD-V3 (revision v3.1)',
  'Features: WiFi, BT, Dual Core, 240MHz',
  'Crystal is 40MHz',
  'MAC: 24:0A:C4:1A:2B:3C',
  'Uploading stub...',
  'Detected flash size: 4MB',
].join('\n');

const ESP8266_OUTPUT = [
  'Chip is ESP8266EX',
  'MAC: 5c:cf:7f:aa:bb:cc',
  'Detected flash size: 1MB',
].join('\n');

describe('parseEsptoolOutput', () => {
  it('extracts chip, family, MAC and flash size (ESP32)', () => {
    expect(parseEsptoolOutput(ESP32_OUTPUT)).toEqual({
      chip: 'ESP32-D0WD-V3',
      family: 'esp32',
      mac: '24:0a:c4:1a:2b:3c',
      flashSize: '4MB',
    });
  });

  it('detects ESP8266', () => {
    const parsed = parseEsptoolOutput(ESP8266_OUTPUT);
    expect(parsed).toMatchObject({ chip: 'ESP8266EX', family: 'esp8266', flashSize: '1MB' });
  });

  it('returns nulls for unrelated output', () => {
    expect(parseEsptoolOutput('garbage')).toEqual({ chip: null, family: null, mac: null, flashSize: null });
  });
});

describe('probePort', () => {
  it('refuses ports the OS did not report', async () => {
    const run = async () => { throw new Error('must not spawn'); };
    const result = await probePort('/dev/ttyUSB9', { pythonPath: '/venv/python', run, knownPorts: ['/dev/ttyUSB0'] });
    expect(result).toMatchObject({ ok: false, error: 'unknown_port' });
  });

  it('runs esptool flash_id and returns the parsed chip', async () => {
    const calls = [];
    const run = async (command, args) => {
      calls.push({ command, args });
      return { code: 0, stdout: ESP32_OUTPUT, stderr: '', timedOut: false };
    };

    const result = await probePort('/dev/ttyUSB0', {
      pythonPath: '/venv/python', run, knownPorts: ['/dev/ttyUSB0'],
    });

    expect(result).toMatchObject({ ok: true, port: '/dev/ttyUSB0', chip: 'ESP32-D0WD-V3', flashSize: '4MB' });
    expect(calls[0].command).toBe('/venv/python');
    expect(calls[0].args).toEqual(['-m', 'esptool', '--port', '/dev/ttyUSB0', 'flash_id']);
  });

  it('reports a timeout instead of hanging', async () => {
    const run = async () => ({ code: null, stdout: '', stderr: '', timedOut: true });
    const result = await probePort('/dev/ttyUSB0', {
      pythonPath: '/venv/python', run, knownPorts: ['/dev/ttyUSB0'],
    });
    expect(result).toMatchObject({ ok: false, error: 'timeout' });
  });

  it('reports a failed probe with the esptool detail', async () => {
    const run = async () => ({ code: 2, stdout: '', stderr: 'Failed to connect', timedOut: false });
    const result = await probePort('/dev/ttyUSB0', {
      pythonPath: '/venv/python', run, knownPorts: ['/dev/ttyUSB0'],
    });
    expect(result).toMatchObject({ ok: false, error: 'probe_failed', exitCode: 2 });
    expect(result.detail).toContain('Failed to connect');
  });

  it('reports a missing venv', async () => {
    const result = await probePort('/dev/ttyUSB0', { run: async () => ({ code: 0 }), knownPorts: ['/dev/ttyUSB0'] });
    expect(result).toMatchObject({ ok: false, error: 'esphome_not_installed' });
  });
});

describe('normalizeBoardsPayload', () => {
  it('flattens both platforms, sorts by name and keeps the id', () => {
    const boards = normalizeBoardsPayload({
      esp32: {
        esp32dev: { name: 'Espressif ESP32 Dev Module', variant: 'ESP32' },
        'esp32-s3-devkitc-1': { name: 'Espressif ESP32-S3-DevKitC-1' },
        plain: 'Plain Board',
      },
      esp8266: {
        esp01_1m: { name: 'Espressif ESP-01 1M' },
      },
    });

    expect(boards.count).toBe(4);
    expect(boards.esp32.map((b) => b.name)).toEqual([
      'Espressif ESP32 Dev Module',
      'Espressif ESP32-S3-DevKitC-1',
      'Plain Board',
    ]);
    expect(boards.esp32[0]).toMatchObject({ id: 'esp32dev', platform: 'esp32', variant: 'ESP32' });
    expect(boards.esp8266).toHaveLength(1);
    expect(boards.errors).toEqual([]);
  });

  it('surfaces per-platform import errors instead of failing', () => {
    const boards = normalizeBoardsPayload({ esp8266_error: 'No module named boards' });
    expect(boards.count).toBe(0);
    expect(boards.errors).toEqual(['esp8266: No module named boards']);
  });
});

describe('listEspHomeBoards', () => {
  beforeEach(() => resetBoardsCache());

  it('parses the JSON the venv prints and caches it', async () => {
    let calls = 0;
    const run = async () => {
      calls += 1;
      return {
        code: 0,
        stdout: JSON.stringify({ esp32: { esp32dev: { name: 'DevKit' } }, esp8266: {} }),
        stderr: '',
        timedOut: false,
      };
    };

    const first = await listEspHomeBoards({ pythonPath: '/venv/python', run });
    expect(first).toMatchObject({ ok: true, count: 1, source: 'esphome' });
    expect(first.esp32[0]).toMatchObject({ id: 'esp32dev', name: 'DevKit' });

    const second = await listEspHomeBoards({ pythonPath: '/venv/python', run });
    expect(second).toEqual(first);
    expect(calls).toBe(1);
  });

  it('reports invalid JSON without throwing', async () => {
    const run = async () => ({ code: 0, stdout: 'not json', stderr: '', timedOut: false });
    await expect(listEspHomeBoards({ pythonPath: '/venv/python', run })).resolves.toMatchObject({
      ok: false,
      error: 'board_list_invalid',
    });
  });

  it('reports a missing venv', async () => {
    await expect(listEspHomeBoards({ run: async () => ({ code: 0 }) })).resolves.toMatchObject({
      ok: false,
      error: 'esphome_not_installed',
    });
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

describe('probe routes', () => {
  it('returns 503 when ESPHome is not installed', async () => {
    const app = createApp();
    mountProbeRoutes({
      app,
      dataDir: '/data',
      requireEngineerAccess: (_q, _s, next) => next && next(),
      probePortsFn: async () => ({ ok: true, ports: [{ ok: false, port: '/dev/ttyUSB0', error: 'esphome_not_installed' }] }),
    });

    const res = createRes();
    await findHandler(app, '/api/esphome/ports/probe')({ query: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({ ok: false, error: 'esphome_not_installed' });
  });

  it('passes an explicit port list through to the prober', async () => {
    const app = createApp();
    const seen = [];
    mountProbeRoutes({
      app,
      dataDir: '/data',
      requireEngineerAccess: (_q, _s, next) => next && next(),
      probePortsFn: async ({ ports }) => { seen.push(ports); return { ok: true, ports: [] }; },
    });

    const res = createRes();
    await findHandler(app, '/api/esphome/ports/probe')({ query: { ports: '/dev/ttyUSB0, /dev/ttyUSB1' } }, res);
    expect(seen[0]).toEqual(['/dev/ttyUSB0', '/dev/ttyUSB1']);
    expect(res.statusCode).toBe(200);
  });

  it('returns the board list', async () => {
    const app = createApp();
    mountProbeRoutes({
      app,
      dataDir: '/data',
      requireEngineerAccess: (_q, _s, next) => next && next(),
      listBoardsFn: async () => ({ ok: true, esp32: [{ id: 'esp32dev', name: 'DevKit', platform: 'esp32' }], esp8266: [], count: 1, errors: [] }),
    });

    const res = createRes();
    await findHandler(app, '/api/esphome/boards')({ query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, count: 1 });
  });
});
