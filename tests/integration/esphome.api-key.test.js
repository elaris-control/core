import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';
import helpers from '../../src/esphome/helpers.js';
import apiKeyModule from '../../src/esphome/api_key.js';
import generatorModule from '../../src/esphome/generator.js';
import profileRegistry from '../../src/esphome/profile_registry.js';

const { initDB } = dbModule;
const { ensureEsphomeTables, resolveConfig, persistInstallState } = helpers;
const { generateApiKey, isValidApiKey, ensureDeviceApiKey, rotateDeviceApiKey } = apiKeyModule;
const { generateYAML } = generatorModule;
const { seedProfileCatalog } = profileRegistry;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-api-key-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  ensureEsphomeTables(api.db);
  return api;
}

afterEach(() => {
  while (openHandles.length) {
    const h = openHandles.pop();
    try { if (h.open) h.close(); } catch {}
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

function seedProfile(db) {
  seedProfileCatalog(db, [{
    id: 'generic_esp32dev',
    label: 'Generic ESP32',
    platform: 'esp32',
    board: 'esp32dev',
    framework_default: 'esp-idf',
    supports: { wifi: true, ethernet: false },
    notes: [],
    source: 'test',
    source_url: null,
    definition: {
      id: 'generic_esp32dev', label: 'Generic ESP32', platform: 'esp32', board: 'esp32dev',
      frameworkDefault: 'esp-idf', supports: { wifi: true, ethernet: false },
      boardPorts: [], entityDefaults: [],
    },
    capabilities: [],
  }]);
}

describe('ESPHome native API encryption keys', () => {
  it('generates valid 32-byte base64 keys', () => {
    const key = generateApiKey();
    expect(isValidApiKey(key)).toBe(true);
    expect(Buffer.from(key, 'base64').length).toBe(32);
    expect(isValidApiKey('not-a-key')).toBe(false);
    expect(isValidApiKey('')).toBe(false);
  });

  it('adds the api encryption block to generated YAML', () => {
    const key = generateApiKey();
    const profile = { id: 'p', label: 'P', board: 'esp32dev', platform: 'esp32', frameworkDefault: 'esp-idf' };
    const yaml = generateYAML({ profile, payload: {
      device_name: 'api-node', framework: 'esp-idf', transport: 'wifi', network_mode: 'wifi',
      wifi_ssid: 'ssid', wifi_pass: 'pass', mqtt_host: '192.168.1.2',
      api_encryption_key: key, entities: [],
    } });
    expect(yaml).toContain('api:');
    expect(yaml).toContain('  encryption:');
    expect(yaml).toContain(`    key: "${key}"`);
  });

  it('keeps the same key across resolveConfig calls and persists it on install state', () => {
    const api = openTempDb();
    seedProfile(api.db);
    const body = {
      device_name: 'api-node',
      board_profile_id: 'generic_esp32dev',
      wifi_ssid: 'ssid',
      wifi_pass: 'pass',
      mqtt_host: '192.168.1.2',
      entities: [],
    };
    const first = resolveConfig(api.db, body);
    expect(first.validation.ok).toBe(true);
    const key = first.payload.api_encryption_key;
    expect(isValidApiKey(key)).toBe(true);
    expect(first.yaml).toContain(`key: "${key}"`);

    persistInstallState(api.db, {
      payload: first.payload, profile: first.profile, validation: first.validation,
      yaml: first.yaml, yamlPath: null, port: null, jobStatus: 'generated',
    });
    const row = api.db.prepare(`SELECT encryption_key FROM esphome_devices WHERE name='api_node'`).get();
    expect(row.encryption_key).toBe(key);
    expect(ensureDeviceApiKey(api.db, 'api_node')).toBe(key);

    // A second config resolution reuses the stored key, not a new random one.
    const second = resolveConfig(api.db, body);
    expect(second.payload.api_encryption_key).toBe(key);
    expect(second.yaml).toContain(`key: "${key}"`);
  });

  it('rotates the key only on explicit request', () => {
    const api = openTempDb();
    api.upsertEspHomeRegistry({ deviceId: 'rot-node', createIfMissing: true, status: 'online' });
    const original = ensureDeviceApiKey(api.db, 'rot-node');
    expect(isValidApiKey(original)).toBe(true);
    const rotated = rotateDeviceApiKey(api.db, 'rot-node');
    expect(rotated.ok).toBe(true);
    expect(isValidApiKey(rotated.encryption_key)).toBe(true);
    expect(rotated.encryption_key).not.toBe(original);
    expect(ensureDeviceApiKey(api.db, 'rot-node')).toBe(rotated.encryption_key);
  });
});
