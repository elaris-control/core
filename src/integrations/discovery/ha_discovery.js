'use strict';

// Pure HA discovery parsing. No DB, no I/O.
// One discovery message → one or more ELARIS "facets", each a normal IO row.
// See docs/modules/ha_discovery.md for the spec and the invariants.

const { HA_SUPPORTED_COMPONENTS, HA_COMPONENT_GROUP, HA_COMPONENT_TYPE } = require('../../mqtt_topics');

const COVER_DEFAULTS = {
  payload_open: 'OPEN',
  payload_close: 'CLOSE',
  payload_stop: 'STOP',
};

const CLIMATE_DEFAULT_MODES = ['off', 'heat', 'cool', 'auto', 'dry', 'fan_only'];
const CLIMATE_MODELED_MODES = ['heat', 'cool', 'off'];

function topicValue(value) {
  const str = String(value == null ? '' : value).trim();
  return str || null;
}

function parseHaConfig(raw) {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function haMetaFromConfig(raw) {
  const cfg = parseHaConfig(raw);
  const meta = cfg && typeof cfg === 'object' ? cfg._elaris : null;
  return meta && typeof meta === 'object' ? meta : null;
}

// ── HA state normalization ──────────────────────────────────────────────────
// Converts raw HA payloads to values ELARIS understands.
// Handled: top-level JSON { state } extraction, payload_on/off, state_on/off,
//   cover state_open/state_closed (with HA defaults).
// NOT handled: value_template (Jinja2), nested JSON attribute paths,
//   brightness/color/position sub-attributes. Raw payload is stored unchanged.
function normalizeHaStatePayload(raw, haConfig) {
  const str = String(raw == null ? '' : raw).trim();
  if (!haConfig || typeof haConfig !== 'object') return str;

  // value_template present: we cannot evaluate Jinja2 — return raw
  if (haConfig.value_template) return str;

  // JSON payload: extract the `state` field (common for lights, climate)
  if (str.startsWith('{')) {
    try {
      const obj = JSON.parse(str);
      if (typeof obj === 'object' && obj !== null && 'state' in obj) {
        return String(obj.state);
      }
    } catch (_) {}
  }

  const onVals = [haConfig.payload_on, haConfig.state_on, haConfig.state_open, haConfig.state_opening]
    .filter((v) => v != null)
    .map(String);
  const offVals = [haConfig.payload_off, haConfig.state_off, haConfig.state_closed, haConfig.state_closing]
    .filter((v) => v != null)
    .map(String);

  // HA cover defaults (state_open: "open", state_closed: "closed", ...) are often not
  // present in the discovery payload, so apply them for cover facets.
  if (haConfig._elaris && haConfig._elaris.component === 'cover') {
    if (onVals.length === 0) onVals.push('open', 'opening');
    if (offVals.length === 0) offVals.push('closed', 'closing');
  }

  if (onVals.length === 0) onVals.push('ON');
  if (offVals.length === 0) offVals.push('OFF');

  if (onVals.includes(str)) return 'ON';
  if (offVals.includes(str)) return 'OFF';
  return str;
}

function deriveKey(cfg, parts) {  const objectId = parts[parts.length - 2];
  const key = String(cfg.object_id || cfg.unique_id || objectId || '').trim();
  if (!key || key === 'config') return null;
  return key;
}

function deriveDeviceId(cfg, parts, objectId) {
  let deviceId = null;
  const identifiers = cfg.device?.identifiers;
  if (Array.isArray(identifiers) && identifiers.length > 0) {
    deviceId = String(identifiers[0] ?? '').trim();
  }
  if (!deviceId && parts.length >= 5) deviceId = String(parts[2] || '').trim();
  if (!deviceId) deviceId = String(parts[2] || objectId || '').trim();
  return deviceId || null;
}

function makeFacet({ key, group, ioType, component, commandTopic = null, stateTopic = null, role, payload = null, edge = false, payloadOn = null, payloadOff = null, cfg }) {
  const elaris = { role, io_type: ioType, edge: !!edge };
  if (component) elaris.component = String(component);
  if (payload != null) elaris.payload = String(payload);
  if (payloadOn != null) elaris.payload_on = String(payloadOn);
  if (payloadOff != null) elaris.payload_off = String(payloadOff);

  return {
    key,
    group,
    type: ioType,
    role,
    commandTopic: topicValue(commandTopic),
    stateTopic: topicValue(stateTopic),
    payload: payload == null ? null : String(payload),
    edge: !!edge,
    haConfig: { ...cfg, _elaris: elaris },
  };
}

function coverFacets(cfg, key, component) {
  const group = HA_COMPONENT_GROUP[component] || 'state';
  const commandTopic = topicValue(cfg.command_topic);
  const facets = [];

  // The state facet keeps the base key so an already approved cover keeps its row.
  const stateTopic = topicValue(cfg.state_topic);
  if (stateTopic) {
    facets.push(makeFacet({ key, group, ioType: 'di', stateTopic, role: 'state', cfg, component }));
  }

  if (commandTopic) {
    facets.push(makeFacet({
      key: `${key}_open`, group, ioType: 'relay', commandTopic, role: 'open',
      payload: cfg.payload_open ?? COVER_DEFAULTS.payload_open, edge: true, cfg, component,
    }));
    facets.push(makeFacet({
      key: `${key}_close`, group, ioType: 'relay', commandTopic, role: 'close',
      payload: cfg.payload_close ?? COVER_DEFAULTS.payload_close, edge: true, cfg, component,
    }));
    facets.push(makeFacet({
      key: `${key}_stop`, group, ioType: 'relay', commandTopic, role: 'stop',
      payload: cfg.payload_stop ?? COVER_DEFAULTS.payload_stop, edge: true, cfg, component,
    }));
  }

  return facets;
}

function climateFacets(cfg, key, component) {
  const teleGroup = HA_COMPONENT_GROUP[component] || 'tele';
  const facets = [];

  // The temperature facet keeps the base key (today's behaviour).
  const tempTopic = topicValue(cfg.current_temperature_topic ?? cfg.state_topic);
  if (tempTopic) {
    facets.push(makeFacet({ key, group: teleGroup, ioType: 'sensor', stateTopic: tempTopic, role: 'state', cfg, component }));
  }

  const setpointCommand = topicValue(cfg.temperature_command_topic);
  const setpointState = topicValue(cfg.temperature_state_topic);
  if (setpointCommand || setpointState) {
    facets.push(makeFacet({
      key: `${key}_setpoint`, group: 'state', ioType: 'ao',
      commandTopic: setpointCommand, stateTopic: setpointState, role: 'setpoint', cfg, component,
    }));
  }

  const modeState = topicValue(cfg.mode_state_topic);
  if (modeState) {
    facets.push(makeFacet({ key: `${key}_mode`, group: teleGroup, ioType: 'sensor', stateTopic: modeState, role: 'mode_state', cfg, component }));
  }

  const modeCommand = topicValue(cfg.mode_command_topic);
  if (modeCommand) {
    const modes = Array.isArray(cfg.modes) && cfg.modes.length > 0
      ? cfg.modes.map((m) => String(m || '').trim().toLowerCase()).filter(Boolean)
      : CLIMATE_DEFAULT_MODES;
    for (const mode of CLIMATE_MODELED_MODES) {
      if (!modes.includes(mode)) continue;
      facets.push(makeFacet({
        key: `${key}_mode_${mode}`, group: 'state', ioType: 'relay',
        commandTopic: modeCommand, role: `mode_${mode}`, payload: mode, edge: true, cfg,
      }));
    }
  }

  return facets;
}

function simpleFacets(cfg, key, component) {
  const commandTopic = topicValue(cfg.command_topic);
  const stateTopic = topicValue(cfg.state_topic);
  const ioType = HA_COMPONENT_TYPE[component] || 'sensor';
  return [makeFacet({
    key,
    group: HA_COMPONENT_GROUP[component] || 'tele',
    ioType,
    commandTopic,
    stateTopic,
    role: 'entity',
    payloadOn: cfg.payload_on,
    payloadOff: cfg.payload_off,
    cfg,
    component,
  })];
}

function buildFacets(component, cfg, key) {
  if (component === 'cover') return coverFacets(cfg, key, component);
  if (component === 'climate') return climateFacets(cfg, key, component);
  return simpleFacets(cfg, key, component);
}

/**
 * Parse one `homeassistant/.../config` message into ELARIS facets.
 * @returns {{ok: true, component: string, deviceId: string, key: string, friendlyName: string|null, entities: object[]}
 *          | {ok: false, reason: string, component?: string}}
 */
function parseHaDiscoveryMessage({ topic, payload } = {}) {
  let cfg;
  try {
    cfg = JSON.parse(payload);
  } catch (_) {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return { ok: false, reason: 'invalid_payload' };
  }

  const parts = String(topic || '').split('/');
  if (parts.length < 4) return { ok: false, reason: 'invalid_topic' };

  const component = String(parts[1] || '');
  if (!HA_SUPPORTED_COMPONENTS.has(component)) {
    return { ok: false, reason: 'unsupported_component', component };
  }

  const key = deriveKey(cfg, parts);
  if (!key) return { ok: false, reason: 'no_key', component };

  const deviceId = deriveDeviceId(cfg, parts, parts[parts.length - 2]);
  if (!deviceId) return { ok: false, reason: 'no_device_id', component };

  const entities = buildFacets(component, cfg, key);
  if (entities.length === 0) return { ok: false, reason: 'no_topics', component };

  return {
    ok: true,
    component,
    deviceId,
    key,
    friendlyName: cfg.device?.name ? String(cfg.device.name) : null,
    entities,
  };
}

/**
 * Merge HA state-topic rows: pending first, approved last (approved wins).
 * Pure — the caller passes the DB rows.
 */
function mergeHaStateTopics(pendingRows = [], ioRows = []) {
  const seen = new Map();
  for (const row of [...(Array.isArray(pendingRows) ? pendingRows : []), ...(Array.isArray(ioRows) ? ioRows : [])]) {
    if (!row || !row.state_topic) continue;
    seen.set(`${row.device_id}:${row.group_name}:${row.key}`, row);
  }
  return Array.from(seen.values()).map((row) => ({
    ...row,
    ha_config: parseHaConfig(row.ha_config),
  }));
}

module.exports = {
  parseHaDiscoveryMessage,
  mergeHaStateTopics,
  parseHaConfig,
  haMetaFromConfig,
  normalizeHaStatePayload,
  // exported for tests
  buildFacets,
  COVER_DEFAULTS,
  CLIMATE_MODELED_MODES,
};
