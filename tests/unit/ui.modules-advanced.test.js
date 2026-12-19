import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import modulesRegistry from '../../src/modules/index.js';

const { MODULES } = modulesRegistry;
const root = path.resolve(__dirname, '..', '..');

function loadContext() {
  const ctx = {
    console,
    window: {},
    document: { getElementById: () => null },
    escapeHTML: (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    siteIO: [],
    defs: [],
    instances: [],
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'public/modules.shared.js'), 'utf8'), ctx, { filename: 'modules.shared.js' });
  vm.runInContext(fs.readFileSync(path.join(root, 'public/js/modules/wizard.js'), 'utf8'), ctx, { filename: 'wizard.js' });
  return ctx;
}

function getDef(id) {
  const def = MODULES.find((m) => m.id === id);
  if (!def) throw new Error('missing module definition: ' + id);
  return def;
}

function allInputKeys(def) {
  return new Set((def.inputs || []).map((i) => i.key));
}

function sectionKeys(sections) {
  const basic = sections.basicGroups.flatMap((g) => g.setpoints.map((s) => s.key));
  const advanced = sections.advancedGroups.flatMap((g) => g.setpoints.map((s) => s.key));
  return { basic, advanced };
}

describe('Modules page Advanced settings layout', () => {
  it('keeps min run/off timers visible in Basic and puts test mode in Advanced', () => {
    const ctx = loadContext();
    const def = getDef('basic_thermostat');
    const sections = ctx.buildSetpointSections(def, allInputKeys(def));
    const { basic, advanced } = sectionKeys(sections);
    expect(basic).toEqual(['mode', 'setpoint', 'hysteresis', 'min_run_time', 'min_off_time']);
    expect(advanced).toEqual(['test_mode']);
    expect(sections.advancedCount).toBe(1);

    const call = getDef('call_thermostat');
    const callSections = ctx.buildSetpointSections(call, allInputKeys(call));
    expect(sectionKeys(callSections).basic).toEqual(['mode', 'min_run_time', 'min_off_time']);
    expect(sectionKeys(callSections).advanced).toEqual(['test_mode']);

    const advThermo = getDef('advanced_thermostat');
    const advBasic = sectionKeys(ctx.buildSetpointSections(advThermo, allInputKeys(advThermo))).basic;
    expect(advBasic).toContain('min_run_time');
    expect(advBasic).toContain('min_off_time');
  });

  it('puts closed groups in Advanced and no longer drops test_mode on grouped modules', () => {
    const ctx = loadContext();
    const def = getDef('lighting');
    const sections = ctx.buildSetpointSections(def, allInputKeys(def));
    const { basic, advanced } = sectionKeys(sections);
    expect(basic).toEqual(['mode']);
    expect(advanced).toContain('test_mode');
    expect(advanced).toContain('pir_timeout');
    expect(advanced).toContain('lux_threshold');
    expect(advanced).toContain('schedule_on');
    expect(advanced.length).toBe(def.setpoints.length - 1);
    expect(sections.total).toBe(def.setpoints.length);
  });

  it('keeps feature toggles basic and tuning advanced in smart_lighting', () => {
    const ctx = loadContext();
    const def = getDef('smart_lighting');
    const sections = ctx.buildSetpointSections(def, allInputKeys(def));
    const { basic, advanced } = sectionKeys(sections);
    expect(basic).toEqual(['adaptive_brightness', 'follow_me', 'sunrise_enabled', 'sleep_enabled']);
    expect(advanced).toContain('adaptive_lux_dark');
    expect(advanced).toContain('follow_me_timeout');
    expect(advanced).toContain('sleep_output');
    expect(advanced).toContain('test_mode');
    expect(advanced.length + basic.length).toBe(def.setpoints.length);
  });

  it('renders zoned_thermostat zone setpoints only for mapped zones', () => {
    const ctx = loadContext();
    const def = getDef('zoned_thermostat');
    const allSections = ctx.buildSetpointSections(def, allInputKeys(def));
    const all = sectionKeys(allSections);
    expect(all.advanced).toContain('zone_1_name');
    expect(all.advanced).toContain('zone_6_schedule');
    expect(all.advanced.length + all.basic.length).toBe(def.setpoints.length);

    const oneZone = ctx.buildSetpointSections(def, new Set(['zone_1_temp', 'zone_1_output']));
    const one = sectionKeys(oneZone);
    expect(one.advanced).toContain('zone_1_setpoint');
    expect(one.advanced).not.toContain('zone_2_name');
    expect(one.basic).toEqual(['mode', 'setpoint', 'hysteresis', 'min_run_time', 'min_off_time']);
  });

  it('does not hide irrigation zone settings behind thermostat zone inputs', () => {
    const ctx = loadContext();
    const def = getDef('irrigation');
    const sections = ctx.buildSetpointSections(def, new Set(['master_valve', 'zone_1']));
    const { basic } = sectionKeys(sections);
    expect(basic).toContain('zone_1_name');
    expect(basic).toContain('zone_1_min');
    expect(basic).toContain('zone_2_name');
  });

  it('supports explicit overrides and conditional groups', () => {
    const ctx = loadContext();
    const def = {
      id: 'demo',
      inputs: [{ key: 'pump_speed' }],
      groups: [
        { id: 'a', label: 'A', open: true },
        { id: 'b', label: 'B', open: false },
        { id: 'c', label: 'C', open: true, advanced: true },
        { id: 'hidden', label: 'Hidden', open: false, requires_absent: 'pump_speed' },
      ],
      setpoints: [
        { group: 'a', key: 's1' },
        { group: 'b', key: 's2' },
        { group: 'b', key: 's3', advanced: false },
        { group: 'c', key: 's4' },
        { group: 'hidden', key: 's5' },
      ],
    };
    const sections = ctx.buildSetpointSections(def, new Set(['pump_speed']));
    const { basic, advanced } = sectionKeys(sections);
    expect(basic).toContain('s1');
    expect(basic).toContain('s3');
    expect(advanced).toContain('s2');
    expect(advanced).toContain('s4');
    expect(advanced).not.toContain('s5');
  });

  it('shows conditional solar pump timers when pump_speed is not mapped', () => {
    const ctx = loadContext();
    const def = getDef('solar');
    const withSpeed = sectionKeys(ctx.buildSetpointSections(def, allInputKeys(def)));
    expect(withSpeed.advanced).not.toContain('pump_min_on_s');
    const withoutSpeed = sectionKeys(ctx.buildSetpointSections(def, new Set(['temp_solar', 'temp_boiler', 'pump'])));
    expect(withoutSpeed.advanced).toContain('pump_min_on_s');
    expect(withoutSpeed.advanced).toContain('pump_min_off_s');
  });

  it('renders a collapsed Advanced details section with count and rows', () => {
    const ctx = loadContext();
    const def = getDef('basic_thermostat');
    const html = ctx.renderSetpointSectionsHtml({ id: 7 }, def, { setpoint: 22 }, allInputKeys(def));
    const advIdx = html.indexOf('<details class="sp-advanced"');
    expect(advIdx).toBeGreaterThan(-1);
    expect(html).toContain('<summary>');
    expect(html).toContain('Advanced');
    expect(html).toContain('sp-adv-count">1<');
    expect(html).toContain("ontoggle=\"if(window._spAdvToggle)window._spAdvToggle('7',this)\"");
    expect(html).not.toContain('sp-advanced" open');
    expect(html.indexOf('sp_7_setpoint')).toBeLessThan(advIdx);
    expect(html.indexOf('sp_7_min_run_time')).toBeLessThan(advIdx);
    expect(html.indexOf('sp_7_min_off_time')).toBeLessThan(advIdx);
    expect(html.indexOf('sp_7_test_mode')).toBeGreaterThan(advIdx);
    expect(html).toContain('class="sp-basic-group-title"');
    expect(html).toContain('Timers');
  });

  it('remembers Advanced open state per module instance', () => {
    const ctx = loadContext();
    const def = getDef('lighting');
    ctx._spAdvOpen['12'] = true;
    let html = ctx.renderSetpointSectionsHtml({ id: 12 }, def, {}, allInputKeys(def));
    expect(html).toContain('<details class="sp-advanced" open');
    ctx._spAdvToggle('12', { open: false });
    expect(ctx._spAdvOpen['12']).toBe(false);
    html = ctx.renderSetpointSectionsHtml({ id: 12 }, def, {}, allInputKeys(def));
    expect(html).not.toContain('<details class="sp-advanced" open');
  });

  it('omits the Advanced toggle when every visible setpoint is basic', () => {
    const ctx = loadContext();
    const def = {
      id: 'basic_only',
      inputs: [],
      setpoints: [{ key: 'one', label: 'One', type: 'number', default: 1 }],
    };
    const html = ctx.renderSetpointSectionsHtml({ id: 3 }, def, {}, new Set());
    expect(html).toContain('sp_3_one');
    expect(html).not.toContain('sp-advanced');
  });

  it('partitions every module definition without losing setpoints', () => {
    const ctx = loadContext();
    for (const def of MODULES) {
      if (!Array.isArray(def.setpoints) || !def.setpoints.length) continue;
      const sections = ctx.buildSetpointSections(def, allInputKeys(def));
      const { basic, advanced } = sectionKeys(sections);
      const combined = [...basic, ...advanced];
      expect(combined.length, def.id + ' duplicate keys').toBe(new Set(combined).size);
      const validKeys = new Set(def.setpoints.map((s) => s.key));
      for (const key of combined) expect(validKeys.has(key), def.id + ' unknown key ' + key).toBe(true);
      expect(combined.length, def.id + ' empty render').toBeGreaterThan(0);
    }
  });
});
