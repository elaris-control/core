import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import modulesRegistry from '../../src/modules/index.js';

const { MODULES } = modulesRegistry;
const root = path.resolve(__dirname, '..', '..');

function createVmContext() {
  const ctx = {
    console,
    window: {},
    document: { getElementById: () => null },
    siteIO: [],
    escapeHTML: (s) => String(s == null ? '' : s),
    ioLabelById: (id) => 'IO ' + id,
    ioFriendlyLabel: (id) => 'IO ' + id,
    collectCurrentWizardMappings: () => ({}),
    renderBadge: (text) => '<span>' + text + '</span>',
    selectedDef: null,
    editingId: null,
    thermostatVisibleZones: 1,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return ctx;
}

function loadModuleScripts() {
  const ctx = createVmContext();
  const html = fs.readFileSync(path.join(root, 'public/modules.html'), 'utf8');
  const scripts = [...html.matchAll(/src="\/js\/modules\/([a-z_]+)\.js/g)].map((m) => m[1]);
  const ordered = [
    ...scripts.filter((x) => x === 'registry' || x === 'commissioning'),
    ...scripts.filter((x) => x !== 'registry' && x !== 'commissioning'),
  ];
  for (const name of ordered) {
    const code = fs.readFileSync(path.join(root, 'public/js/modules', name + '.js'), 'utf8');
    vm.runInContext(code, ctx, { filename: name + '.js' });
  }
  ctx.__commissioningIds = vm.runInContext('Object.keys(COMMISSIONING_REGISTRY)', ctx);
  return ctx;
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', 'data', 'coverage'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.(js|html|md)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('module frontend consistency', () => {
  it('loads a registry entry for every module definition', () => {
    const ctx = loadModuleScripts();
    const registered = new Set(Object.keys(ctx.ModuleRegistry));
    for (const def of MODULES) {
      expect(registered.has(def.id), `missing ModuleRegistry entry for ${def.id}`).toBe(true);
    }
  });

  it('auto-registers commissioning checks and summaries for every module with an analyzer', () => {
    const ctx = loadModuleScripts();
    const commissioned = new Set(ctx.__commissioningIds);
    for (const id of Object.keys(ctx.ModuleRegistry)) {
      const analyzeName = 'analyze' + id.split('_').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('') + 'Mappings';
      if (typeof ctx[analyzeName] !== 'function') continue;
      expect(commissioned.has(id), `commissioning check not registered for ${id}`).toBe(true);
      const analysis = ctx[analyzeName]({});
      expect(Array.isArray(analysis.issues), `analyzer for ${id} must return issues[]`).toBe(true);
      const def = ctx.ModuleRegistry[id];
      expect(typeof def.renderSummary, `renderSummary missing for ${id}`).toBe('function');
      expect(() => def.renderSummary({ id: 1, mappings: [] }, {}, {})).not.toThrow();
    }
  });

  it('supports both cardHeader call styles in shared widgets', () => {
    const ctx = createVmContext();
    const code = fs.readFileSync(path.join(root, 'public/page/widgets.js'), 'utf8');
    vm.runInContext(code, ctx);
    const positional = ctx.W.cardHeader('Label X', 'Val 1', '#fff', 'Reason', '<button>Go</button>');
    expect(positional).toContain('Label X');
    expect(positional).toContain('Val 1');
    expect(positional).toContain('<button>Go</button>');
    const objectStyle = ctx.W.cardHeader({ label: 'Label Y', value: 'Val 2' });
    expect(objectStyle).toContain('Label Y');
    expect(objectStyle).toContain('Val 2');
  });

  it('keeps module and page sources free of Greek text', () => {
    const files = [
      ...walkFiles(path.join(root, 'src')),
      ...walkFiles(path.join(root, 'public')),
      ...walkFiles(path.join(root, 'docs')),
      ...walkFiles(path.join(root, 'tests')),
      ...['README.md', 'MODULES.md', 'AGENTS.md'].map((f) => path.join(root, f)).filter((f) => fs.existsSync(f)),
    ];
    const greek = /[\u0370-\u03FF\u1F00-\u1FFF]/;
    const offenders = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      text.split(/\r?\n/).forEach((line, idx) => {
        if (greek.test(line)) offenders.push(`${path.relative(root, file)}:${idx + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
