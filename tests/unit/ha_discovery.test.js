import { describe, it, expect } from 'vitest';
import discovery from '../../src/integrations/discovery/ha_discovery.js';

const { parseHaDiscoveryMessage, mergeHaStateTopics, parseHaConfig } = discovery;

function parse(topic, payload) {
  return parseHaDiscoveryMessage({ topic, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) });
}

function byKey(result) {
  return Object.fromEntries(result.entities.map((e) => [e.key, e]));
}

describe('HA discovery parsing — failure reasons', () => {
  it('rejects invalid JSON', () => {
    expect(parse('homeassistant/sensor/n/obj/config', '{nope')).toEqual({ ok: false, reason: 'invalid_json' });
  });

  it('rejects non-object payloads', () => {
    expect(parse('homeassistant/sensor/n/obj/config', '[]')).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(parse('homeassistant/sensor/n/obj/config', 'null')).toEqual({ ok: false, reason: 'invalid_payload' });
  });

  it('rejects short topics', () => {
    expect(parse('homeassistant/sensor/config', { object_id: 'x' })).toEqual({ ok: false, reason: 'invalid_topic' });
  });

  it('rejects unsupported components', () => {
    const result = parse('homeassistant/camera/n/obj/config', { object_id: 'cam' });
    expect(result).toEqual({ ok: false, reason: 'unsupported_component', component: 'camera' });
  });

  it('rejects missing or "config" keys', () => {
    expect(parse('homeassistant/sensor/n/config/config', {})).toEqual({ ok: false, reason: 'no_key', component: 'sensor' });
  });

  it('rejects a missing device id', () => {
    // 4-part topic, no identifiers, empty node/object segments.
    expect(parse('homeassistant/sensor//config', { object_id: 'lonely' })).toEqual({
      ok: false,
      reason: 'no_device_id',
      component: 'sensor',
    });
  });

  it('reports no_topics for a cover without topics', () => {
    const result = parse('homeassistant/cover/n/blank/config', { object_id: 'blank' });
    expect(result).toEqual({ ok: false, reason: 'no_topics', component: 'cover' });
  });
});

describe('HA discovery parsing — identity', () => {
  it('derives key and device id from the payload and topic', () => {
    const result = parse('homeassistant/cover/node1/blind1/config', {
      unique_id: 'ignored_when_object_id_present',
      object_id: 'blind1',
      device: { identifiers: ['esp-abc'], name: 'Living Blind' },
      state_topic: 'zigbee/blind1/state',
    });
    expect(result).toMatchObject({ ok: true, component: 'cover', deviceId: 'esp-abc', key: 'blind1', friendlyName: 'Living Blind' });
  });

  it('falls back to the topic node id when identifiers are absent', () => {
    const result = parse('homeassistant/cover/node1/blind1/config', {
      object_id: 'blind1',
      state_topic: 'zigbee/blind1/state',
    });
    expect(result.deviceId).toBe('node1');
  });

  it('uses unique_id when object_id is missing', () => {
    const result = parse('homeassistant/switch/node1/relay/config', {
      unique_id: 'relay_unique',
      command_topic: 'zigbee/relay/set',
    });
    expect(result.key).toBe('relay_unique');
  });

  it('trims whitespace and turns empty topics into null', () => {
    const result = parse('homeassistant/switch/node1/relay/config', {
      object_id: 'relay',
      command_topic: '   ',
      state_topic: '  zigbee/relay/state  ',
    });
    const [facet] = result.entities;
    expect(facet.commandTopic).toBeNull();
    expect(facet.stateTopic).toBe('zigbee/relay/state');
  });
});

