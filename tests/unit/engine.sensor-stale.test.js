import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dbModule from '../../src/db.js';
import engineModule from '../../src/automation/engine.js';

const { initDB } = dbModule;
const { AutomationEngine } = engineModule;

const tempDirs = [];
const openHandles = [];

function setup({ sensorTs = Date.now(), sensorValue = '19', relayTs = Date.now() - 24 * 60 * 60 * 1000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-stale-'));
  tempDirs.push(dir);
  const api = initDB(path.join(dir, 'elaris.db'));
  const db = api.db;
  openHandles.push(db);

  const ts = Date.now();
  const sensorIoId = Number(db.prepare(`
    INSERT INTO io(device_id, key, group_name, type, hw_type, kind, name, created_ts, enabled)
    VALUES('a16', 'temp_room', 'tele', 'sensor', 'analog', 'analog_input', 'Room Temp', ?, 1)
  `).run(ts).lastInsertRowid);
  const relayIoId = Number(db.prepare(`
    INSERT INTO io(device_id, key, group_name, type, hw_type, kind, name, created_ts, enabled)
    VALUES('a16', 'relay_1', 'state', 'relay', 'relay', 'relay', 'Relay 1', ?, 1)
  `).run(ts).lastInsertRowid);
  db.prepare(`INSERT INTO device_state(device_id, key, value, ts) VALUES('a16', 'tele.temp_room', ?, ?)`)
    .run(String(sensorValue), sensorTs);
  db.prepare(`INSERT INTO device_state(device_id, key, value, ts) VALUES('a16', 'state.relay_1', 'OFF', ?)`)
    .run(relayTs);

  const site = api.getDefaultSite.get();
  const instanceId = Number(db.prepare(`
    INSERT INTO module_instances(site_id, module_id, name, active, config, created_ts)
    VALUES(?, 'stale_test', 'Stale Test', 1, NULL, ?)
  `).run(site.id, ts).lastInsertRowid);
  db.prepare(`INSERT INTO module_mappings(instance_id, input_key, io_id) VALUES(?, 'temp_room', ?)`).run(instanceId, sensorIoId);
  db.prepare(`INSERT INTO module_mappings(instance_id, input_key, io_id) VALUES(?, 'light_relay', ?)`).run(instanceId, relayIoId);

  const calls = [];
  const sent = [];
  const broadcasts = [];
  const notify = vi.fn();
  const engine = new AutomationEngine({ db, broadcast: (ev) => broadcasts.push(ev) });
  engine.notify = notify;
  engine.setMqttApi({
    sendCommand(deviceId, ioKey, value) {
      const call = { deviceId, ioKey, value };
      sent.push(call);
      return call;
    },
  });
  engine.register('stale_test', (ctx, send) => {
    calls.push({
      temp: ctx.value('temp_room'),
      tempState: ctx.state('temp_room'),
      relay: ctx.state('light_relay'),
    });
    send('light_relay', 'ON', 'test demand');
  });

  const instance = engine._getInstances.all()[0];
  return { engine, instance, db, calls, sent, broadcasts, notify };
}

function setSensorState(db, value, ts) {
  db.prepare(`INSERT INTO device_state(device_id, key, value, ts) VALUES('a16', 'tele.temp_room', ?, ?)
    ON CONFLICT(device_id, key) DO UPDATE SET value=excluded.value, ts=excluded.ts`).run(String(value), ts);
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

describe('AutomationEngine sensor freshness fail-safe', () => {
  it('evaluates normally with a fresh periodic sensor and ignores old relay state age', () => {
    const { engine, instance, calls, sent, notify } = setup();
    engine.evaluate(instance);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ temp: 19, tempState: '19', relay: 'OFF' });
    expect(sent).toEqual([{ deviceId: 'a16', ioKey: 'relay_1', value: 'ON' }]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('skips module evaluation and notifies once when a periodic sensor is older than 120s', () => {
    const { engine, instance, calls, sent, broadcasts, notify } = setup({ sensorTs: Date.now() - 121 * 1000 });
    engine.evaluate(instance);

    expect(calls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      level: 'warning',
      tag: 'sensor_stale_a16_temp_room',
      cooldown_s: 300,
      title: expect.stringContaining('a16/temp_room'),
      body: expect.stringContaining('limit 120s'),
    }));
    expect(broadcasts.some((ev) => ev.type === 'sensor_stale' && ev.stale === true)).toBe(true);
    expect(broadcasts.some((ev) => ev.type === 'automation' && ev.instance === instance.id && ev.sensor_stale && ev.sensor_stale.key === 'temp_room')).toBe(true);
    expect(engine.getStaleSensors()).toHaveLength(1);
    const status = engine.getLiveStatus(instance.id);
    expect(status.sensor_stale).toMatchObject({
      device_id: 'a16',
      key: 'temp_room',
      state_key: 'tele.temp_room',
      reason: 'age',
      last_value: '19',
      limit_ms: 120000,
    });
    expect(status.sensor_stale.last_update_ts).toBeGreaterThan(0);
    expect(status.sensor_stale.last_update).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // ctx.value / ctx.state also return null for stale periodic sensors.
    const ctx = engine.makeCtx(instance);
    expect(ctx.value('temp_room')).toBeNull();
    expect(ctx.state('temp_room')).toBeNull();

    // Repeated ticks during the same stale episode do not spam notifications.
    engine.evaluate(instance);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('resumes automatically when the sensor becomes fresh and re-notifies on the next stale episode', () => {
    const { engine, instance, calls, sent, broadcasts, notify, db } = setup({ sensorTs: Date.now() - 121 * 1000 });
    engine.evaluate(instance);
    expect(calls).toHaveLength(0);
    expect(notify).toHaveBeenCalledTimes(1);

    setSensorState(db, '20', Date.now());
    engine.evaluate(instance);
    expect(calls).toHaveLength(1);
    expect(calls[0].temp).toBe(20);
    expect(sent).toHaveLength(1);
    expect(engine.getStaleSensors()).toHaveLength(0);
    expect(engine.getLiveStatus(instance.id).sensor_stale).toBeNull();
    expect(broadcasts.some((ev) => ev.type === 'sensor_stale' && ev.stale === false)).toBe(true);
    expect(broadcasts.some((ev) => ev.type === 'automation' && ev.instance === instance.id && ev.sensor_stale === null)).toBe(true);

    setSensorState(db, '20', Date.now() - 121 * 1000);
    engine.evaluate(instance);
    expect(calls).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('treats a mapped periodic sensor with no reading yet as stale (no_data fail-safe)', () => {
    const { engine, instance, calls, notify, db } = setup();
    db.prepare(`DELETE FROM device_state WHERE device_id='a16' AND key='tele.temp_room'`).run();
    engine.evaluate(instance);
    expect(calls).toHaveLength(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].body).toContain('no reading yet');
  });

  it('drives mapped outputs to rest state (OFF/0) when a sensor goes stale', () => {
    const { engine, instance, calls, sent, notify, db } = setup({ sensorTs: Date.now() - 121 * 1000 });
    db.prepare(`UPDATE device_state SET value='ON' WHERE device_id='a16' AND key='state.relay_1'`).run();
    engine.evaluate(instance);
    expect(calls).toHaveLength(0);
    expect(sent).toEqual([{ deviceId: 'a16', ioKey: 'relay_1', value: 'OFF' }]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].body).toContain('Safe state: relay_1=OFF');
    const log = db.prepare(`SELECT action, reason FROM automation_log ORDER BY id DESC LIMIT 1`).get();
    expect(log.action).toBe('SENSOR_STALE_SAFE_OFF');
    const status = engine.getLiveStatus(instance.id);
    expect(status.sensor_stale.safe_outputs).toEqual(['relay_1=OFF']);
  });

  it('does not override a manually forced output when applying stale safe state', () => {
    const { engine, instance, sent, db } = setup({ sensorTs: Date.now() - 121 * 1000 });
    db.prepare(`UPDATE device_state SET value='ON' WHERE device_id='a16' AND key='state.relay_1'`).run();
    const relayIo = db.prepare(`SELECT id FROM io WHERE device_id='a16' AND key='relay_1'`).get();
    engine.setIOOverride(relayIo.id, { value: 'ON', active: true, permanent: true });
    engine.evaluate(instance);
    expect(sent).toHaveLength(0);
  });

  it('treats a fresh-timestamp nan reading as stale invalid data (fail-safe)', () => {
    const { engine, instance, calls, sent, broadcasts, notify } = setup({ sensorValue: 'nan', sensorTs: Date.now() });
    engine.evaluate(instance);
    expect(calls).toHaveLength(0);
    expect(sent).toHaveLength(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0].body).toContain('invalid reading "nan"');
    expect(broadcasts.some((ev) => ev.type === 'sensor_stale' && ev.stale === true)).toBe(true);
    const staleStatus = engine.getLiveStatus(instance.id).sensor_stale;
    expect(staleStatus).toMatchObject({ key: 'temp_room', reason: 'invalid_value', last_value: 'nan' });
    expect(staleStatus.last_update_ts).toBeGreaterThan(0);
    const ctx = engine.makeCtx(instance);
    expect(ctx.value('temp_room')).toBeNull();
    expect(ctx.state('temp_room')).toBeNull();
  });

  it('lets a manual IO override bypass the stale sensor guard', () => {
    const { engine, instance, calls, db } = setup({ sensorTs: Date.now() - 121 * 1000 });
    db.prepare(`INSERT INTO module_mappings(instance_id, input_key, io_id) VALUES(?, 'temp_override', (SELECT id FROM io WHERE device_id='a16' AND key='temp_room'))`)
      .run(instance.id);
    const sensorIo = db.prepare(`SELECT id FROM io WHERE device_id='a16' AND key='temp_room'`).get();
    engine.setIOOverride(sensorIo.id, { value: '21', active: true, permanent: true });
    engine.evaluate(instance);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.at(-1).temp).toBe(21);
  });
});
