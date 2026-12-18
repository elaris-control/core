'use strict';
// public/js/floorplan_helpers.js — pure helpers for the Floor Plan page.
// Loaded in the browser (window.FloorplanHelpers) and importable in Node tests.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FloorplanHelpers = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  var MAX_FLOORS = 8;
  var MAX_MARKERS = 200;
  var MAX_SHAPES = 80;
  var MAX_BACKGROUND_CHARS = 240 * 1024;
  var BACKGROUND_RE = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/i;
  var COLOR_RE = /^#[0-9a-f]{6}$/i;
  var ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
  var BG_FITS = ['stretch', 'contain', 'cover'];
  var MAX_SCENES_PER_FLOOR = 20;
  var MIN_ZOOM = 1;
  var MAX_ZOOM = 4;
  var SNAP_STEP = 0.05;
  var DEFAULT_COLORS = {
    room: '#1d8cff',
    label: '#94a3b8',
    line: '#94a3b8'
  };
  var STALE_MS = 2 * 60 * 1000;

  function clamp01(value, fallback) {
    var fb = fallback === undefined ? 0.5 : fallback;
    var n = Number(value);
    if (!Number.isFinite(n)) return fb;
    return Math.max(0, Math.min(1, n));
  }
  function round4(value) { return Math.round(value * 10000) / 10000; }
  function clampRange(value, min, max, fallback) {
    var n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }
  function sanitizeBackground(value) {
    if (typeof value !== 'string') return null;
    if (value.length > MAX_BACKGROUND_CHARS) return null;
    if (!BACKGROUND_RE.test(value)) return null;
    return value;
  }
  function sanitizeColor(value) {
    if (typeof value !== 'string') return null;
    var trimmed = value.trim();
    return COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : null;
  }
  function sanitizeLabel(value, maxLength) {
    if (value === null || value === undefined) return null;
    var text = String(value).trim().slice(0, maxLength || 60);
    return text || null;
  }
  function makeUniqueId(rawValue, prefix, index, seen) {
    var id = rawValue === null || rawValue === undefined
      ? ''
      : String(rawValue).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!id || !ID_RE.test(id) || seen.has(id)) {
      var n = index + 1;
      do {
        id = prefix + '-' + n;
        n += 1;
      } while (seen.has(id));
    }
    seen.add(id);
    return id;
  }
  function sanitizeMarkers(rawMarkers) {
    var markers = [];
    var seen = new Set();
    var list = Array.isArray(rawMarkers) ? rawMarkers.slice(0, MAX_MARKERS) : [];
    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      var ioId = Number(raw && raw.io_id);
      if (!Number.isInteger(ioId) || ioId <= 0 || seen.has(ioId)) continue;
      seen.add(ioId);
      markers.push({
        io_id: ioId,
        x: round4(clamp01(raw && raw.x)),
        y: round4(clamp01(raw && raw.y)),
        label: sanitizeLabel(raw && raw.label, 60)
      });
    }
    return markers;
  }
  function sanitizeShapes(rawShapes) {
    var out = [];
    var seen = new Set();
    var list = Array.isArray(rawShapes) ? rawShapes.slice(0, MAX_SHAPES) : [];
    list.forEach(function (raw, index) {
      if (!raw || typeof raw !== 'object') return;
      var type = String(raw.type || '').trim().toLowerCase();
      if (['room', 'label', 'line'].indexOf(type) < 0) return;
      var id = makeUniqueId(raw.id, 'shape', index, seen);
      var color = sanitizeColor(raw.color);
      var label = sanitizeLabel(raw.label, 60);
      if (type === 'room') {
        var x = clamp01(raw.x);
        var y = clamp01(raw.y);
        var w = clampRange(raw.w, 0.02, Math.max(0.02, 1 - x), 0.3);
        var h = clampRange(raw.h, 0.02, Math.max(0.02, 1 - y), 0.2);
        out.push({ id: id, type: type, x: round4(x), y: round4(y), w: round4(w), h: round4(h), label: label, color: color });
      } else if (type === 'label') {
        out.push({ id: id, type: type, x: round4(clamp01(raw.x)), y: round4(clamp01(raw.y)), label: label, color: color });
      } else {
        out.push({
          id: id,
          type: type,
          x1: round4(clamp01(raw.x1, 0.2)),
          y1: round4(clamp01(raw.y1, 0.2)),
          x2: round4(clamp01(raw.x2, 0.8)),
          y2: round4(clamp01(raw.y2, 0.8)),
          color: color
        });
      }
    });
    return out;
  }
  function sanitizeBgFit(value) {
    var fit = String(value == null ? '' : value).trim().toLowerCase();
    return BG_FITS.indexOf(fit) >= 0 ? fit : 'stretch';
  }
  function sanitizeSceneIds(value) {
    var out = [];
    var seen = {};
    var list = Array.isArray(value) ? value.slice(0, MAX_SCENES_PER_FLOOR) : [];
    for (var i = 0; i < list.length; i++) {
      var id = Number(list[i]);
      if (!Number.isInteger(id) || id <= 0 || seen[id]) continue;
      seen[id] = true;
      out.push(id);
    }
    return out;
  }
  function sanitizeFloor(raw, index, usedFloorIds) {
    var src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    var name = (src.name != null ? String(src.name) : src.title != null ? String(src.title) : '')
      .trim().slice(0, 80) || ('Floor ' + (index + 1));
    var id = makeUniqueId(src.id, 'floor', index, usedFloorIds);
    return {
      id: id,
      name: name,
      background: sanitizeBackground(src.background),
      bg_fit: sanitizeBgFit(src.bg_fit),
      markers: sanitizeMarkers(src.markers),
      shapes: sanitizeShapes(src.shapes),
      scenes: sanitizeSceneIds(src.scenes)
    };
  }
  function sanitizeLayout(input) {
    var src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    var hasFloors = Array.isArray(src.floors) && src.floors.length > 0;
    var rawFloors = hasFloors
      ? src.floors.slice(0, MAX_FLOORS)
      : [{
        name: src.title != null ? src.title : 'Floor Plan',
        background: src.background,
        markers: src.markers,
        shapes: src.shapes
      }];
    var usedFloorIds = new Set();
    var floors = rawFloors.map(function (floor, index) { return sanitizeFloor(floor, index, usedFloorIds); });
    return { version: 2, floors: floors };
  }
  function defaultLayout() {
    return { version: 2, floors: [{ id: 'floor-1', name: 'Floor Plan', background: null, bg_fit: 'stretch', markers: [], shapes: [], scenes: [] }] };
  }
  function newFloorId(floors) {
    var used = {};
    (floors || []).forEach(function (f) { used[String(f && f.id || '')] = true; });
    var n = (floors || []).length + 1;
    var id = 'floor-' + n;
    while (used[id]) { n += 1; id = 'floor-' + n; }
    return id;
  }
  function newShapeId(floor, prefix) {
    var used = {};
    ((floor && floor.shapes) || []).forEach(function (s) { used[String(s && s.id || '')] = true; });
    var base = prefix || 'shape';
    var n = ((floor && floor.shapes && floor.shapes.length) || 0) + 1;
    var id = base + '-' + n;
    while (used[id]) { n += 1; id = base + '-' + n; }
    return id;
  }
  function findFloorIndexForIo(layout, ioId) {
    var id = Number(ioId);
    var floors = (layout && Array.isArray(layout.floors)) ? layout.floors : [];
    for (var i = 0; i < floors.length; i++) {
      var markers = floors[i].markers || [];
      if (markers.some(function (m) { return Number(m.io_id) === id; })) return i;
    }
    return -1;
  }

  // ── IO classification & display ─────────────────────────────────────────────
  function parseHaConfig(io) {
    var raw = io && io.ha_config;
    if (raw == null) return null;
    if (typeof raw === 'object') return raw;
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) { return null; }
  }
  function haMeta(io) {
    var cfg = parseHaConfig(io);
    return cfg && cfg._elaris && typeof cfg._elaris === 'object' ? cfg._elaris : null;
  }
  function haConfig(io) { return parseHaConfig(io) || {}; }
  function componentOf(io) {
    var meta = haMeta(io);
    return String((meta && meta.component) || (io && io.ha_component) || '').trim().toLowerCase();
  }
  function roleOf(io) {
    var meta = haMeta(io);
    return String((meta && meta.role) || '').trim().toLowerCase();
  }
  function normType(io) { return String(io && io.type || '').trim().toLowerCase(); }
  function ioName(io) { return String(io && (io.name || io.key) || ('IO #' + (io && io.id))); }
  function isCoverState(io) { return componentOf(io) === 'cover' && roleOf(io) === 'state'; }
  function isCoverCommand(io) {
    return componentOf(io) === 'cover' && ['open', 'close', 'stop'].indexOf(roleOf(io)) >= 0;
  }
  function isClimateSetpoint(io) { return componentOf(io) === 'climate' && roleOf(io) === 'setpoint'; }
  function isClimateModeCommand(io) {
    return componentOf(io) === 'climate' && /^mode_/.test(roleOf(io));
  }
  function isOutput(io) {
    var t = normType(io);
    return ['relay', 'do', 'ao', 'analog_out', 'analog_output', 'dimmer', 'pwm', 'switch', 'digital_output'].indexOf(t) >= 0;
  }
  function isAnalog(io) {
    var t = normType(io);
    var k = String(io && io.key || '').toLowerCase();
    if (isClimateSetpoint(io)) return true;
    return t === 'ao' || t === 'dimmer' || t === 'analog_out' || t === 'analog_output' || t === 'pwm' || k.indexOf('ao_') === 0;
  }
  function isBinary(io) {
    var t = normType(io);
    var k = String(io && io.key || '').toLowerCase();
    var n = String(io && io.name || '').toLowerCase();
    if (isCoverState(io)) return true;
    if (['relay', 'do', 'switch', 'digital_output'].indexOf(t) >= 0) return true;
    if (t === 'di' || t === 'binary_sensor') return true;
    return k.indexOf('relay') === 0 || k.indexOf('di_') === 0 || n.indexOf('switch') >= 0;
  }
  function ioUnit(io) {
    if (isClimateSetpoint(io)) return '\u00b0C';
    if (io && io.unit) return String(io.unit);
    var k = String(io && io.key || '').toLowerCase();
    var n = String(io && io.name || '').toLowerCase();
    if (isAnalog(io)) return '%';
    if (k.indexOf('hum') >= 0 || n.indexOf('hum') >= 0) return '%';
    if (k.indexOf('temp') >= 0 || k.indexOf('ht_') >= 0 || n.indexOf('temp') >= 0) return '\u00b0C';
    if (k.indexOf('lux') >= 0 || k.indexOf('illum') >= 0 || n.indexOf('lux') >= 0 || n.indexOf('illum') >= 0) return 'lx';
    return '';
  }
  function markerIcon(io) {
    var comp = componentOf(io);
    var role = roleOf(io);
    var k = String(io && io.key || '').toLowerCase();
    var n = String(io && io.name || '').toLowerCase();
    if (isCoverState(io) || isCoverCommand(io) || comp === 'cover') return '\ud83e\uddbe';
    if (isClimateSetpoint(io) || comp === 'climate') return '\ud83c\udf21\ufe0f';
    if (isAnalog(io)) return '\ud83c\udf9a\ufe0f';
    if (isBinary(io) && ['relay', 'do', 'switch', 'light'].indexOf(normType(io)) >= 0) return '\ud83d\udca1';
    if (comp === 'light') return '\ud83d\udca1';
    if (isBinary(io)) return '\ud83d\udd0c';
    if (n.indexOf('temp') >= 0 || k.indexOf('temp') >= 0 || k.indexOf('ht_') >= 0) return '\ud83c\udf21\ufe0f';
    if (n.indexOf('hum') >= 0 || k.indexOf('hum') >= 0) return '\ud83d\udca7';
    if (n.indexOf('lux') >= 0 || n.indexOf('illum') >= 0 || k.indexOf('lux') >= 0) return '\u2600\ufe0f';
    if (n.indexOf('power') >= 0 || n.indexOf('watt') >= 0) return '\u26a1';
    if (role === 'entity' && comp === 'switch') return '\ud83d\udd0c';
    return '\ud83d\udcca';
  }
  function markerLabel(m, io) { return (m && m.label) ? m.label : ioName(io); }
  function isOn(io, raw) {
    if (!isBinary(io)) return false;
    var u = String(raw == null ? '' : raw).toUpperCase();
    return u === 'ON' || u === '1' || u === 'TRUE' || u === 'YES' || u === 'OPEN' || u === 'OPENING';
  }
  function formatValue(io, raw) {
    if (raw === undefined || raw === null || raw === '') return '\u2014';
    if (isCoverState(io)) {
      var cu = String(raw).trim().toUpperCase();
      var open = cu === 'ON' || cu === '1' || cu === 'TRUE' || cu === 'YES' || cu === 'OPEN' || cu === 'OPENING';
      return open ? 'Open' : 'Closed';
    }
    if (isBinary(io)) {
      var u = String(raw).toUpperCase();
      return (u === 'ON' || u === '1' || u === 'TRUE' || u === 'YES') ? 'ON' : 'OFF';
    }
    var num = Number(raw);
    if (!Number.isFinite(num)) return String(raw);
    var unit = ioUnit(io);
    if (isAnalog(io) && !unit) unit = '%';
    var abs = Math.abs(num);
    var dec = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
    var text = num.toLocaleString(undefined, { maximumFractionDigits: dec });
    return text + (unit ? ' ' + unit : '');
  }
  function isStaleState(ts, now, maxAgeMs) {
    var n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return false;
    var limit = Number.isFinite(Number(maxAgeMs)) ? Number(maxAgeMs) : STALE_MS;
    return ((Number(now) || Date.now()) - n) > limit;
  }
  function formatLastUpdated(ts, now) {
    var n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return '';
    var current = Number(now) || Date.now();
    var diff = Math.max(0, current - n);
    if (diff < 5000) return 'just now';
    if (diff < 60000) return Math.floor(diff / 1000) + 's ago';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    return Math.floor(diff / 86400000) + 'd ago';
  }

  // ── HA facet sibling resolution ─────────────────────────────────────────────
  function stripFacetSuffix(key) {
    return String(key || '').replace(/_(open|close|stop|setpoint|mode_heat|mode_cool|mode_off|mode|state)$/i, '');
  }
  function baseKeyFor(io) {
    var key = String(io && io.key || '');
    var role = roleOf(io);
    if (role === 'state' || role === 'entity') return key;
    if (role === 'open' || role === 'close' || role === 'stop') return key.replace(/_(open|close|stop)$/i, '');
    if (role === 'setpoint') return key.replace(/_setpoint$/i, '');
    if (role === 'mode_state') return key.replace(/_mode$/i, '');
    if (/^mode_/.test(role)) return key.replace(/_mode_[a-z_]+$/i, '');
    return stripFacetSuffix(key);
  }
  function findSiblingFacets(ios, io) {
    var out = { cover: null, setpoint: null, modes: {}, modeState: null };
    if (!io || !Array.isArray(ios)) return out;
    var comp = componentOf(io);
    if (comp !== 'cover' && comp !== 'climate') return out;
    var base = baseKeyFor(io);
    var device = String(io.device_id || '');
    ios.forEach(function (other) {
      if (!other || String(other.device_id || '') !== device) return;
      if (baseKeyFor(other) !== base) return;
      var role = roleOf(other);
      if (comp === 'cover') {
        if (!out.cover) out.cover = {};
        if (role === 'open') out.cover.open = other;
        else if (role === 'close') out.cover.close = other;
        else if (role === 'stop') out.cover.stop = other;
      } else {
        if (role === 'setpoint') out.setpoint = other;
        else if (role === 'mode_state') out.modeState = other;
        else if (role === 'mode_heat') { out.modes = out.modes || {}; out.modes.heat = other; }
        else if (role === 'mode_cool') { out.modes = out.modes || {}; out.modes.cool = other; }
        else if (role === 'mode_off') { out.modes = out.modes || {}; out.modes.off = other; }
      }
    });
    return out;
  }
  function setpointRange(io) {
    var cfg = haConfig(io);
    var min = Number(cfg.min_temp);
    var max = Number(cfg.max_temp);
    if (!Number.isFinite(min) || min < -50 || min > 60) min = 7;
    if (!Number.isFinite(max) || max > 80 || max <= min) max = 35;
    var step = Number(cfg.target_temp_step);
    if (!Number.isFinite(step) || step <= 0) step = 0.5;
    return { min: min, max: max, step: step };
  }
  function collectFloorLights(floor, ios) {
    var byId = {};
    (ios || []).forEach(function (io) { if (io) byId[Number(io.id)] = io; });
    var seen = {};
    var out = [];
    ((floor && floor.markers) || []).forEach(function (m) {
      var id = Number(m && m.io_id);
      if (!id || seen[id]) return;
      var io = byId[id];
      if (!io) return;
      if (!isOutput(io)) return;
      var comp = componentOf(io);
      if (comp === 'climate' || comp === 'cover') return;
      if (isClimateSetpoint(io) || isCoverCommand(io)) return;
      if (!(isBinary(io) || isAnalog(io))) return;
      seen[id] = true;
      out.push(io);
    });
    return out;
  }
  function lightOffValue(io) { return isAnalog(io) ? '0' : 'OFF'; }

  // ── View helpers (zoom/pan/snap) ────────────────────────────────────────────
  function clampZoom(scale) {
    var n = Number(scale);
    if (!Number.isFinite(n)) return 1;
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, n));
  }
  function clampView(view, width, height) {
    var scale = clampZoom(view && view.scale);
    var w = Number(width) || 0;
    var h = Number(height) || 0;
    var minTx = -(scale - 1) * w;
    var minTy = -(scale - 1) * h;
    var tx = Number(view && view.tx) || 0;
    var ty = Number(view && view.ty) || 0;
    tx = Math.max(minTx, Math.min(0, tx));
    ty = Math.max(minTy, Math.min(0, ty));
    return { scale: scale, tx: tx, ty: ty };
  }
  function zoomAtPoint(view, nextScale, px, py, width, height) {
    var prev = clampView(view, width, height);
    var scale = clampZoom(nextScale);
    var ratio = scale / prev.scale;
    var tx = px - (px - prev.tx) * ratio;
    var ty = py - (py - prev.ty) * ratio;
    return clampView({ scale: scale, tx: tx, ty: ty }, width, height);
  }
  function pinchDistance(a, b) {
    var dx = Number(a && a.x || 0) - Number(b && b.x || 0);
    var dy = Number(a && a.y || 0) - Number(b && b.y || 0);
    return Math.sqrt(dx * dx + dy * dy);
  }
  function pinchMidpoint(a, b) {
    return {
      x: (Number(a && a.x || 0) + Number(b && b.x || 0)) / 2,
      y: (Number(a && a.y || 0) + Number(b && b.y || 0)) / 2
    };
  }
  function snapValue(value, enabled, step) {
    var v = clamp01(value);
    if (!enabled) return round4(v);
    var s = Number(step) > 0 ? Number(step) : SNAP_STEP;
    return round4(clamp01(Math.round(v / s) * s));
  }
  function clampShapeToStage(shape) {
    if (!shape || typeof shape !== 'object') return shape;
    if (shape.type === 'room') {
      var x = clamp01(shape.x);
      var y = clamp01(shape.y);
      var w = clampRange(shape.w, 0.02, Math.max(0.02, 1 - x), 0.3);
      var h = clampRange(shape.h, 0.02, Math.max(0.02, 1 - y), 0.2);
      shape.x = round4(x); shape.y = round4(y); shape.w = round4(w); shape.h = round4(h);
    } else if (shape.type === 'label') {
      shape.x = round4(clamp01(shape.x)); shape.y = round4(clamp01(shape.y));
    } else if (shape.type === 'line') {
      shape.x1 = round4(clamp01(shape.x1, 0.2)); shape.y1 = round4(clamp01(shape.y1, 0.2));
      shape.x2 = round4(clamp01(shape.x2, 0.8)); shape.y2 = round4(clamp01(shape.y2, 0.8));
    }
    return shape;
  }
  function parseDeepLinkSearch(search) {
    var params = new URLSearchParams(String(search || ''));
    var ioId = Number(params.get('io'));
    return {
      ioId: Number.isInteger(ioId) && ioId > 0 ? ioId : null,
      floorId: params.get('floor') || null
    };
  }
  function cloneFloor(floor, newId, name) {
    var src = floor && typeof floor === 'object' ? floor : {};
    return {
      id: newId || src.id || 'floor-1',
      name: String(name || ((src.name || 'Floor') + ' copy')).slice(0, 80),
      background: sanitizeBackground(src.background),
      bg_fit: sanitizeBgFit(src.bg_fit),
      markers: sanitizeMarkers(src.markers),
      shapes: sanitizeShapes(src.shapes),
      scenes: sanitizeSceneIds(src.scenes)
    };
  }

  // ── Rooms, alerts, climate state, sparkline ─────────────────────────────────
  function pointInRoom(room, point) {
    if (!room || room.type !== 'room' || !point) return false;
    var x = Number(point.x), y = Number(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    return x >= room.x && x <= room.x + room.w && y >= room.y && y <= room.y + room.h;
  }
  function markersInRoom(room, floor) {
    return ((floor && floor.markers) || []).filter(function (m) { return pointInRoom(room, m); });
  }
  function isAlarmLike(io) {
    if (!io) return false;
    var binary = isBinary(io) || normType(io) === 'di' || normType(io) === 'binary_sensor';
    if (!binary) return false;
    var s = (String(io.key || '') + ' ' + String(io.name || '') + ' ' + componentOf(io)).toLowerCase();
    return /(leak|flood|smoke|gas|alarm|fire|carbon|intrusion|panic)/.test(s);
  }
  function isInputActive(io, raw) {
    if (!io || isOutput(io)) return false;
    if (isCoverState(io) || componentOf(io) === 'cover' || componentOf(io) === 'climate') return false;
    var t = normType(io);
    if (!(t === 'di' || t === 'binary_sensor' || componentOf(io) === 'binary_sensor')) return false;
    return isOn(io, raw);
  }
  function climateModeOf(io, ios, states) {
    if (!io) return '';
    if (componentOf(io) !== 'climate') return '';
    if (roleOf(io) !== 'state' && !isClimateSetpoint(io)) return '';
    var facets = findSiblingFacets(ios, io);
    if (!facets.modeState) return '';
    var raw = states ? states[facets.modeState.id] : '';
    return String(raw == null ? '' : raw).trim().toLowerCase();
  }
  function roomSummary(room, floor, ios, states) {
    var out = { text: '', markers: [], ios: [], lightsTotal: 0, lightsOn: 0, alerts: 0 };
    if (!room || room.type !== 'room') return out;
    var byId = {};
    (ios || []).forEach(function (io) { if (io) byId[Number(io.id)] = io; });
    var markers = markersInRoom(room, floor);
    out.markers = markers;
    var temps = [], hums = [], lights = [];
    markers.forEach(function (m) {
      var io = byId[Number(m.io_id)];
      if (!io) return;
      out.ios.push(io);
      var raw = states ? states[io.id] : undefined;
      var comp = componentOf(io);
      var role = roleOf(io);
      if (isAlarmLike(io) && isOn(io, raw)) out.alerts += 1;
      if (comp === 'climate' && role === 'state') {
        var ct = Number(raw);
        if (raw !== '' && raw != null && Number.isFinite(ct)) temps.push(ct);
        return;
      }
      if (comp === 'climate') return;
      if (isCoverState(io) || comp === 'cover') return;
      if (isOutput(io)) {
        if (isBinary(io)) lights.push(isOn(io, raw));
        else if (isAnalog(io)) {
          var an = Number(raw);
          lights.push(Number.isFinite(an) && an > 0);
        }
        return;
      }
      if (isBinary(io)) return;
      var num = Number(raw);
      if (raw === '' || raw == null || !Number.isFinite(num)) return;
      var unit = ioUnit(io);
      var k = String(io.key || '').toLowerCase();
      var n = String(io.name || '').toLowerCase();
      if (unit === '\u00b0C' || k.indexOf('temp') >= 0 || k.indexOf('ht_') >= 0 || n.indexOf('temp') >= 0) temps.push(num);
      else if (unit === '%' && (k.indexOf('hum') >= 0 || n.indexOf('hum') >= 0)) hums.push(num);
    });
    var parts = [];
    if (temps.length) parts.push((temps.reduce(function (a, b) { return a + b; }, 0) / temps.length).toFixed(1) + ' \u00b0C');
    if (hums.length) parts.push(Math.round(hums.reduce(function (a, b) { return a + b; }, 0) / hums.length) + ' %');
    if (lights.length) {
      var onCount = lights.filter(Boolean).length;
      out.lightsTotal = lights.length;
      out.lightsOn = onCount;
      parts.push(onCount + '/' + lights.length + ' ON');
    }
    if (out.alerts) parts.push('\u26A0 ' + out.alerts);
    out.text = parts.join(' \u00b7 ');
    return out;
  }
  function sparklinePath(points, width, height) {
    var w = Number(width) || 240;
    var h = Number(height) || 44;
    var vals = [];
    (Array.isArray(points) ? points : []).forEach(function (p) {
      var v = Number(p && (p.v !== undefined ? p.v : p.value));
      if (Number.isFinite(v)) vals.push(v);
    });
    if (!vals.length) return '';
    var min = Math.min.apply(null, vals);
    var max = Math.max.apply(null, vals);
    var span = (max - min) || 1;
    var pad = 3;
    return vals.map(function (v, i) {
      var x = vals.length === 1 ? w / 2 : pad + (i / (vals.length - 1)) * (w - 2 * pad);
      var y = vals.length === 1 ? h / 2 : h - pad - ((v - min) / span) * (h - 2 * pad);
      return (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
    }).join(' ');
  }
  function exportLayout(layout) { return JSON.stringify(sanitizeLayout(layout), null, 2); }

  return {
    MAX_FLOORS: MAX_FLOORS, MAX_MARKERS: MAX_MARKERS, MAX_SHAPES: MAX_SHAPES,
    MAX_BACKGROUND_CHARS: MAX_BACKGROUND_CHARS, MIN_ZOOM: MIN_ZOOM, MAX_ZOOM: MAX_ZOOM,
    SNAP_STEP: SNAP_STEP, STALE_MS: STALE_MS, DEFAULT_COLORS: DEFAULT_COLORS,
    clamp01: clamp01, round4: round4, clampRange: clampRange,
    sanitizeBackground: sanitizeBackground, sanitizeColor: sanitizeColor,
    sanitizeMarkers: sanitizeMarkers, sanitizeShapes: sanitizeShapes,
    sanitizeBgFit: sanitizeBgFit, sanitizeSceneIds: sanitizeSceneIds,
    sanitizeLayout: sanitizeLayout, defaultLayout: defaultLayout,
    newFloorId: newFloorId, newShapeId: newShapeId, cloneFloor: cloneFloor,
    findFloorIndexForIo: findFloorIndexForIo,
    parseHaConfig: parseHaConfig, haMeta: haMeta, haConfig: haConfig,
    componentOf: componentOf, roleOf: roleOf, normType: normType, ioName: ioName,
    isCoverState: isCoverState, isCoverCommand: isCoverCommand,
    isClimateSetpoint: isClimateSetpoint, isClimateModeCommand: isClimateModeCommand,
    isOutput: isOutput, isAnalog: isAnalog, isBinary: isBinary,
    ioUnit: ioUnit, markerIcon: markerIcon, markerLabel: markerLabel,
    isOn: isOn, formatValue: formatValue,
    isStaleState: isStaleState, formatLastUpdated: formatLastUpdated,
    stripFacetSuffix: stripFacetSuffix, baseKeyFor: baseKeyFor,
    findSiblingFacets: findSiblingFacets, setpointRange: setpointRange,
    collectFloorLights: collectFloorLights, lightOffValue: lightOffValue,
    clampZoom: clampZoom, clampView: clampView, zoomAtPoint: zoomAtPoint,
    pinchDistance: pinchDistance, pinchMidpoint: pinchMidpoint,
    snapValue: snapValue, clampShapeToStage: clampShapeToStage,
    parseDeepLinkSearch: parseDeepLinkSearch, exportLayout: exportLayout,
    pointInRoom: pointInRoom, markersInRoom: markersInRoom,
    isAlarmLike: isAlarmLike, isInputActive: isInputActive,
    climateModeOf: climateModeOf, roomSummary: roomSummary,
    sparklinePath: sparklinePath
  };
});
