import { describe, it, expect } from 'vitest';
import floorplanUtils from '../../src/floorplan_utils.js';

const { sanitizeFloorplanLayout, clamp01, MAX_FLOORS, MAX_MARKERS, MAX_SHAPES } = floorplanUtils;

describe('floorplan layout sanitisation (v2)', () => {
  it('migrates a legacy v1 layout into one floor', () => {
    const out = sanitizeFloorplanLayout({
      version: 1,
      title: '  Ground Floor  ',
      markers: [
        { io_id: 5, x: 0.2, y: 0.4, label: 'Lamp' },
        { io_id: 5, x: 0.9, y: 0.9 },
        { io_id: 'bad', x: 0.1, y: 0.1 },
        { io_id: 6, x: -3, y: 8, label: '  ' },
      ],
    });
    expect(out.version).toBe(2);
    expect(out.floors).toHaveLength(1);
    expect(out.floors[0].name).toBe('Ground Floor');
    expect(out.floors[0].markers).toEqual([
      { io_id: 5, x: 0.2, y: 0.4, label: 'Lamp' },
      { io_id: 6, x: 0, y: 1, label: null },
    ]);
    expect(out.floors[0].shapes).toEqual([]);
  });

  it('returns a safe default single-floor layout for non-object input', () => {
    expect(sanitizeFloorplanLayout(null)).toEqual({
      version: 2,
      floors: [{ id: 'floor-1', name: 'Floor Plan', background: null, bg_fit: 'stretch', markers: [], shapes: [], scenes: [] }],
    });
    expect(sanitizeFloorplanLayout({ floors: [] }).floors).toHaveLength(1);
    expect(clamp01('bad')).toBe(0.5);
  });

  it('sanitises background fit and scene ids', () => {
    const out = sanitizeFloorplanLayout({
      floors: [
        { name: 'F', bg_fit: 'CONTAIN', scenes: [3, 3, 'x', 0, -1, 2.5, 7] },
        { name: 'G', bg_fit: 'weird', scenes: [] },
      ],
    });
    expect(out.floors[0].bg_fit).toBe('contain');
    expect(out.floors[0].scenes).toEqual([3, 7]);
    expect(out.floors[1].bg_fit).toBe('stretch');
    expect(out.floors[1].scenes).toEqual([]);
    const many = sanitizeFloorplanLayout({ floors: [{ scenes: Array.from({ length: 30 }, (_, i) => i + 1) }] });
    expect(many.floors[0].scenes).toHaveLength(20);
  });

  it('sanitises floors, unique ids and caps floor count', () => {
    const floors = Array.from({ length: 12 }, (_, i) => ({ id: 'dup', name: `F${i}` }));
    const out = sanitizeFloorplanLayout({ floors });
    expect(out.floors).toHaveLength(MAX_FLOORS);
    expect(out.floors[0].id).toBe('dup');
    expect(new Set(out.floors.map((f) => f.id)).size).toBe(MAX_FLOORS);
  });

  it('sanitises room, label and line shapes and clamps geometry', () => {
    const out = sanitizeFloorplanLayout({
      floors: [{
        id: 'ground',
        name: 'Ground',
        shapes: [
          { id: 'r1', type: 'room', x: 0.9, y: 0.9, w: 0.5, h: 0.5, label: 'Kitchen', color: '#1D8CFF' },
          { id: 'r1', type: 'room', x: -1, y: -1, w: 0.1, h: 0.1, label: '  ', color: 'red; background:url(x)' },
          { id: 'l1', type: 'label', x: 2, y: -2, label: 'Hall', color: 'javascript:alert(1)' },
          { id: 'ln1', type: 'line', x1: -1, y1: 0.5, x2: 2, y2: 'bad', color: '#22d97a' },
          { id: 'x', type: 'polygon', x: 0.5, y: 0.5 },
          null,
        ],
      }],
    });
    const shapes = out.floors[0].shapes;
    expect(shapes.map((s) => s.type)).toEqual(['room', 'room', 'label', 'line']);
    expect(shapes[0]).toEqual({ id: 'r1', type: 'room', x: 0.9, y: 0.9, w: 0.1, h: 0.1, label: 'Kitchen', color: '#1d8cff' });
    expect(shapes[1].id).not.toBe('r1');
    expect(shapes[1].label).toBeNull();
    expect(shapes[1].color).toBeNull();
    expect(shapes[2]).toMatchObject({ type: 'label', x: 1, y: 0, label: 'Hall', color: null });
    expect(shapes[3]).toMatchObject({ type: 'line', x1: 0, y1: 0.5, x2: 1, y2: 0.8, color: '#22d97a' });
  });

  it('accepts only safe image data URLs and caps backgrounds', () => {
    expect(sanitizeFloorplanLayout({ background: 'https://evil.test/x.png' }).floors[0].background).toBeNull();
    expect(sanitizeFloorplanLayout({ background: 'javascript:alert(1)' }).floors[0].background).toBeNull();
    const png = 'data:image/png;base64,AAAA';
    expect(sanitizeFloorplanLayout({ background: png }).floors[0].background).toBe(png);
    const oversized = 'data:image/png;base64,' + 'A'.repeat(250 * 1024);
    expect(sanitizeFloorplanLayout({ background: oversized }).floors[0].background).toBeNull();
  });

  it('caps markers and shapes per floor and drops orphan/invalid markers', () => {
    const manyMarkers = Array.from({ length: 250 }, (_, i) => ({ io_id: i + 1, x: 0.5, y: 0.5 }));
    const manyShapes = Array.from({ length: 120 }, (_, i) => ({ type: 'label', x: 0.5, y: 0.5, label: `L${i}` }));
    const out = sanitizeFloorplanLayout({ floors: [{ name: 'F', markers: manyMarkers, shapes: manyShapes }] });
    expect(out.floors[0].markers).toHaveLength(MAX_MARKERS);
    expect(out.floors[0].shapes).toHaveLength(MAX_SHAPES);
  });
});
