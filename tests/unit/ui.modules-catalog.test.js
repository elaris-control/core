import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(__dirname, '..', '..');
const sharedCode = fs.readFileSync(path.join(root, 'public/modules.shared.js'), 'utf8');

function setupDom() {
  const nodes = {
    catTabs: { innerHTML: '' },
    defGrid: { innerHTML: '' },
    defSearchInput: { value: '' },
    panelActive: { style: {} },
    panelAdd: { style: {} },
    modTabs: { querySelectorAll: () => [] },
  };
  const doc = {
    getElementById: (id) => nodes[id] || null,
    querySelectorAll: () => [],
  };
  const ctx = {
    document: doc,
    window: {},
    location: { href: 'https://elaris.test/modules.html' },
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    defs: [
      { id: 'basic_thermostat', name: 'Basic Thermostat', description: 'Simple thermostat', category: 'climate', icon: 'T' },
      { id: 'advanced_thermostat', name: 'Advanced Thermostat', description: 'Zoned thermostat', category: 'climate', icon: 'A' },
      { id: 'lighting', name: 'Lighting', description: 'Light control', category: 'lighting', icon: 'L' },
      { id: 'energy', name: 'Energy Monitor', description: 'Power monitor', category: 'energy', icon: 'E' },
    ],
    activeCat: 'all',
    activeTab: 'active',
    escHtml: (s) => String(s == null ? '' : s),
  };
  ctx.window = ctx;
  ctx.window._categories = [
    { id: 'climate', label: 'Climate Control', icon: '' },
    { id: 'lighting', label: 'Lighting', icon: '' },
    { id: 'energy', label: 'Energy', icon: '' },
    { id: 'safety', label: 'Safety', icon: '' },
  ];
  vm.createContext(ctx);
  vm.runInContext(sharedCode, ctx, { filename: 'public/modules.shared.js' });
  return { ctx, nodes };
}

describe('Modules catalog grouping', () => {
  it('renders category rail with counts and hides empty categories', () => {
    const { ctx, nodes } = setupDom();
    ctx.renderCatTabs(ctx.window._categories);
    expect(nodes.catTabs.innerHTML).toContain('All');
    expect(nodes.catTabs.innerHTML).toContain('Climate Control');
    expect(nodes.catTabs.innerHTML).toContain('>4<');
    expect(nodes.catTabs.innerHTML).toContain('Lighting');
    expect(nodes.catTabs.innerHTML).not.toContain('Safety');
  });

  it('groups the All view by category and filters selected category', () => {
    const { ctx, nodes } = setupDom();
    ctx.renderDefs();
    const all = nodes.defGrid.innerHTML;
    expect(all).toContain('data-category="climate"');
    expect(all).toContain('data-category="lighting"');
    expect(all).toContain('data-category="energy"');
    expect(all.match(/Basic Thermostat/g)?.length).toBeGreaterThan(0);
    expect(all.match(/Advanced Thermostat/g)?.length).toBeGreaterThan(0);

    ctx.activeCat = 'climate';
    ctx.renderDefs();
    const climate = nodes.defGrid.innerHTML;
    expect(climate).toContain('data-category="climate"');
    expect(climate).not.toContain('data-category="lighting"');
    expect(climate).toContain('2');
  });

  it('filters modules by search query across categories', () => {
    const { ctx, nodes } = setupDom();
    nodes.defSearchInput.value = 'energy';
    ctx.renderDefs();
    const html = nodes.defGrid.innerHTML;
    expect(html).toContain('Energy Monitor');
    expect(html).not.toContain('Basic Thermostat');
  });
});
