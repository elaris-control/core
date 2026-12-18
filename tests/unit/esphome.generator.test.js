import { describe, it, expect } from 'vitest';
import generatorModule from '../../src/esphome/generator.js';

const { generateYAML, applyYamlOverrides } = generatorModule;

describe('ESPHome generator / overrides', () => {
  it('generates YAML for shared-bus and multi-entity sensors', () => {
    const profile = {
      id: 'kincony_kc868_a16',
      label: 'KinCony KC868-A16',
      board: 'esp32dev',
      platform: 'esp32',
      frameworkDefault: 'esp-idf',
      i2c: { sda: 4, scl: 5, id: 'bus_a', frequency: 10000 },
    };
    const yaml = generateYAML({ profile, payload: {
      device_name: 'Test Node',
      framework: 'esp-idf',
      transport: 'wifi',
      network_mode: 'wifi',
      wifi_ssid: 'ssid',
      wifi_pass: 'pass',
      mqtt_host: '192.168.1.2',
      entities: [
        { key: 'temp_top', name: 'Top Temp', type: 'ds18b20', pin: 'GPIO32' },
        { key: 'temp_bottom', name: 'Bottom Temp', type: 'ds18b20', pin: 'GPIO32' },
        { key: 'lux_1', name: 'Lux Meter', type: 'bh1750', bus_id: 'bus_a', address: '0x23' },
        { key: 'climate_1', name: 'Climate', type: 'sht3x', bus_id: 'bus_a', address: '0x44' },
      ],
    } });

    expect(yaml).toContain('one_wire:');
    expect(yaml).toContain('pin: GPIO32');
    expect(yaml).toContain('platform: dallas_temp');
    expect(yaml).toContain('platform: bh1750');
    expect(yaml).toContain('address: 0x23');
    expect(yaml).toContain('platform: sht3xd');
    expect(yaml).toContain('address: 0x44');
    // Canonical naming: ESPHome entity names use the ELARIS keys so standard MQTT
    // slugs match the ELARIS config keys and discovery cannot create duplicates.
    expect(yaml).toContain('name: "temp_top"');
    expect(yaml).toContain('name: "temp_bottom"');
    expect(yaml).toContain('name: "lux_1"');
    expect(yaml).toContain('name: "climate_1"');
    expect(yaml).toContain('name: "climate_1_hum"');
    expect(yaml).not.toContain('name: "Top Temp"');
    // All IO entities stay visible to the native API (no internal: true), while a
    // null MQTT topic_prefix stops ESPHome from auto-publishing standard MQTT state
    // topics; only the explicit ELARIS mqtt.publish remains.
    expect((yaml.match(/internal: true/g) || []).length).toBe(0);
    expect(yaml).toContain('  topic_prefix:\n');
    // Config publish must be a single-line retained payload (no folded block).
    expect(yaml).toContain('retain: true');
    expect(yaml).toContain('payload: \'{"device"');
    // on_connect must defer the publish until the MQTT component reports connected.
    expect(yaml).toContain('      - delay: 1s');
    // Profile i2c (numeric pins) and board-port lookup (GPIO labels) must not
    // produce a duplicate bus definition.
    expect((yaml.match(/^\s*id: bus_a\s*$/gm) || []).length).toBe(1);
    expect(yaml).toContain('  frequency: 10000\n');
  });

  it('uses canonical relay/DI keys as ESPHome entity names', () => {
    const profile = {
      id: 'kincony_kc868_a16', label: 'KC868-A16', board: 'esp32dev', platform: 'esp32',
      frameworkDefault: 'esp-idf', pcf8574: [{ id: 'outputs_1_8', address: '0x24' }, { id: 'inputs_1_8', address: '0x22' }],
    };
    const yaml = generateYAML({ profile, payload: {
      device_name: 'Test Node', framework: 'esp-idf', transport: 'wifi', network_mode: 'wifi',
      wifi_ssid: 'ssid', wifi_pass: 'pass', mqtt_host: '192.168.1.2',
      entities: [
        { key: 'relay_1', name: 'Relay 1', type: 'relay', source: 'OUT1', _resolvedExpander: { pcf8574: 'outputs_1_8', number: 0, mode: 'OUTPUT', inverted: true } },
        { key: 'di_1', name: 'DI 1', type: 'di', source: 'IN1', _resolvedExpander: { pcf8574: 'inputs_1_8', number: 0, mode: 'INPUT', inverted: true } },
      ],
    } });
    expect(yaml).toContain('name: "relay_1"');
    expect(yaml).toContain('name: "di_1"');
    expect((yaml.match(/internal: true/g) || []).length).toBe(0);
    expect(yaml).toContain('  topic_prefix:\n');
  });

  it('emits fixed DS18B20 ROM addresses instead of shuffle-prone indexes when provided', () => {
    const profile = {
      id: 'kincony_kc868_a16', label: 'KC868-A16', board: 'esp32dev', platform: 'esp32',
      frameworkDefault: 'esp-idf', i2c: { sda: 4, scl: 5, id: 'bus_a' },
    };
    const yaml = generateYAML({ profile, payload: {
      device_name: 'Test Node', framework: 'esp-idf', transport: 'wifi', network_mode: 'wifi',
      wifi_ssid: 'ssid', wifi_pass: 'pass', mqtt_host: '192.168.1.2',
      entities: [
        { key: 'ht_1', name: 'HT1', type: 'ds18b20', pin: 'GPIO32', address: '0x01020304050607A1' },
        { key: 'ht_2', name: 'HT2', type: 'ds18b20', pin: 'GPIO32', address: '01020304050607b2' },
        { key: 'ht_3', name: 'HT3', type: 'ds18b20', pin: 'GPIO32' },
      ],
    } });
    expect(yaml).toContain('address: 0x01020304050607a1');
    expect(yaml).toContain('address: 0x01020304050607b2');
    expect(yaml).toContain('index: 2');
    expect(yaml).not.toContain('index: 0');
    expect(yaml).not.toContain('index: 1');
  });

  it('maps a *_temp sht3x key to a compact *_hum key everywhere', () => {
    const profile = { id: 'p', label: 'P', board: 'esp32dev', platform: 'esp32', frameworkDefault: 'esp-idf', i2c: { sda: 4, scl: 5, id: 'bus_a' } };
    const yaml = generateYAML({ profile, payload: {
      device_name: 'sensor-node', framework: 'esp-idf', transport: 'wifi', network_mode: 'wifi',
      wifi_ssid: 'ssid', wifi_pass: 'pass', mqtt_host: '192.168.1.2',
      entities: [{ key: 'sht3x_temp', name: 'SHT3x', type: 'sht3x', bus_id: 'bus_a', address: '0x44' }],
    } });
    expect(yaml).toContain('name: "sht3x_temp"');
    expect(yaml).toContain('name: "sht3x_hum"');
    expect(yaml).toContain('topic: "elaris/sensor_node/tele/sht3x_hum"');
    expect(yaml).toContain('"key":"sht3x_hum"');
    expect(yaml).not.toContain('sht3x_temp_hum');
  });

  it('avoids humidity key collisions when both garage and garage_temp sht3x sensors exist', () => {
    const profile = { id: 'p', label: 'P', board: 'esp32dev', platform: 'esp32', frameworkDefault: 'esp-idf', i2c: { sda: 4, scl: 5, id: 'bus_a' } };
    const yaml = generateYAML({ profile, payload: {
      device_name: 'sensor-node', framework: 'esp-idf', transport: 'wifi', network_mode: 'wifi',
      wifi_ssid: 'ssid', wifi_pass: 'pass', mqtt_host: '192.168.1.2',
      entities: [
        { key: 'garage', name: 'Garage', type: 'sht3x', bus_id: 'bus_a', address: '0x44' },
        { key: 'garage_temp', name: 'Garage Temp', type: 'sht3x', bus_id: 'bus_a', address: '0x45' },
      ],
    } });
    // Unique ids, names and MQTT topics: garage -> garage_hum, garage_temp -> garage_temp_hum.
    expect((yaml.match(/id: garage_hum\b/g) || []).length).toBe(1);
    expect((yaml.match(/id: garage_temp_hum\b/g) || []).length).toBe(1);
    expect((yaml.match(/name: "garage_hum"/g) || []).length).toBe(1);
    expect((yaml.match(/name: "garage_temp_hum"/g) || []).length).toBe(1);
    expect((yaml.match(/topic: "elaris\/sensor_node\/tele\/garage_hum"/g) || []).length).toBe(1);
    expect((yaml.match(/topic: "elaris\/sensor_node\/tele\/garage_temp_hum"/g) || []).length).toBe(1);
    // Discovery config keys are unique too.
    const m = yaml.match(/payload: '(.*)'\n\s+retain: true/);
    expect(m).toBeTruthy();
    const cfg = JSON.parse(m[1].replace(/''/g, "'"));
    const keys = cfg.entities.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(['garage', 'garage_hum', 'garage_temp', 'garage_temp_hum']));
  });

  it('applies device / wifi / mqtt overrides into existing YAML', () => {
    const base = `esphome:\n  name: \"old_name\"\n  friendly_name: \"old_name\"\n\nwifi:\n  ssid: \"old_ssid\"\n  password: \"old_pass\"\n\nmqtt:\n  broker: 10.0.0.1\n`;
    const out = applyYamlOverrides(base, {
      device_name: 'new-node',
      wifi_ssid: 'new-ssid',
      wifi_pass: 'new-pass',
      mqtt_host: '192.168.1.50',
    });

    expect(out).toContain('name: "new-node"');
    expect(out).toContain('friendly_name: "new-node"');
    expect(out).toContain('ssid: "new-ssid"');
    expect(out).toContain('password: "new-pass"');
    expect(out).toContain('broker: 192.168.1.50');
  });
});