describe('HA discovery parsing — cover facets', () => {
  const topic = 'homeassistant/cover/node1/blind1/config';
  const payload = {
    object_id: 'blind1',
    device: { identifiers: ['esp-abc'] },
    command_topic: 'zigbee/blind1/set',
    state_topic: 'zigbee/blind1/state',
    payload_open: 'UP',
    payload_close: 'DOWN',
    payload_stop: 'HOLD',
  };

  it('produces a state facet plus open/close/stop commands', () => {
    const result = parse(topic, payload);
    expect(result.ok).toBe(true);
    expect(result.entities.map((e) => e.key)).toEqual(['blind1', 'blind1_open', 'blind1_close', 'blind1_stop']);

    const facets = byKey(result);
    expect(facets.blind1).toMatchObject({ type: 'di', group: 'state', stateTopic: 'zigbee/blind1/state', commandTopic: null });
    expect(facets.blind1_open).toMatchObject({ type: 'relay', group: 'state', commandTopic: 'zigbee/blind1/set', payload: 'UP', edge: true });
    expect(facets.blind1_close).toMatchObject({ type: 'relay', commandTopic: 'zigbee/blind1/set', payload: 'DOWN', edge: true });
    expect(facets.blind1_stop).toMatchObject({ type: 'relay', commandTopic: 'zigbee/blind1/set', payload: 'HOLD', edge: true });
  });

  it('uses the HA defaults when payload_* is missing', () => {
    const facets = byKey(parse(topic, { object_id: 'blind1', command_topic: 'c', state_topic: 's' }));
    expect(facets.blind1_open.payload).toBe('OPEN');
    expect(facets.blind1_close.payload).toBe('CLOSE');
    expect(facets.blind1_stop.payload).toBe('STOP');
  });

  it('stays read-only without a command topic', () => {
    const result = parse(topic, { object_id: 'blind1', state_topic: 's' });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({ key: 'blind1', type: 'di', commandTopic: null });
  });

  it('creates command facets when the state topic is missing', () => {
    const result = parse(topic, { object_id: 'blind1', command_topic: 'c' });
    expect(result.entities.map((e) => e.key)).toEqual(['blind1_open', 'blind1_close', 'blind1_stop']);
  });

  it('stores the facet role in ha_config._elaris', () => {
    const facets = byKey(parse(topic, payload));
    expect(facets.blind1_open.haConfig._elaris).toMatchObject({ role: 'open', io_type: 'relay', payload: 'UP', edge: true });
    expect(facets.blind1.haConfig._elaris).toMatchObject({ role: 'state', io_type: 'di' });
  });
});

describe('HA discovery parsing — climate facets', () => {
  const topic = 'homeassistant/climate/node1/hvac/config';

  it('keeps one facet when only the current temperature exists', () => {
    const result = parse(topic, { object_id: 'hvac', current_temperature_topic: 'hvac/temp' });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({ key: 'hvac', type: 'sensor', group: 'tele', stateTopic: 'hvac/temp' });
  });

  it('adds setpoint, mode read and mode commands', () => {
    const result = parse(topic, {
      object_id: 'hvac',
      current_temperature_topic: 'hvac/temp',
      temperature_command_topic: 'hvac/temp/set',
      temperature_state_topic: 'hvac/temp/state',
      mode_command_topic: 'hvac/mode/set',
      mode_state_topic: 'hvac/mode/state',
      modes: ['off', 'heat', 'cool'],
    });
    expect(result.ok).toBe(true);
    expect(result.entities.map((e) => e.key)).toEqual([
      'hvac', 'hvac_setpoint', 'hvac_mode', 'hvac_mode_heat', 'hvac_mode_cool', 'hvac_mode_off',
    ]);

    const facets = byKey(result);
    expect(facets.hvac_setpoint).toMatchObject({ type: 'ao', group: 'state', commandTopic: 'hvac/temp/set', stateTopic: 'hvac/temp/state' });
    expect(facets.hvac_mode).toMatchObject({ type: 'sensor', group: 'tele', stateTopic: 'hvac/mode/state' });
    expect(facets.hvac_mode_heat).toMatchObject({ type: 'relay', group: 'state', commandTopic: 'hvac/mode/set', payload: 'heat', edge: true });
    expect(facets.hvac_mode_off.payload).toBe('off');
  });

  it('only creates mode commands listed in modes', () => {
    const result = parse(topic, { object_id: 'hvac', mode_command_topic: 'hvac/mode/set', modes: ['off', 'heat'] });
    const keys = result.entities.map((e) => e.key);
    expect(keys).toEqual(['hvac_mode_heat', 'hvac_mode_off']);
    expect(keys).not.toContain('hvac_mode_cool');
  });
});

