import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(__dirname, '..', '..');
const bannerCode = fs.readFileSync(path.join(root, 'public/sensor_stale_banner.js'), 'utf8');

function makeContext(extra = {}) {
  const ctx = {
    console,
    window: {},
    document: { getElementById: () => null },
    escapeHTML: (s) => String(s == null ? '' : s),
    siteIO: [],
    defs: [],
    instances: [],
    ...extra,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return ctx;
}

describe('Shared stale sensor banner', () => {
  it('renders age, invalid value and missing sensor copy', () => {
    const ctx = makeContext();
    vm.runInContext(bannerCode, ctx, { filename: 'sensor_stale_banner.js' });
    const now = Date.now();
    const age = ctx.ElarisStaleBanner.html({
      device_id: 'a16', key: 'ht_1', reason: 'age', last_update_ts: now, safe_outputs: ['relay_1=OFF'],
    });
    expect(age).toContain('Safe state:');
    expect(age).toContain('sensor data is stale (ht_1, last update ');
    expect(age).toContain('Check the sensor or its connection.');
    expect(age).toContain('Outputs at rest: relay_1=OFF.');
    expect(age).toContain('title="a16/ht_1"');

    const invalid = ctx.ElarisStaleBanner.html({
      key: 'ht_1', reason: 'invalid_value', last_value: 'nan', last_update_ts: now,
    });
    expect(invalid).toContain('invalid sensor reading (ht_1 = nan');

    const missing = ctx.ElarisStaleBanner.html({ key: 'ht_1', reason: 'missing' });
    expect(missing).toContain('sensor data is stale (ht_1, no reading yet)');

    const xss = ctx.ElarisStaleBanner.html({ key: '<b>x</b>', reason: 'missing' });
    expect(xss).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(ctx.ElarisStaleBanner.html(null)).toBe('');
  });

  it('renders the banner slot on Modules page cards', () => {
    const slot = { innerHTML: 'loading' };
    const doc = { getElementById: (id) => (id === 'stale_9' ? slot : null) };
    const ctx = makeContext({ document: doc });
    vm.runInContext(bannerCode, ctx, { filename: 'sensor_stale_banner.js' });
    vm.runInContext(fs.readFileSync(path.join(root, 'public/modules.shared.js'), 'utf8'), ctx, { filename: 'modules.shared.js' });
    vm.runInContext(fs.readFileSync(path.join(root, 'public/js/modules/wizard.js'), 'utf8'), ctx, { filename: 'wizard.js' });

    ctx.renderInstanceStaleBanner({ id: 9 }, {
      device_id: 'a16', key: 'ht_1', reason: 'age', last_update_ts: Date.now(),
    });
    expect(slot.innerHTML).toContain('module-stale-banner');
    expect(slot.innerHTML).toContain('Safe state:');

    ctx.renderInstanceStaleBanner({ id: 9 }, null);
    expect(slot.innerHTML).toBe('');
  });

  it('does not add an extra status fetch per dashboard card render', async () => {
    let apiCalls = 0;
    const ctx = makeContext({
      api: (url) => {
        apiCalls += 1;
        return Promise.resolve({ sensor_stale: null });
      },
    });
    ctx.renderInstance = async function (inst) {
      await ctx.api('/automation/status/' + inst.id);
    };
    vm.runInContext(fs.readFileSync(path.join(root, 'public/page/widgets.js'), 'utf8'), ctx, { filename: 'widgets.js' });
    vm.runInContext(bannerCode, ctx, { filename: 'sensor_stale_banner.js' });
    vm.runInContext(fs.readFileSync(path.join(root, 'public/page-module-banner.js'), 'utf8'), ctx, { filename: 'page-module-banner.js' });

    await ctx.renderInstance({ id: 5 });
    await ctx.renderInstance({ id: 5 });
    await ctx.renderInstance({ id: 5 });
    expect(apiCalls).toBe(3);

    await ctx.applyModuleStaleBanner({ id: 77 });
    expect(apiCalls).toBe(4);
    await ctx.applyModuleStaleBanner({ id: 77 });
    expect(apiCalls).toBe(4);
  });
});
