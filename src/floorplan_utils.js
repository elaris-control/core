'use strict';
// Pure validation/normalisation helpers for Floor Plan layouts (version 2).

const MAX_FLOORS = 8;
const MAX_MARKERS = 200;
const MAX_SHAPES = 80;
const MAX_BACKGROUND_CHARS = 240 * 1024;
const BACKGROUND_RE = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const BG_FITS = new Set(['stretch', 'contain', 'cover']);
const MAX_SCENES_PER_FLOOR = 20;

function clamp01(value, fallback = 0.5) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function clampRange(value, min, max, fallback) {
  const n = Number(value);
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
  const trimmed = value.trim();
  return COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

function sanitizeLabel(value, maxLength = 60) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, maxLength);
  return text || null;
}

function makeUniqueId(rawValue, prefix, index, seen) {
  let id = rawValue === null || rawValue === undefined
    ? ''
    : String(rawValue).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!id || !ID_RE.test(id) || seen.has(id)) {
    let n = index + 1;
    do {
      id = `${prefix}-${n}`;
      n += 1;
    } while (seen.has(id));
  }
  seen.add(id);
  return id;
}

function sanitizeMarkers(rawMarkers) {
  const markers = [];
  const seen = new Set();
  const list = Array.isArray(rawMarkers) ? rawMarkers.slice(0, MAX_MARKERS) : [];
  for (const raw of list) {
    const ioId = Number(raw && raw.io_id);
    if (!Number.isInteger(ioId) || ioId <= 0 || seen.has(ioId)) continue;
    seen.add(ioId);
    markers.push({
      io_id: ioId,
      x: round4(clamp01(raw && raw.x)),
      y: round4(clamp01(raw && raw.y)),
      label: sanitizeLabel(raw && raw.label, 60),
    });
  }
  return markers;
}

function sanitizeShapes(rawShapes) {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(rawShapes) ? rawShapes.slice(0, MAX_SHAPES) : [];
  list.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const type = String(raw.type || '').trim().toLowerCase();
    if (!['room', 'label', 'line'].includes(type)) return;
    const id = makeUniqueId(raw.id, 'shape', index, seen);
    const color = sanitizeColor(raw.color);
    const label = sanitizeLabel(raw.label, 60);
    if (type === 'room') {
      const x = clamp01(raw.x);
      const y = clamp01(raw.y);
      const w = clampRange(raw.w, 0.02, Math.max(0.02, 1 - x), 0.3);
      const h = clampRange(raw.h, 0.02, Math.max(0.02, 1 - y), 0.2);
      out.push({ id, type, x: round4(x), y: round4(y), w: round4(w), h: round4(h), label, color });
    } else if (type === 'label') {
      out.push({ id, type, x: round4(clamp01(raw.x)), y: round4(clamp01(raw.y)), label, color });
    } else {
      out.push({
        id,
        type,
        x1: round4(clamp01(raw.x1, 0.2)),
        y1: round4(clamp01(raw.y1, 0.2)),
        x2: round4(clamp01(raw.x2, 0.8)),
        y2: round4(clamp01(raw.y2, 0.8)),
        color,
      });
    }
  });
  return out;
}

function sanitizeBgFit(value) {
  const fit = String(value == null ? '' : value).trim().toLowerCase();
  return BG_FITS.has(fit) ? fit : 'stretch';
}

function sanitizeSceneIds(value) {
  const out = [];
  const seen = new Set();
  const list = Array.isArray(value) ? value.slice(0, MAX_SCENES_PER_FLOOR) : [];
  for (const raw of list) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function sanitizeFloor(raw, index, usedFloorIds) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const name = (src.name != null ? String(src.name) : src.title != null ? String(src.title) : '')
    .trim().slice(0, 80) || `Floor ${index + 1}`;
  const id = makeUniqueId(src.id, 'floor', index, usedFloorIds);
  return {
    id,
    name,
    background: sanitizeBackground(src.background),
    bg_fit: sanitizeBgFit(src.bg_fit),
    markers: sanitizeMarkers(src.markers),
    shapes: sanitizeShapes(src.shapes),
    scenes: sanitizeSceneIds(src.scenes),
  };
}

function sanitizeFloorplanLayout(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const hasFloors = Array.isArray(src.floors) && src.floors.length > 0;
  const rawFloors = hasFloors
    ? src.floors.slice(0, MAX_FLOORS)
    : [{
      name: src.title != null ? src.title : 'Floor Plan',
      background: src.background,
      markers: src.markers,
      shapes: src.shapes,
    }];
  const usedFloorIds = new Set();
  const floors = rawFloors.map((floor, index) => sanitizeFloor(floor, index, usedFloorIds));
  return { version: 2, floors };
}

module.exports = {
  sanitizeFloorplanLayout,
  clamp01,
  sanitizeBackground,
  sanitizeShapes,
  sanitizeBgFit,
  sanitizeSceneIds,
  MAX_SCENES_PER_FLOOR,
  MAX_FLOORS,
  MAX_MARKERS,
  MAX_SHAPES,
  MAX_BACKGROUND_CHARS,
};