describe('HA discovery parsing — simple components', () => {
  it('keeps a single facet for a switch and passes payload_on/off through', () => {
    const result = parse('homeassistant/switch/node1/relay/config', {
      object_id: 'relay',
      command_topic: 'zigbee/relay/set',
      state_topic: 'zigbee/relay/state',
      payload_on: '1',
      payload_off: '0',
    });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toMatchObject({ key: 'relay', type: 'relay', group: 'state' });
    expect(result.entities[0].haConfig._elaris).toMatchObject({ role: 'entity', io_type: 'relay', payload_on: '1', payload_off: '0' });
  });

  it('maps each simple component to its IO type', () => {
    const cases = [
      ['sensor', 'sensor', 'tele'],
      ['binary_sensor', 'di', 'tele'],
      ['switch', 'relay', 'state'],
      ['number', 'ao', 'state'],
      ['light', 'relay', 'state'],
      ['fan', 'relay', 'state'],
    ];
    for (const [component, type, group] of cases) {
      const result = parse(`homeassistant/${component}/node1/entity/config`, { object_id: 'entity', state_topic: 's' });
      expect(result.entities[0]).toMatchObject({ key: 'entity', type, group });
    }
  });
});

describe('normalizeHaStatePayload', () => {
  const { normalizeHaStatePayload } = discovery;

  it('maps configured payload_on/off to ON/OFF', () => {
    const cfg = { payload_on: '1', payload_off: '0' };
    expect(normalizeHaStatePayload('1', cfg)).toBe('ON');
    expect(normalizeHaStatePayload('0', cfg)).toBe('OFF');
    expect(normalizeHaStatePayload('7', cfg)).toBe('7');
  });

  it('applies cover defaults when the payload omits state_open/state_closed', () => {
    const cfg = { _elaris: { component: 'cover' } };
    expect(normalizeHaStatePayload('open', cfg)).toBe('ON');
    expect(normalizeHaStatePayload('closed', cfg)).toBe('OFF');
    expect(normalizeHaStatePayload('opening', cfg)).toBe('ON');
    expect(normalizeHaStatePayload('closing', cfg)).toBe('OFF');
  });

  it('honours explicit cover state payloads', () => {
    const cfg = { state_open: 'UP', state_closed: 'DOWN', _elaris: { component: 'cover' } };
    expect(normalizeHaStatePayload('UP', cfg)).toBe('ON');
    expect(normalizeHaStatePayload('DOWN', cfg)).toBe('OFF');
  });

  it('extracts the state field from a JSON payload', () => {
    expect(normalizeHaStatePayload('{"state":"ON"}', {})).toBe('ON');
  });

  it('leaves climate mode payloads as text', () => {
    expect(normalizeHaStatePayload('heat', {})).toBe('heat');
    expect(normalizeHaStatePayload('off', {})).toBe('off');
  });

  it('returns the raw value when a value_template is set', () => {
    expect(normalizeHaStatePayload('1', { value_template: '{{ value_json.x }}' })).toBe('1');
  });

  it('returns the trimmed value without a config', () => {
    expect(normalizeHaStatePayload('  ON  ', null)).toBe('ON');
  });
});

describe('mergeHaStateTopics', () => {
  it('dedupes by device/group/key with approved winning over pending', () => {
    const pending = [{ device_id: 'd1', group_name: 'state', key: 'k', state_topic: 'old', ha_config: '{"a":1}' }];
    const approved = [{ device_id: 'd1', group_name: 'state', key: 'k', state_topic: 'new', ha_config: '{"a":2}' }];
    const merged = mergeHaStateTopics(pending, approved);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ state_topic: 'new', ha_config: { a: 2 } });
  });

  it('drops rows without a state topic and survives corrupt JSON', () => {
    const merged = mergeHaStateTopics(
      [{ device_id: 'd1', group_name: 'tele', key: 'a', state_topic: null, ha_config: null }],
      [{ device_id: 'd2', group_name: 'tele', key: 'b', state_topic: 's', ha_config: '{broken' }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].ha_config).toBeNull();
  });

  it('parses string configs and passes objects through', () => {
    expect(parseHaConfig('{"x":1}')).toEqual({ x: 1 });
    expect(parseHaConfig({ x: 2 })).toEqual({ x: 2 });
    expect(parseHaConfig('nope')).toBeNull();
    expect(parseHaConfig(null)).toBeNull();
  });
});
