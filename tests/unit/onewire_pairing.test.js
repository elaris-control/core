import { describe, it, expect } from 'vitest';
import pairing from '../../src/esphome/onewire_pairing.js';

const {
  normalizeDs18b20Address,
  parseDs18b20Entries,
  swapDs18b20AddressInYaml,
  parseOneWireDevicesFromLog,
  logHasOneWireScan,
} = pairing;

const SAMPLE_YAML = `esphome:
  name: kc868_a16

sensor:
  - platform: dallas_temp
    address: 0x01020304050607a1
    name: "ht_1"
    id: ht_1
    unit_of_measurement: "°C"
    update_interval: 30s
  - platform: dallas_temp
    address: 0x01020304050607b2
    name: "ht_2"
    id: ht_2
    update_interval: 30s
  - platform: dallas_temp
    index: 2
    name: "ht_3"
    id: ht_3
    update_interval: 30s
  - platform: sht3xd
    address: 0x44
    name: sht3x_temp
`;

const SAMPLE_LOG = `INFO Starting log output from 192.168.1.48 using esphome API
[21:31:43.499][C][gpio.one_wire:085]:   Found devices:
[21:31:43.502][C][gpio.one_wire:088]:     0x01020304050607a1 (DS18B20)
[21:31:43.525][C][gpio.one_wire:088]:     0x01020304050607b2 (DS18B20)
[21:31:43.525][C][gpio.one_wire:088]:     0x01020304050607c3 (DS18B20)
[21:31:43.528][C][pcf8574:028]:   Address: 0x24
[21:31:44.053][C][dallas.temp.sensor:029]: Dallas Temperature Sensor:
[21:31:44.057][C][dallas.temp.sensor:034]:   Address: 0x01020304050607a1 (DS18B20)
`;

describe('DS18B20 pairing helpers', () => {
  it('normalizes valid 64-bit ROM addresses and rejects malformed values', () => {
    expect(normalizeDs18b20Address('0x01020304050607A1')).toBe('0x01020304050607a1');
    expect(normalizeDs18b20Address('01020304050607b2')).toBe('0x01020304050607b2');
    expect(normalizeDs18b20Address('0x1234')).toBeNull();
    expect(normalizeDs18b20Address('not-an-address')).toBeNull();
    expect(normalizeDs18b20Address('')).toBeNull();
  });

  it('parses configured DS18B20 blocks and ignores other sensors', () => {
    const parsed = parseDs18b20Entries(SAMPLE_YAML);
    expect(parsed.entries).toHaveLength(3);
    expect(parsed.entries.map((e) => ({ key: e.key, address: e.address, index: e.index }))).toEqual([
      { key: 'ht_1', address: '0x01020304050607a1', index: null },
      { key: 'ht_2', address: '0x01020304050607b2', index: null },
      { key: 'ht_3', address: null, index: 2 },
    ]);
  });

  it('replaces a legacy index with a fixed address and swaps an existing address', () => {
    const legacy = swapDs18b20AddressInYaml(SAMPLE_YAML, 'ht_3', '0x01020304050607c3');
    expect(legacy.ok).toBe(true);
    expect(legacy.address).toBe('0x01020304050607c3');
    expect(legacy.previous_index).toBe(2);
    expect(legacy.yaml).toContain('address: 0x01020304050607c3');
    expect(legacy.yaml).not.toContain('index: 2');
    expect(legacy.yaml).toContain('platform: sht3xd');

    const swapped = swapDs18b20AddressInYaml(legacy.yaml, 'ht_2', '0xAAAAAAAAAAAAAAAA');
    expect(swapped.yaml).toContain('address: 0xaaaaaaaaaaaaaaaa');
    expect(swapped.yaml).not.toContain('0x01020304050607b2');
    expect(swapped.previous_address).toBe('0x01020304050607b2');
    expect(swapped.yaml).toContain('name: "ht_2"');
    expect(swapped.yaml).toContain('name: "ht_1"');
  });

  it('rejects duplicate addresses and unknown keys', () => {
    expect(() => swapDs18b20AddressInYaml(SAMPLE_YAML, 'ht_2', '0x01020304050607a1'))
      .toThrow(/ds18b20_address_already_assigned:ht_1/);
    expect(() => swapDs18b20AddressInYaml(SAMPLE_YAML, 'missing_key', '0xAAAAAAAAAAAAAAAA'))
      .toThrow(/ds18b20_key_not_found/);
    expect(() => swapDs18b20AddressInYaml(SAMPLE_YAML, 'ht_1', 'bad'))
      .toThrow(/invalid_ds18b20_address/);
  });

  it('parses the one-wire device list from a config dump and detects empty scans', () => {
    expect(logHasOneWireScan(SAMPLE_LOG)).toBe(true);
    expect(parseOneWireDevicesFromLog(SAMPLE_LOG)).toEqual([
      '0x01020304050607a1',
      '0x01020304050607b2',
      '0x01020304050607c3',
    ]);
    const empty = '[20:00:01.607][C][gpio.one_wire:021]: GPIO 1-wire bus:\n[20:00:01.620][W][gpio.one_wire:083]:   Found no devices!';
    expect(logHasOneWireScan(empty)).toBe(true);
    expect(parseOneWireDevicesFromLog(empty)).toEqual([]);
    expect(logHasOneWireScan('INFO connection failed')).toBe(false);
  });
});
