import { describe, it, expect } from 'vitest';
import mqttModule from '../../src/mqtt.js';

const { isStandardAutodiscoverEnabled } = mqttModule;

function fakeDb(value) {
  return { getAppSetting: () => value };
}

describe('standard ESPHome auto-discovery setting', () => {
  it('is on by default', () => {
    expect(isStandardAutodiscoverEnabled({})).toBe(true);
    expect(isStandardAutodiscoverEnabled(fakeDb(null))).toBe(true);
    expect(isStandardAutodiscoverEnabled(fakeDb(''))).toBe(true);
  });

  it('can be disabled explicitly', () => {
    for (const value of ['0', 'false', 'no', 'off', 'disabled', ' OFF ']) {
      expect(isStandardAutodiscoverEnabled(fakeDb(value))).toBe(false);
    }
  });

  it('stays on for explicit true values', () => {
    for (const value of ['1', 'true', 'yes', 'on', 'enabled']) {
      expect(isStandardAutodiscoverEnabled(fakeDb(value))).toBe(true);
    }
  });

  it('survives a broken dbApi', () => {
    expect(isStandardAutodiscoverEnabled({ getAppSetting() { throw new Error('db down'); } })).toBe(true);
  });
});
