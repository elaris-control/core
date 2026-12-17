import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(__dirname, '..', '..');
const script = fs.readFileSync(path.join(root, 'public/kiosk.js'), 'utf8');

function makeClassList() {
  const set = new Set();
  return {
    add(...names) { names.forEach((n) => set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    contains(name) { return set.has(name); },
  };
}

function makeElement(tag) {
  const listeners = {};
  return {
    tagName: tag,
    id: '',
    type: '',
    className: '',
    title: '',
    innerHTML: '',
    classList: makeClassList(),
    setAttribute(key, value) { this[key] = value; },
    addEventListener(event, fn) { (listeners[event] = listeners[event] || []).push(fn); },
    click() { (listeners.click || []).forEach((fn) => fn()); },
    appendChild() {},
  };
}

function loadKiosk(search = '') {
  const elements = new Map();
  const body = makeElement('body');
  body.appendChild = (el) => { if (el.id) elements.set(el.id, el); };
  const actions = makeElement('div');
  actions.appendChild = (el) => { if (el.id) elements.set(el.id, el); };

  const doc = {
    readyState: 'complete',
    visibilityState: 'visible',
    body,
    documentElement: { requestFullscreen: () => Promise.resolve() },
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => makeElement(tag),
    querySelector: (sel) => (sel === '.topbar .actions' ? actions : null),
    addEventListener() {},
  };
  const loc = {
    href: 'https://elaris.test/' + search,
    search,
  };
  const ctx = {
    document: doc,
    location: loc,
    history: {
      replaceState(_state, _title, url) {
        loc.href = 'https://elaris.test' + url;
        loc.search = new URL(loc.href).search;
      },
    },
    navigator: {},
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(script, ctx, { filename: 'public/kiosk.js' });
  return { ctx, body, doc, loc, elements };
}

describe('Kiosk mode', () => {
  it('enters and exits kiosk mode with URL sync and body class', () => {
    const { ctx, body, loc } = loadKiosk('?site=2');
    const kiosk = ctx.ELARIS_KIOSK;
    expect(kiosk.isActive()).toBe(false);

    kiosk.enter({ fullscreen: false });
    expect(kiosk.isActive()).toBe(true);
    expect(body.classList.contains('kiosk-mode')).toBe(true);
    expect(loc.search).toContain('kiosk=1');
    expect(loc.search).toContain('site=2');

    kiosk.exit({ fullscreen: false });
    expect(kiosk.isActive()).toBe(false);
    expect(body.classList.contains('kiosk-mode')).toBe(false);
    expect(loc.search).not.toContain('kiosk=1');
    expect(loc.search).toContain('site=2');
  });

  it('boots directly into kiosk mode from ?kiosk=1', () => {
    const { ctx, body } = loadKiosk('?kiosk=1');
    expect(ctx.ELARIS_KIOSK.isActive()).toBe(true);
    expect(body.classList.contains('kiosk-mode')).toBe(true);
  });

  it('injects the topbar launcher and the always-reachable exit button', () => {
    const { elements } = loadKiosk('');
    expect(elements.has('kioskBtn')).toBe(true);
    expect(elements.has('kioskExitBtn')).toBe(true);
    expect(elements.get('kioskExitBtn').className).toBe('kiosk-exit');
  });
});
