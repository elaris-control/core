import { describe, it, expect } from 'vitest';
import historyUtils from '../../src/history_utils.js';

const { isBinaryHistoryIo, isNumericHistoryIo, pickHistoryBucket } = historyUtils;

describe('history IO classification', () => {
  it('treats telemetry sensors as numeric', () => {
    const temp = { type: 'sensor', group_name: 'tele', key: 'ht_1', name: 'HT_1' };
    const hum = { type: 'sensor', group_name: 'tele', key: 'sht3x_hum', name: 'SHT3x Humidity' };
    const lux = { type: 'sensor', group_name: 'tele', key: 'bh1750_lux', name: 'BH1750 Illuminance' };
    for (const io of [temp, hum, lux]) {
      expect(isBinaryHistoryIo(io)).toBe(false);
      expect(isNumericHistoryIo(io)).toBe(true);
    }
  });

  it('treats relays and digital inputs as binary', () => {
    const relay = { type: 'relay', group_name: 'state', key: 'relay_1', name: 'Relay 1' };
    const di = { type: 'di', group_name: 'tele', key: 'di_1', name: 'Input 1' };
    const legacyDi = { type: 'sensor', group_name: 'tele', key: 'di_2', name: 'Input 2' };
    for (const io of [relay, di, legacyDi]) {
      expect(isBinaryHistoryIo(io)).toBe(true);
      expect(isNumericHistoryIo(io)).toBe(false);
    }
  });

  it('treats analog outputs as numeric', () => {
    const ao = { type: 'ao', group_name: 'state', key: 'ao_1', name: 'AO 1' };
    expect(isBinaryHistoryIo(ao)).toBe(false);
    expect(isNumericHistoryIo(ao)).toBe(true);
  });
});

describe('history bucket selection', () => {
  it('picks raw, 5m, 1h and 1d tiers by hours', () => {
    expect(pickHistoryBucket(1)).toBeNull();
    expect(pickHistoryBucket(2)).toBeNull();
    expect(pickHistoryBucket(6)).toEqual({ size: '5m', label: 'rollup_5m' });
    expect(pickHistoryBucket(48)).toEqual({ size: '5m', label: 'rollup_5m' });
    expect(pickHistoryBucket(168)).toEqual({ size: '1h', label: 'rollup_1h' });
    expect(pickHistoryBucket(720)).toEqual({ size: '1h', label: 'rollup_1h' });
    expect(pickHistoryBucket(2160)).toEqual({ size: '1d', label: 'rollup_1d' });
  });
});
