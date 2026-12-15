import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import lightingModule from '../../src/automation/lighting.js';

const { lightingHandler, LIGHTING_MODULE } = lightingModule;

let nextInstanceId = 7000;

function createCtx({ instanceId = nextInstanceId++, values = {}, states = {}, settings = {}, mappings = [] } = {}) {
  const stored = new Map(Object.entries(settings).map(([k, v]) => [k, String(v)]));
  const ioMap = new Map();
  const allMappings = mappings.map((m) => {
    const row = {
      input_key: m.input_key,
      io_id: m.io_id ?? Math.floor(Math.random() * 10000) + 1,
      io_key: m.io_key || m.input_key,
      io_name: m.io_name || m.input_key,
      io_type: m.io_type || 'DO',
      device_id: m.device_id || 'dev1',
      name: m.io_name || m.input_key,
    };
    ioMap.set(row.input_key, { id: row.io_id, key: row.io_key, type: row.io_type, device_id: row.device_id, name: row.io_name });
    return row;
  });

  return {
    instance: { id: instanceId, module_id: 'lighting', name: 'Test Lighting' },
    mappings: allMappings,
    io(key) {
      return ioMap.get(key) || null;
    },
    value(key) {
      return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
    },
    state(key) {
      return Object.prototype.hasOwnProperty.call(states, key) ? states[key] : null;
    },
    isOn(key) {
      return String(this.state(key) || '').toUpperCase() === 'ON';
    },
    setting(key, defaultVal) {
      if (!stored.has(key)) return defaultVal;
      const n = parseFloat(stored.get(key));
      return Number.isNaN(n) ? defaultVal : n;
    },
    settingStr(key, defaultVal = '') {
      return stored.has(key) ? stored.get(key) : defaultVal;
    },
    setSetting(key, value) {
      stored.set(key, String(value));
    },
    broadcastState: vi.fn(),
  };
}

describe('lightingHandler logic', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-20T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('applies lux dimming in auto mode when motion AI keeps the light active', () => {
    const send = vi.fn();
    const ctx = createCtx({
      values: { dimmer_output: 80, motion_ai: 55, lux_sensor: 120 },
      settings: {
        mode: 'auto',
        motion_threshold: 10,
        lux_threshold: 200,
        lux_threshold_off: 260,
        dim_on_level: 90,
        dim_off_level: 0,
        lux_dim_target: 60,
        lux_dim_max_level: 100,
      },
      mappings: [
        { input_key: 'dimmer_output', io_type: 'dimmer' },
        { input_key: 'motion_ai', io_type: 'AI' },
        { input_key: 'lux_sensor', io_type: 'AI' },
      ],
    });

    lightingHandler(ctx, send, { timezone: 'Europe/Athens', __test_parts: { hour: 10, minute: 0, weekday: 'fri' } });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('dimmer_output');
    expect(send.mock.calls[0][1]).toBe(76);
    expect(send.mock.calls[0][2]).toContain('Lux dim:');
  });

  it('applies lux dimming in schedule mode while inside the active window', () => {
    const send = vi.fn();
    const ctx = createCtx({
      values: { dimmer_output: 70, lux_sensor: 110 },
      settings: {
        mode: 'schedule',
        schedule_on: '08:00',
        schedule_off: '22:00',
        dim_on_level: 90,
        dim_off_level: 0,
        lux_dim_target: 50,
        lux_dim_max_level: 100,
      },
      mappings: [
        { input_key: 'dimmer_output', io_type: 'dimmer' },
        { input_key: 'lux_sensor', io_type: 'AI' },
      ],
    });

    lightingHandler(ctx, send, { timezone: 'Europe/Athens', __test_parts: { hour: 10, minute: 0, weekday: 'fri' } });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('dimmer_output');
    expect(send.mock.calls[0][1]).toBe(66);
    expect(send.mock.calls[0][2]).toContain('Lux dim:');
  });

  it('declares the Motion settings group for either PIR or motion AI mappings', () => {
    const motionGroup = LIGHTING_MODULE.groups.find((group) => group.id === 'Motion');
    expect(motionGroup).toBeTruthy();
    expect(motionGroup.requiresAny).toEqual(['pir_sensor', 'motion_ai']);
  });
});
