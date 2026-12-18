import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import serverUtils from '../../src/floorplan_utils.js';
import helpersModule from '../../public/js/floorplan_helpers.js';

const root = path.resolve(__dirname, '..', '..');
const H = helpersModule;

function loadHelpersInVm() {
  const ctx = { window: {}, URLSearchParams, Set, Math, Number, String, Array, JSON };
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(root, 'public/js/floorplan_helpers.js'), 'utf8');
  vm.runInContext(code, ctx, { filename: 'public/js/floorplan_helpers.js' });
  return ctx.window.FloorplanHelpers;
}

function ioHa(overrides) {
  return {
    id: 1, device_id: 'dev', key: 'k', name: 'K', type: 'relay', group_name: 'state',
    ...overrides,
  };
}

describe('floorplan helpers loading', () => {
  it('attaches to window in a browser-like context', () => {
    const vmHelpers = loadHelpersInVm();
    expect(typeof vmHelpers.formatValue).toBe('function');
    expect(vmHelpers.sanitizeLayout(null).version).toBe(2);
  });

  it('keeps page script syntax valid', () => {
    const pagePath = path.join(root, 'public/js/floorplan.js');
    expect(fs.existsSync(pagePath)).toBe(true);
    const code = fs.readFileSync(pagePath, 'utf8');
    expect(() => new Function(code)).not.toThrow();
  });
});

describe('floorplan layout sanitisation parity', () => {
  it('matches the server sanitizer for v1 and v2 fixtures', () => {
    const fixtures = [
      null,
      { title: 'Legacy', markers: [{ io_id: 2, x: 0.3, y: 0.4, label: 'Lamp' }, { io_id: 2, x: 0.1, y: 0.1 }] },
      {
        floors: [
          {
            id: 'ground', name: 'Ground',
            markers: [{ io_id: 5, x: -1, y: 2 }],
            shapes: [
              { id: 'r', type: 'room', x: 0.8, y: 0.8, w: 0.9, h: 0.9, label: 'Room', color: '#AABBCC' },
              { id: 'r', type: 'line', x1: 0, y1: 0, x2: 1, y2: 1, color: 'red' },
              { type: 'label', x: 'bad', y: 0.5, label: ' Text ' },
              { type: 'unknown' },
            ],
          },
          { id: 'ground', name: 'Second' },
        ],
      },
    ];
    for (const fixture of fixtures) {
      expect(H.sanitizeLayout(fixture)).toEqual(serverUtils.sanitizeFloorplanLayout(fixture));
    }
  });

  it('exports valid JSON and generates unique ids', () => {
    const layout = H.sanitizeLayout({ floors: [{ id: 'floor-1', name: 'G' }] });
    expect(JSON.parse(H.exportLayout(layout)).floors[0].id).toBe('floor-1');
    expect(H.newFloorId(layout.floors)).toBe('floor-2');
    expect(H.newShapeId({ shapes: [{ id: 'room-1' }] }, 'room')).toBe('room-2');
    expect(H.findFloorIndexForIo({ floors: [{ markers: [] }, { markers: [{ io_id: 3 }] }] }, 3)).toBe(1);
    expect(H.findFloorIndexForIo({ floors: [] }, 3)).toBe(-1);
    const copy = H.cloneFloor({ id: 'g', name: 'Ground', background: null, markers: [{ io_id: 1, x: 0.2, y: 0.3 }], shapes: [{ type: 'label', x: 0.5, y: 0.5, label: 'Hi' }], bg_fit: 'cover', scenes: [2] }, 'floor-3');
    expect(copy.id).toBe('floor-3');
    expect(copy.name).toBe('Ground copy');
    expect(copy.bg_fit).toBe('cover');
    expect(copy.scenes).toEqual([2]);
    expect(copy.markers).toHaveLength(1);
    expect(copy.shapes).toHaveLength(1);
  });
});

