import { describe, it, expect, beforeEach, vi } from 'vitest';
import engineModule from '../../src/automation/engine.js';

const { AutomationEngine } = engineModule;

// Minimal engine DB fake — only what the constructor prepares.
function createFakeDb() {
  return {
    exec() {},
    prepare(sql) {
      if (sql.includes('FROM module_instances mi')) return { all: () => [] };
      if (sql.includes('FROM module_mappings mm')) return { all: () => [] };
      if (sql.includes('SELECT * FROM io WHERE id = ?')) return { get: () => null };
      if (sql.includes('SELECT value, ts FROM device_state')) return { get: () => null };
      if (sql.includes('SELECT mqtt_topic_root FROM esphome_devices')) return { get: () => null };
      if (sql.includes('SELECT value FROM module_settings')) return { get: () => undefined };
      if (sql.includes('INSERT INTO module_settings')) return { run() {} };
      if (sql.includes('INSERT INTO automation_log')) return { run() {} };
      if (sql.includes('INSERT INTO module_runtime_overrides')) return { run() {} };
      if (sql.includes('DELETE FROM module_runtime_overrides')) return { run() {} };
      if (sql.includes('SELECT * FROM module_runtime_overrides')) return { all: () => [] };
      if (sql.includes('INSERT INTO io_runtime_overrides')) return { run() {} };
      if (sql.includes('DELETE FROM io_runtime_overrides')) return { run() {} };
      if (sql.includes('SELECT * FROM io_runtime_overrides')) return { all: () => [] };
      throw new Error(`Unhandled SQL in test fake DB: ${sql}`);
    },
  };
}

function haIo(overrides = {}) {
  return {
    id: 1,
    device_id: 'dev1',
    key: 'relay1',
    group_name: 'state',
    type: 'relay',
    name: 'Relay 1',
    command_topic: 'zigbee/relay/set',
    state_topic: null,
    ha_config: null,
    ...overrides,
  };
}

function withMeta(meta, extra = {}) {
  return JSON.stringify({ object_id: 'relay1', _elaris: meta, ...extra });
}

describe('engine — HA payload mapping', () => {
  let engine;
  let mqttApi;

  beforeEach(() => {
    engine = new AutomationEngine({ db: createFakeDb(), broadcast: () => {} });
    mqttApi = { sendCommandDirect: vi.fn((topic, value) => ({ topic, payload: value })), sendCommand: vi.fn() };
    engine.setMqttApi(mqttApi);
  });

  it('publishes the facet payload for cover open', () => {
    const io = haIo({
      key: 'blind1_open',
      command_topic: 'zigbee/blind1/set',
      ha_config: withMeta({ role: 'open', io_type: 'relay', payload: 'OPEN', edge: true }),
    });

    const result = engine.sendIOCommand(io, 'ON', {});
    expect(result.ok).toBe(true);
    expect(mqttApi.sendCommandDirect).toHaveBeenCalledWith('zigbee/blind1/set', 'OPEN', expect.any(Object));
  });

  it('never publishes on OFF for an edge facet', () => {
    const io = haIo({
      key: 'blind1_close',
      command_topic: 'zigbee/blind1/set',
      ha_config: withMeta({ role: 'close', io_type: 'relay', payload: 'CLOSE', edge: true }),
    });

    const result = engine.sendIOCommand(io, 'OFF', {});
    expect(result).toMatchObject({ ok: true, skipped: true, reason: 'edge_command' });
    expect(mqttApi.sendCommandDirect).not.toHaveBeenCalled();
  });

  it('re-sends an edge command even when the last send matched', () => {
    const io = haIo({
      key: 'blind1_open',
      command_topic: 'zigbee/blind1/set',
      ha_config: withMeta({ role: 'open', io_type: 'relay', payload: 'OPEN', edge: true }),
    });

    engine.sendIOCommand(io, 'ON', {});
    engine.sendIOCommand(io, 'ON', {});
    expect(mqttApi.sendCommandDirect).toHaveBeenCalledTimes(2);
  });

  it('publishes the numeric setpoint for a climate facet', () => {
    const io = haIo({
      type: 'ao',
      key: 'hvac_setpoint',
      command_topic: 'hvac/temp/set',
      ha_config: withMeta({ role: 'setpoint', io_type: 'ao' }),
    });

    const result = engine.sendIOCommand(io, 21.5, {});
    expect(result.ok).toBe(true);
    expect(mqttApi.sendCommandDirect).toHaveBeenCalledWith('hvac/temp/set', '21.5', expect.any(Object));
  });

  it('uses payload_on / payload_off for a plain HA switch', () => {
    const io = haIo({
      ha_config: withMeta({ role: 'entity', io_type: 'relay', payload_on: '1', payload_off: '0' }),
    });

    engine.sendIOCommand(io, 'ON', {});
    expect(mqttApi.sendCommandDirect).toHaveBeenLastCalledWith('zigbee/relay/set', '1', expect.any(Object));
  });

  it('keeps ON/OFF for a non-HA IO', () => {
    const io = haIo({ ha_config: null });
    engine.sendIOCommand(io, 'ON', {});
    expect(mqttApi.sendCommandDirect).toHaveBeenLastCalledWith('zigbee/relay/set', 'ON', expect.any(Object));
  });

  it('survives a corrupt ha_config', () => {
    const io = haIo({ ha_config: '{broken' });
    const result = engine.sendIOCommand(io, 'ON', {});
    expect(result.ok).toBe(true);
    expect(mqttApi.sendCommandDirect).toHaveBeenLastCalledWith('zigbee/relay/set', 'ON', expect.any(Object));
  });
});
