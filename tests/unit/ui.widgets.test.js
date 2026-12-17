import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(__dirname, '..', '..');

function loadWidgets() {
  const ctx = { window: {}, document: { getElementById: () => null } };
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(root, 'public/page/widgets.js'), 'utf8');
  vm.runInContext(code, ctx, { filename: 'public/page/widgets.js' });
  return ctx.window.W;
}

describe('SVG dashboard dials', () => {
  it('clamps ring values and renders the percentage label', () => {
    const W = loadWidgets();
    const high = W.dialRing({ value: 150, label: 'OUTPUT' });
    expect(high).toContain('<svg');
    expect(high).toContain('ui-dial-ring');
    expect(high).toContain('100<span class="ui-dial-unit">%</span>');
    expect(high).toContain('OUTPUT');

    const low = W.dialRing({ value: -20 });
    expect(low).toContain('0<span class="ui-dial-unit">%</span>');
    expect(low).toContain('OFF');
  });

  it('renders thermostat temperature, setpoint and mode colour', () => {
    const W = loadWidgets();
    const heating = W.thermoDial({ temp: 21.4, setpoint: 22.5, mode: 'heating', outputOn: true });
    expect(heating).toContain('21.4');
    expect(heating).toContain('SET 22.5');
    expect(heating).toContain('#f5c842');
    expect(heating).toContain(' active');

    const cooling = W.thermoDial({ temp: null, setpoint: 18, mode: 'cooling', outputOn: false });
    expect(cooling).toContain('OFF');
    expect(cooling).toContain('#1d8cff');
    expect(cooling).not.toContain('ui-dial active');
  });

  it('escapes caller labels and handles non-numeric input safely', () => {
    const W = loadWidgets();
    const html = W.thermoDial({ temp: 'bad', setpoint: 'bad', mode: 'off', outputOn: false, sub: '<CALL>' });
    expect(html).not.toContain('NaN');
    expect(html).toContain('&lt;CALL&gt;');
    expect(html).toContain('OFF');
  });
});

describe('Energy flow and sparklines', () => {
  it('renders a two-node flow without solar and formats kW values', () => {
    const W = loadWidgets();
    const html = W.energyFlow({ importW: 1500, homeW: 1500, hasSolar: false });
    expect(html).toContain('GRID');
    expect(html).toContain('HOME');
    expect(html).not.toContain('SOLAR');
    expect(html).toContain('1.5 kW');
    expect(html).toContain('ef-flow active');
  });

  it('renders solar export and clamps negative values', () => {
    const W = loadWidgets();
    const html = W.energyFlow({ importW: 1500, exportW: 500, hasSolar: true });
    expect(html).toContain('SOLAR');
    expect(html).toContain('500 W');
    expect(html).toContain('2.0 kW');
    expect(html).toContain('22d97a');

    const clamped = W.energyFlow({ importW: -200, homeW: -50, hasSolar: false });
    expect(clamped).toContain('0 W');
    expect(clamped).not.toContain('NaN');
  });

  it('shows placeholders for missing telemetry without throwing', () => {
    const W = loadWidgets();
    const html = W.energyFlow({ importW: null, exportW: null, homeW: null, hasSolar: false });
    expect(html).toContain('--');
    expect(html).not.toContain('NaN');
  });

  it('draws a sparkline from numbers or timestamped points and ignores invalid data', () => {
    const W = loadWidgets();
    const plain = W.sparkline([10, 20, 15, 30], { color: '#f59e0b' });
    expect(plain).toContain('<svg');
    expect(plain).toContain('<polyline');
    expect(plain).toContain('<circle');
    expect(plain).toContain('#f59e0b');

    const timed = W.sparkline([
      { ts: 1000, v: 10 },
      { ts: 2000, v: 20 },
      { ts: 3000, v: 'bad' },
      { ts: 4000, v: 15 },
    ]);
    expect(timed).toContain('<svg');
    expect(timed).not.toContain('NaN');

    expect(W.sparkline([1], {})).toBe('');
    expect(W.sparkline([null, 'x'], {})).toBe('');
  });
});