describe('floorplan IO display helpers', () => {
  it('classifies cover and climate facets from HA discovery config', () => {
    const coverState = ioHa({
      type: 'di', key: 'blind1', name: 'Living Blind',
      ha_config: JSON.stringify({ _elaris: { component: 'cover', role: 'state', io_type: 'di' } }),
    });
    const coverOpen = ioHa({
      key: 'blind1_open', name: 'Open',
      ha_config: JSON.stringify({ _elaris: { component: 'cover', role: 'open', edge: true, payload: 'OPEN' } }),
    });
    expect(H.isCoverState(coverState)).toBe(true);
    expect(H.isBinary(coverState)).toBe(true);
    expect(H.isCoverCommand(coverOpen)).toBe(true);
    expect(H.componentOf(coverState)).toBe('cover');
    expect(H.formatValue(coverState, 'ON')).toBe('Open');
    expect(H.formatValue(coverState, 'OFF')).toBe('Closed');
    expect(H.isOn(coverState, 'ON')).toBe(true);

    const setpoint = ioHa({
      type: 'ao', key: 'thermo_setpoint', name: 'Thermo Setpoint',
      ha_config: JSON.stringify({ min_temp: 12, max_temp: 30, target_temp_step: 0.5, _elaris: { component: 'climate', role: 'setpoint', io_type: 'ao' } }),
    });
    expect(H.isClimateSetpoint(setpoint)).toBe(true);
    expect(H.isAnalog(setpoint)).toBe(true);
    expect(H.ioUnit(setpoint)).toBe('\u00b0C');
    expect(H.formatValue(setpoint, '21.5')).toMatch(/21[.,]5\s*\u00b0C/);
    expect(H.setpointRange(setpoint)).toEqual({ min: 12, max: 30, step: 0.5 });
    expect(H.setpointRange(ioHa({ type: 'ao', key: 'd' }))).toEqual({ min: 7, max: 35, step: 0.5 });
  });

  it('formats relay, dimmer and sensor values and picks icons', () => {
    const relay = ioHa({ type: 'relay', key: 'relay_1' });
    expect(H.formatValue(relay, 'ON')).toBe('ON');
    expect(H.formatValue(relay, '1')).toBe('ON');
    expect(H.formatValue(relay, '0')).toBe('OFF');
    expect(H.markerIcon(relay)).toBe('\ud83d\udca1');

    const dimmer = ioHa({ type: 'ao', key: 'ao_1' });
    expect(H.isAnalog(dimmer)).toBe(true);
    expect(H.formatValue(dimmer, 55)).toBe('55 %');

    const temp = ioHa({ id: 9, type: 'sensor', key: 'ht_1', name: 'HT 1', group_name: 'tele' });
    expect(H.formatValue(temp, '21.55')).toContain('\u00b0C');
    expect(H.markerIcon(temp)).toBe('\ud83c\udf21\ufe0f');
    expect(H.formatValue(relay, '')).toBe('\u2014');
    expect(H.formatValue(ioHa({ type: 'sensor', key: 'raw' }), 'abc')).toBe('abc');
  });

  it('resolves sibling cover and climate command facets', () => {
    const meta = (component, role) => JSON.stringify({ _elaris: { component, role } });
    const coverState = ioHa({ id: 1, type: 'di', key: 'blind1', ha_config: meta('cover', 'state') });
    const open = ioHa({ id: 2, key: 'blind1_open', ha_config: meta('cover', 'open') });
    const close = ioHa({ id: 3, key: 'blind1_close', ha_config: meta('cover', 'close') });
    const stop = ioHa({ id: 4, key: 'blind1_stop', ha_config: meta('cover', 'stop') });
    const other = ioHa({ id: 5, key: 'blind2_open', ha_config: meta('cover', 'open') });
    const ios = [coverState, open, close, stop, other];
    const facets = H.findSiblingFacets(ios, coverState);
    expect(facets.cover).toEqual({ open, close, stop });
    expect(H.findSiblingFacets(ios, open).cover.open).toBe(open);
    expect(H.findSiblingFacets(ios, open).cover.close).toBe(close);

    const tempState = ioHa({ id: 10, type: 'sensor', key: 'thermo', group_name: 'tele', ha_config: meta('climate', 'state') });
    const setpoint = ioHa({ id: 11, type: 'ao', key: 'thermo_setpoint', ha_config: meta('climate', 'setpoint') });
    const modeHeat = ioHa({ id: 12, key: 'thermo_mode_heat', ha_config: meta('climate', 'mode_heat') });
    const modeState = ioHa({ id: 13, type: 'sensor', key: 'thermo_mode', group_name: 'tele', ha_config: meta('climate', 'mode_state') });
    const climateFacets = H.findSiblingFacets([tempState, setpoint, modeHeat, modeState], tempState);
    expect(climateFacets.setpoint).toBe(setpoint);
    expect(climateFacets.modes.heat).toBe(modeHeat);
    expect(climateFacets.modeState).toBe(modeState);
  });

  it('detects stale states and formats relative update times', () => {
    const now = 1_000_000_000;
    expect(H.isStaleState(now - 1000, now)).toBe(false);
    expect(H.isStaleState(now - H.STALE_MS - 1, now)).toBe(true);
    expect(H.isStaleState(0, now)).toBe(false);
    expect(H.formatLastUpdated(now - 1000, now)).toBe('just now');
    expect(H.formatLastUpdated(now - 45_000, now)).toBe('45s ago');
    expect(H.formatLastUpdated(now - 5 * 60_000, now)).toBe('5m ago');
    expect(H.formatLastUpdated(now - 2 * 3600_000, now)).toBe('2h ago');
    expect(H.formatLastUpdated(null, now)).toBe('');
  });

  it('collects light outputs on a floor and excludes cover/climate', () => {
    const relay = ioHa({ id: 1, type: 'relay', key: 'relay_1' });
    const dimmer = ioHa({ id: 2, type: 'ao', key: 'ao_1' });
    const sensor = ioHa({ id: 3, type: 'sensor', key: 'ht_1', group_name: 'tele' });
    const coverOpen = ioHa({ id: 4, key: 'blind1_open', ha_config: JSON.stringify({ _elaris: { component: 'cover', role: 'open' } }) });
    const setpoint = ioHa({ id: 5, type: 'ao', key: 'thermo_setpoint', ha_config: JSON.stringify({ _elaris: { component: 'climate', role: 'setpoint' } }) });
    const ios = [relay, dimmer, sensor, coverOpen, setpoint];
    const floor = { markers: [1, 2, 3, 4, 5, 99, 1].map((io_id) => ({ io_id })) };
    const lights = H.collectFloorLights(floor, ios);
    expect(lights.map((x) => x.id)).toEqual([1, 2]);
    expect(H.lightOffValue(relay)).toBe('OFF');
    expect(H.lightOffValue(dimmer)).toBe('0');
  });
});

