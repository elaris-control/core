import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';

const { initDB } = dbModule;

const tempDirs = [];
const openHandles = [];

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-ha-discovery-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  openHandles.push(api.db);
  return api;
}

function coverPayload(extra = {}) {
  return JSON.stringify({
    object_id: 'blind1',
    device: { identifiers: ['esp-blind'], name: 'Living Blind' },
    command_topic: 'zigbee/blind1/set',
    state_topic: 'zigbee/blind1/state',
    ...extra,
  });
}

afterEach(() => {
  while (openHandles.length) {
    const handle = openHandles.pop();
    try { if (handle.open) handle.close(); } catch {}
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('HA discovery → pending_io (real SQLite)', () => {
  const topic = 'homeassistant/cover/node1/blind1/config';

  it('creates one pending row per facet, sharing the discovery topic', () => {
    const api = openTempDb();
    const result = api.noteHaDiscoveryEntity({ topic, payload: coverPayload(), ts: Date.now() });

    expect(result.ok).toBe(true);
    expect(result.reason).toBe('pending_upserted');
    expect(result.entities.map((e) => e.key).sort()).toEqual(['blind1', 'blind1_close', 'blind1_open', 'blind1_stop']);

    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(4);
    expect(new Set(pending.map((r) => r.ha_discovery_topic))).toEqual(new Set([topic]));

    const stateRow = pending.find((r) => r.key === 'blind1');
    expect(stateRow).toMatchObject({ command_topic: null, state_topic: 'zigbee/blind1/state', ha_component: 'cover' });

    const openRow = pending.find((r) => r.key === 'blind1_open');
    expect(openRow).toMatchObject({ command_topic: 'zigbee/blind1/set', state_topic: null });
    expect(JSON.parse(openRow.ha_config)._elaris).toMatchObject({ role: 'open', payload: 'OPEN', edge: true });
  });

  it('approves one facet without touching its siblings', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({ topic, payload: coverPayload(), ts: Date.now() });
    const openRow = api.listPendingIO.all().find((r) => r.key === 'blind1_open');

    const approved = api.approvePending({ pending_id: openRow.id, name: 'Blind Open' });
    expect(approved.ok).toBe(true);

    const approvedIo = api.listIOByDevice.all('esp-blind').find((r) => r.key === 'blind1_open');
    // Facet type from ha_config._elaris wins over the cover → di mapping.
    expect(approvedIo).toMatchObject({ type: 'relay', command_topic: 'zigbee/blind1/set' });

    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(3);
    expect(pending.map((r) => r.key).sort()).toEqual(['blind1', 'blind1_close', 'blind1_stop']);
  });

  it('re-publishing updates rows instead of duplicating them', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({ topic, payload: coverPayload(), ts: Date.now() });
    api.noteHaDiscoveryEntity({ topic, payload: coverPayload({ payload_open: 'UP' }), ts: Date.now() + 1000 });

    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(4);
    expect(JSON.parse(pending.find((r) => r.key === 'blind1_open').ha_config)._elaris.payload).toBe('UP');
  });

  it('deletes every pending facet on an empty payload and clears approved routing', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({ topic, payload: coverPayload(), ts: Date.now() });
    const openRow = api.listPendingIO.all().find((r) => r.key === 'blind1_open');
    api.approvePending({ pending_id: openRow.id, name: 'Blind Open' });

    const deleted = api.deleteHaDiscoveryEntity({ topic });
    expect(deleted.ok).toBe(true);
    expect(deleted.stateTopics).toContain('zigbee/blind1/state');

    expect(api.listPendingIO.all()).toHaveLength(0);
    const approvedIo = api.listIOByDevice.all('esp-blind');
    expect(approvedIo).toHaveLength(1);
    expect(approvedIo[0]).toMatchObject({ key: 'blind1_open', command_topic: null, state_topic: null });
  });

  it('lists one state topic per entity, approved winning over pending', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({ topic, payload: coverPayload(), ts: Date.now() });
    expect(api.listHaStateTopics()).toHaveLength(1);

    const stateRow = api.listPendingIO.all().find((r) => r.key === 'blind1');
    api.approvePending({ pending_id: stateRow.id, name: 'Blind State' });

    const rows = api.listHaStateTopics();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ device_id: 'esp-blind', key: 'blind1', state_topic: 'zigbee/blind1/state' });
  });

  it('keeps a single facet for a switch and surfaces it through listHaStateTopics', () => {
    const api = openTempDb();
    const result = api.noteHaDiscoveryEntity({
      topic: 'homeassistant/switch/node1/relay/config',
      payload: JSON.stringify({
        object_id: 'relay',
        command_topic: 'zigbee/relay/set',
        state_topic: 'zigbee/relay/state',
      }),
      ts: Date.now(),
    });

    expect(result.ok).toBe(true);
    expect(result.entities).toHaveLength(1);
    expect(api.listPendingIO.all()).toHaveLength(1);
    expect(api.listHaStateTopics()).toHaveLength(1);
  });

  it('ignores unsupported components without writing anything', () => {
    const api = openTempDb();
    const result = api.noteHaDiscoveryEntity({
      topic: 'homeassistant/camera/node1/cam/config',
      payload: JSON.stringify({ object_id: 'cam', state_topic: 'cam/state' }),
      ts: Date.now(),
    });
    expect(result).toEqual({ ok: false, reason: 'unsupported_component', component: 'camera' });
    expect(api.listPendingIO.all()).toHaveLength(0);
    expect(api.listHaStateTopics()).toHaveLength(0);
  });

  it('registers the device on first discovery', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({ topic, payload: coverPayload(), ts: Date.now() });

    const row = api.db.prepare(`SELECT name, status, friendly_name FROM esphome_devices WHERE name=?`).get('esp-blind');
    expect(row).toBeTruthy();
    expect(row.status).toBe('seen');
    expect(row.friendly_name).toBe('Living Blind');
  });

  it('keeps discovery metadata when pending rows are canonicalised', () => {
    const api = openTempDb();
    api.noteHaDiscoveryEntity({ topic, payload: coverPayload(), ts: Date.now() });

    // This is what GET /api/pending-io runs for every device.
    api.normalizePendingRowsForDevice('esp-blind');

    const pending = api.listPendingIO.all();
    expect(pending).toHaveLength(4);
    const openRow = pending.find((r) => r.key === 'blind1_open');
    expect(openRow).toMatchObject({
      command_topic: 'zigbee/blind1/set',
      ha_component: 'cover',
      ha_discovery_topic: topic,
    });
    expect(JSON.parse(openRow.ha_config)._elaris).toMatchObject({ role: 'open', payload: 'OPEN' });

    const approved = api.approvePending({ pending_id: openRow.id, name: 'Blind Open' });
    expect(approved.ok).toBe(true);
    const io = api.listIOByDevice.all('esp-blind').find((r) => r.key === 'blind1_open');
    expect(io.command_topic).toBe('zigbee/blind1/set');
  });
});
