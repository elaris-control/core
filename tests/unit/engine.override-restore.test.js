import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';
import engineModule from '../../src/automation/engine.js';
import scheduledLightModule from '../../src/automation/scheduled_light.js';

const { initDB } = dbModule;
const { AutomationEngine } = engineModule;
const { scheduledLightHandler } = scheduledLightModule;

const tempDirs = [];
const openHandles = [];

function setup({ ioType = 'relay', key = 'relay_1', stateValue = null, schedule = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-override-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  const db = api.db;
  openHandles.push(db);

  const ts = Date.now();
  const inserted = db.prepare(`
    INSERT INTO io(device_id, key, group_name, type, name, created_ts, enabled)
    VALUES(?, ?, 'state', ?, ?, ?, 1)
  `).run('test_1v3', key, ioType, key, ts);
  const ioId = Number(inserted.lastInsertRowid);

  db.prepare(`INSERT INTO device_state(device_id, key, value, ts) VALUES('test_1v3', ?, ?, ?)`)
    .run(`state.${key}`, stateValue, ts);

  const sent = [];
  const engine = new AutomationEngine({ db, broadcast: () => {} });
  engine.setMqttApi({
    sendCommand(deviceId, ioKey, value, topicRoot) {
      const call = { deviceId, ioKey, value, topicRoot };
      sent.push(call);
      return call;
    },
  });

  if (schedule) {
    engine.register('scheduled_light', scheduledLightHandler);
    const site = api.getDefaultSite.get();
    const inst = db.prepare(`
      INSERT INTO module_instances(site_id, module_id, name, active, config, created_ts)
      VALUES(?, 'scheduled_light', 'Garden Light', 1, NULL, ?)
    `).run(site.id, ts);
    const instanceId = Number(inst.lastInsertRowid);
    db.prepare(`INSERT INTO module_mappings(instance_id, input_key, io_id) VALUES(?, 'light_relay', ?)`)
      .run(instanceId, ioId);
    const setSetting = db.prepare(`
      INSERT INTO module_settings(instance_id, key, value, updated_ts) VALUES(?, ?, ?, ?)
    `);
    setSetting.run(instanceId, 'schedule_on', schedule.on, ts);
    setSetting.run(instanceId, 'schedule_off', schedule.off, ts);
  }

  return { engine, ioId, sent, db };
}

afterEach(() => {
  vi.useRealTimers();
  while (openHandles.length) {
    const handle = openHandles.pop();
    try { if (handle.open) handle.close(); } catch {}
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('IO override Clear (AUTO) restores the output immediately', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 20, 10, 0, 0));
  });

  it('drives an unowned relay to OFF even when the cached state is already OFF', () => {
    const { engine, ioId, sent } = setup({ ioType: 'relay', key: 'relay_1', stateValue: 'OFF' });

    engine.setIOOverride(ioId, { value: 'ON', active: true, permanent: true, real: true });
    expect(sent.at(-1)).toMatchObject({ ioKey: 'relay_1', value: 'ON' });

    engine.setIOOverride(ioId, { value: '', active: false });

    expect(sent.at(-1)).toMatchObject({ ioKey: 'relay_1', value: 'OFF' });
    expect(engine.getIOOverrides()).toEqual({});
  });

  it('drives an unowned AO to 0 when the override is cleared', () => {
    const { engine, ioId, sent } = setup({ ioType: 'ao', key: 'ao_1', stateValue: '0' });

    engine.setIOOverride(ioId, { value: '100', active: true, permanent: true, real: true });
    expect(sent.at(-1)).toMatchObject({ ioKey: 'ao_1', value: '100' });

    engine.setIOOverride(ioId, { value: '', active: false });

    expect(sent.at(-1)).toMatchObject({ ioKey: 'ao_1', value: '0' });
  });

  it('re-evaluates schedule/time and turns the relay OFF when outside the schedule window', () => {
    const { engine, ioId, sent } = setup({
      ioType: 'relay',
      key: 'relay_1',
      stateValue: 'ON',
      schedule: { on: '18:00', off: '23:00' },
    });

    engine.setIOOverride(ioId, { value: 'ON', active: true, permanent: true, real: false });
    engine.setIOOverride(ioId, { value: '', active: false });

    expect(sent.at(-1)).toMatchObject({ ioKey: 'relay_1', value: 'OFF' });
  });

  it('re-evaluates schedule/time and turns the relay ON when inside the schedule window', () => {
    const { engine, ioId, sent } = setup({
      ioType: 'relay',
      key: 'relay_1',
      stateValue: 'OFF',
      schedule: { on: '09:00', off: '11:00' },
    });

    engine.setIOOverride(ioId, { value: 'OFF', active: true, permanent: true, real: false });
    engine.setIOOverride(ioId, { value: '', active: false });

    expect(sent.at(-1)).toMatchObject({ ioKey: 'relay_1', value: 'ON' });
  });

  it('restores the output when a timed override expires', () => {
    const { engine, ioId, sent } = setup({ ioType: 'relay', key: 'relay_1', stateValue: 'ON' });

    engine.setIOOverride(ioId, { value: 'ON', active: true, permanent: false, duration_ms: 1000, real: false });
    vi.advanceTimersByTime(2000);

    expect(engine.pruneExpiredIOOverrides()).toBe(true);
    expect(sent.at(-1)).toMatchObject({ ioKey: 'relay_1', value: 'OFF' });
  });
});