describe('floorplan room, alert and sparkline helpers', () => {
  it('computes room summaries from markers inside the room', () => {
    const temp = ioHa({ id: 1, device_id: 'dev', type: 'sensor', key: 'ht_1', name: 'Temp', group_name: 'tele' });
    const relay = ioHa({ id: 2, type: 'relay', key: 'relay_1' });
    const leak = ioHa({ id: 3, type: 'di', key: 'leak_1', name: 'Leak sensor', group_name: 'tele' });
    const outside = ioHa({ id: 4, type: 'relay', key: 'relay_2' });
    const floor = { markers: [{ io_id: 1, x: 0.2, y: 0.2 }, { io_id: 2, x: 0.3, y: 0.3 }, { io_id: 3, x: 0.25, y: 0.25 }, { io_id: 4, x: 0.9, y: 0.9 }] };
    const room = { type: 'room', x: 0.1, y: 0.1, w: 0.4, h: 0.4 };
    const summary = H.roomSummary(room, floor, [temp, relay, leak, outside], { 1: '21.5', 2: 'ON', 3: 'ON', 4: 'ON' });
    expect(summary.markers.map((m) => m.io_id)).toEqual([1, 2, 3]);
    expect(summary.lightsTotal).toBe(1);
    expect(summary.lightsOn).toBe(1);
    expect(summary.alerts).toBe(1);
    expect(summary.text).toContain('21.5 \u00b0C');
    expect(summary.text).toContain('1/1 ON');
    expect(summary.text).toContain('\u26A0 1');
    expect(H.pointInRoom(room, { x: 0.1, y: 0.5 })).toBe(true);
    expect(H.markersInRoom(room, floor)).toHaveLength(3);
    expect(H.roomSummary({ type: 'label' }, floor, [temp], {})).toEqual({ text: '', markers: [], ios: [], lightsTotal: 0, lightsOn: 0, alerts: 0 });
  });

  it('classifies alarm-like and active binary inputs and climate mode', () => {
    const leak = ioHa({ id: 1, type: 'di', key: 'leak_1', name: 'Leak', group_name: 'tele' });
    const door = ioHa({ id: 2, type: 'di', key: 'door_1', name: 'Door', group_name: 'tele' });
    const relay = ioHa({ id: 3, type: 'relay', key: 'relay_1' });
    expect(H.isAlarmLike(leak)).toBe(true);
    expect(H.isAlarmLike(door)).toBe(false);
    expect(H.isAlarmLike(relay)).toBe(false);
    expect(H.isInputActive(leak, 'ON')).toBe(true);
    expect(H.isInputActive(door, 'ON')).toBe(true);
    expect(H.isInputActive(door, 'OFF')).toBe(false);
    expect(H.isInputActive(relay, 'ON')).toBe(false);

    const meta = (component, role) => JSON.stringify({ _elaris: { component, role } });
    const base = ioHa({ id: 10, type: 'sensor', key: 'thermo', group_name: 'tele', ha_config: meta('climate', 'state') });
    const modeState = ioHa({ id: 11, type: 'sensor', key: 'thermo_mode', group_name: 'tele', ha_config: meta('climate', 'mode_state') });
    expect(H.climateModeOf(base, [base, modeState], { 11: 'heat' })).toBe('heat');
    expect(H.climateModeOf(base, [base, modeState], { 11: 'COOL' })).toBe('cool');
    expect(H.climateModeOf(relay, [relay], {})).toBe('');
  });

  it('builds a sparkline path from numeric points', () => {
    expect(H.sparklinePath([], 100, 30)).toBe('');
    expect(H.sparklinePath([{}], 100, 30)).toBe('');
    const path = H.sparklinePath([{ v: 1 }, { v: 2 }, { v: 1.5 }], 100, 30);
    expect(path.startsWith('M')).toBe(true);
    expect(path.split(' L').length).toBe(3);
    expect(H.sparklinePath([{ v: 5 }], 100, 30)).toBe('M50.0 15.0');
  });
});

