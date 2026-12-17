import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(__dirname, '..', '..');

function loadEnergyRenderer(apiHandler) {
  const ctx = {
    window: {},
    document: { getElementById: () => null },
    api: apiHandler,
    console,
    Promise,
    Number,
    Math,
    String,
    Array,
    Object,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const widgets = fs.readFileSync(path.join(root, 'public/page/widgets.js'), 'utf8');
  vm.runInContext(widgets, ctx, { filename: 'public/page/widgets.js' });
  const energy = fs.readFileSync(path.join(root, 'public/page/modules/energy.js'), 'utf8');
  vm.runInContext(energy, ctx, { filename: 'public/page/modules/energy.js' });
  return ctx.renderEnergyModule;
}

const instance = {
  id: 5,
  module_id: 'energy',
  mappings: [
    { input_key: 'power_w', io_id: 9 },
    { input_key: 'export_w', io_id: 10 },
  ],
};

describe('Energy module renderer', () => {
  it('renders the flow diagram, stats and 24h sparkline from existing endpoints', async () => {
    const requested = [];
    const api = (url) => {
      requested.push(url);
      if (url === '/energy/5/status') return Promise.resolve({ ok: true, values: { power_w: 800 }, settings: {}, state: {} });
      if (url === '/automation/status/5') {
        return Promise.resolve({
          ok: true,
          values: { power_w: 800 },
          settings: {},
          state: {
            status: 'monitoring',
            watts: 800,
            export_w: 200,
            kwh_today: 1.5,
            cost_today: 0.3,
            last_reason: 'Monitoring 800W',
          },
        });
      }
      if (url === '/io/9/history?hours=24') {
        return Promise.resolve({
          ok: true,
          points: [
            { ts: 1000, v: 500 },
            { ts: 2000, v: 900 },
            { ts: 3000, v: 700 },
          ],
        });
      }
      return Promise.resolve({});
    };

    const render = loadEnergyRenderer(api);
    const html = await render(instance);
    expect(requested).toContain('/io/9/history?hours=24');
    expect(html).toContain('energy-flow');
    expect(html).toContain('SOLAR');
    expect(html).toContain('800 W');
    expect(html).toContain('1.0 kW');
    expect(html).toContain('ui-spark');
    expect(html).toContain('Power &middot; 24h');
    expect(html).not.toContain('NaN');
  });

  it('degrades gracefully when history is unavailable', async () => {
    const render = loadEnergyRenderer((url) => {
      if (url === '/automation/status/5') {
        return Promise.resolve({ values: {}, settings: {}, state: { status: 'monitoring', watts: 0 } });
      }
      return Promise.reject(new Error('offline'));
    });
    const html = await render(instance);
    expect(html).toContain('Energy Monitor');
    expect(html).toContain('energy-flow');
    expect(html).not.toContain('ui-spark');
    expect(html).not.toContain('NaN');
  });
});