describe('floorplan view helpers', () => {
  it('clamps zoom and keeps the world covering the stage', () => {
    expect(H.clampZoom(0.2)).toBe(1);
    expect(H.clampZoom(10)).toBe(4);
    expect(H.clampView({ scale: 2, tx: 50, ty: -500 }, 400, 300)).toEqual({ scale: 2, tx: 0, ty: -300 });
    const zoomed = H.zoomAtPoint({ scale: 1, tx: 0, ty: 0 }, 2, 200, 150, 400, 300);
    expect(zoomed).toEqual({ scale: 2, tx: -200, ty: -150 });
    const pinch = H.zoomAtPoint(zoomed, 1, 200, 150, 400, 300);
    expect(pinch.scale).toBe(1);
    expect(pinch.tx).toBe(0);
    expect(pinch.ty).toBe(0);
  });

  it('computes pinch geometry and snapping', () => {
    expect(H.pinchDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(H.pinchMidpoint({ x: 0, y: 0 }, { x: 4, y: 6 })).toEqual({ x: 2, y: 3 });
    expect(H.snapValue(0.27, true)).toBe(0.25);
    expect(H.snapValue(0.27, true, 0.1)).toBe(0.3);
    expect(H.snapValue(0.27432, false)).toBe(0.2743);
    expect(H.snapValue(2, true)).toBe(1);
  });

  it('clamps shapes inside the stage and parses deep links', () => {
    expect(H.clampShapeToStage({ type: 'room', x: 0.8, y: 0.9, w: 0.5, h: 0.5 })).toEqual({ type: 'room', x: 0.8, y: 0.9, w: 0.2, h: 0.1 });
    expect(H.clampShapeToStage({ type: 'line', x1: -5, y1: 2, x2: 0.5, y2: 0.5 })).toEqual({ type: 'line', x1: 0, y1: 1, x2: 0.5, y2: 0.5 });
    expect(H.parseDeepLinkSearch('?io=7&floor=ground')).toEqual({ ioId: 7, floorId: 'ground' });
    expect(H.parseDeepLinkSearch('?io=abc')).toEqual({ ioId: null, floorId: null });
    expect(H.parseDeepLinkSearch('')).toEqual({ ioId: null, floorId: null });
  });
});
