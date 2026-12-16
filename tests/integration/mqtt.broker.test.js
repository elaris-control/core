import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { Aedes } from 'aedes';
import dbModule from '../../src/db.js';
import mqttModule from '../../src/mqtt.js';

const { initDB } = dbModule;
const { initMQTT } = mqttModule;

const cleanups = [];

async function waitFor(predicate, label = 'condition', timeout = 6000) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function publish(client, topic, payload) {
  return new Promise((resolve, reject) => {
    client.publish(topic, payload, { qos: 0, retain: true }, (err) => (err ? reject(err) : resolve()));
  });
}

async function openHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elaris-mqtt-broker-'));
  const api = initDB(path.join(dir, 'elaris.db'));
  const broker = await Aedes.createBroker();
  const server = net.createServer(broker.handle);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const mqttApi = initMQTT({
    url: `mqtt://127.0.0.1:${port}`,
    dbApi: api,
    broadcast: () => {},
  });
  const harness = { api, broker, server, dir, client: mqttApi.client };
  cleanups.push(harness);
  await waitFor(() => mqttApi.client.connected, 'MQTT client connect');
  return harness;
}

afterEach(async () => {
  while (cleanups.length) {
    const { client, server, broker, api, dir } = cleanups.pop();
    try { client?.end(true); } catch {}
    try { await new Promise((resolve) => server.close(() => resolve())); } catch {}
    try { await broker.close(); } catch {}
    try { if (api.db.open) api.db.close(); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

describe('MQTT pipeline over a real broker (embedded Aedes)', () => {
  it('HA cover discovery → pending → approve keeps command_topic/state_topic (P0-A)', async () => {
    const { api, client } = await openHarness();

    await publish(client, 'homeassistant/cover/node1/blind1/config', JSON.stringify({
      object_id: 'blind1',
      device: { identifiers: ['esp-blind'], name: 'Living Blind' },
      command_topic: 'zigbee/blind1/set',
      state_topic: 'zigbee/blind1/state',
    }));

    await waitFor(() => api.listPendingIO.all().length === 4, '4 cover pending facets');

    // Opening the Installer canonicalises pending rows; discovery metadata must survive.
    api.normalizePendingRowsForDevice('esp-blind');

    const pending = api.listPendingIO.all();
    const openRow = pending.find((row) => row.key === 'blind1_open');
    const stateRow = pending.find((row) => row.key === 'blind1');
    expect(openRow).toMatchObject({
      device_id: 'esp-blind',
      group_name: 'state',
      command_topic: 'zigbee/blind1/set',
      ha_discovery_topic: 'homeassistant/cover/node1/blind1/config',
    });
    expect(stateRow).toMatchObject({
      device_id: 'esp-blind',
      group_name: 'state',
      state_topic: 'zigbee/blind1/state',
    });

    const approvedOpen = api.approvePending({ pending_id: openRow.id, name: 'Blind Open' });
    expect(approvedOpen.ok).toBe(true);
    const approvedState = api.approvePending({ pending_id: stateRow.id, name: 'Blind State' });
    expect(approvedState.ok).toBe(true);

    const approvedIo = api.listIOByDevice.all('esp-blind');
    expect(approvedIo.find((row) => row.key === 'blind1_open')).toMatchObject({
      type: 'relay',
      command_topic: 'zigbee/blind1/set',
    });
    expect(approvedIo.find((row) => row.key === 'blind1')).toMatchObject({
      state_topic: 'zigbee/blind1/state',
    });
    // Sibling facets stay pending.
    expect(api.listPendingIO.all().map((row) => row.key).sort()).toEqual(['blind1_close', 'blind1_stop']);

    // mqtt.js subscribed the facet state topic: a live HA state updates the cached state.
    await publish(client, 'zigbee/blind1/state', 'open');
    await waitFor(
      () => api.getDeviceState.all('esp-blind').some((row) => row.key === 'state.blind1' && row.value === 'ON'),
      'HA cover state cached as ON',
    );
  });

  it('rename keeps approved IO and a replayed old topic lands on the new card', async () => {
    const { api, client } = await openHarness();

    await publish(client, 'plug-a/status', 'online');
    await waitFor(() => api.findEspHomeRegistry('plug-a'), 'plug-a card from status');
    await publish(client, 'plug-a/switch/relay_1/state', 'ON');
    await waitFor(
      () => api.listPendingIO.all().some((row) => row.device_id === 'plug-a' && row.key === 'relay_1'),
      'pending relay_1 for plug-a',
    );

    const pendingRow = api.listPendingIO.all().find((row) => row.device_id === 'plug-a' && row.key === 'relay_1');
    expect(api.approvePending({ pending_id: pendingRow.id, name: 'Plug Relay' }).ok).toBe(true);
    expect(api.listIOByDevice.all('plug-a')).toHaveLength(1);

    api.renameEspHomeDevice('plug-a', 'plug-b');

    expect(api.listIOByDevice.all('plug-a')).toHaveLength(0);
    expect(api.listIOByDevice.all('plug-b').map((row) => row.key)).toEqual(['relay_1']);
    expect(api.resolveDeviceId('plug-a')).toBe('plug-b');
    expect(api.findEspHomeRegistry('plug-a')?.name).toBe('plug-b');

    // Retained replay of the old name must not create a second card or orphan pending rows.
    await publish(client, 'plug-a/status', 'online');
    await publish(client, 'plug-a/sensor/temp/state', '21.5');
    await waitFor(
      () => api.listPendingIO.all().some((row) => row.device_id === 'plug-b' && row.key === 'temp'),
      'old-topic pending row on renamed card',
    );

    const liveCards = api.db.prepare(`SELECT name FROM esphome_devices WHERE deleted_at IS NULL ORDER BY name`).all().map((r) => r.name);
    expect(liveCards).toEqual(['plug-b']);
    expect(api.listPendingIO.all().some((row) => row.device_id === 'plug-a')).toBe(false);
  });

  it('a third-party ESPHome YAML publishing standard topics appears by itself', async () => {
    const { api, client } = await openHarness();

    await publish(client, 'attic-node/sensor/temperature/state', '21.5');

    const card = await waitFor(() => api.findEspHomeRegistry('attic-node'), 'auto-discovered card');
    expect(card.name).toBe('attic-node');
    expect(card.mqtt_topic_root).toBeNull();
    await waitFor(
      () => api.listPendingIO.all().some((row) => row.device_id === 'attic-node' && row.key === 'temperature'),
      'pending temperature for attic-node',
    );
    const pending = api.listPendingIO.all().find((row) => row.key === 'temperature');
    expect(pending).toMatchObject({ device_id: 'attic-node', group_name: 'tele' });
    expect(api.findEspHomeRegistry('attic-node').status).toBe('online');
  });

  it('keeps device status out of pending IO and preserves binary_sensor component metadata', async () => {
    const { api, client } = await openHarness();

    await publish(client, 'a6-test/status', 'online');
    await publish(client, 'a6-test/binary_sensor/exp3_in1/state', 'OFF');
    await waitFor(
      () => api.listPendingIO.all().some((row) => row.device_id === 'a6-test' && row.key === 'exp3_in1'),
      'pending binary_sensor for a6-test',
    );
    await new Promise((resolve) => setTimeout(resolve, 120));

    const rows = api.listPendingIO.all().filter((row) => row.device_id === 'a6-test');
    expect(rows.map((row) => row.key)).toEqual(['exp3_in1']);
    expect(rows[0]).toMatchObject({ group_name: 'tele', ha_component: 'binary_sensor' });
  });

  it('esphome_autodiscover = 0 suppresses unknown standard-topic devices', async () => {
    const { api, client } = await openHarness();
    api.setAppSetting('esphome_autodiscover', '0');

    await publish(client, 'ghost-node/status', 'online');
    // Barrier: an ELARIS topic after the ghost message proves both were processed in order.
    await publish(client, 'elaris/known-dev/tele/temp', '1');
    await waitFor(
      () => api.listPendingIO.all().some((row) => row.device_id === 'known-dev'),
      'barrier message processed',
    );

    expect(api.db.prepare(`SELECT COUNT(*) AS c FROM esphome_devices WHERE name='ghost-node'`).get().c).toBe(0);
    expect(api.listPendingIO.all().some((row) => row.device_id === 'ghost-node')).toBe(false);
  });

  it('third-party standard switch/number discovery derives real command topics', async () => {
    const { api, client } = await openHarness();

    await publish(client, 'third-sw/switch/relay_1/state', 'ON');
    await publish(client, 'num-node/number/setpoint/state', '21.5');

    await waitFor(
      () => api.listPendingIO.all().some((row) => row.device_id === 'third-sw' && row.key === 'relay_1')
        && api.listPendingIO.all().some((row) => row.device_id === 'num-node' && row.key === 'setpoint'),
      'standard switch and number pending rows',
    );

    const relayPending = api.listPendingIO.all().find((row) => row.device_id === 'third-sw' && row.key === 'relay_1');
    expect(relayPending).toMatchObject({
      group_name: 'state',
      command_topic: 'third-sw/switch/relay_1/command',
      state_topic: 'third-sw/switch/relay_1/state',
      ha_component: 'switch',
    });
    expect(api.approvePending({ pending_id: relayPending.id, name: 'Third Relay' }).ok).toBe(true);
    const relayIo = api.listIOByDevice.all('third-sw').find((row) => row.key === 'relay_1');
    expect(relayIo).toMatchObject({
      type: 'relay',
      command_topic: 'third-sw/switch/relay_1/command',
      state_topic: 'third-sw/switch/relay_1/state',
    });

    const numPending = api.listPendingIO.all().find((row) => row.device_id === 'num-node' && row.key === 'setpoint');
    expect(numPending).toMatchObject({
      group_name: 'state',
      command_topic: 'num-node/number/setpoint/command',
      state_topic: 'num-node/number/setpoint/state',
      ha_component: 'number',
    });
    expect(api.approvePending({ pending_id: numPending.id, name: 'Setpoint' }).ok).toBe(true);
    const numIo = api.listIOByDevice.all('num-node').find((row) => row.key === 'setpoint');
    expect(numIo).toMatchObject({
      type: 'ao',
      command_topic: 'num-node/number/setpoint/command',
      state_topic: 'num-node/number/setpoint/state',
    });
  });

  it('keeps pending row ids stable across live state updates so approve cannot race', async () => {
    const { api, client } = await openHarness();
    await publish(client, 'live-node/sensor/temp_1/state', '20.0');
    await waitFor(
      () => api.listPendingIO.all().some((row) => row.device_id === 'live-node' && row.key === 'temp_1'),
      'first pending row',
    );
    const first = api.listPendingIO.all().find((row) => row.device_id === 'live-node' && row.key === 'temp_1');

    await publish(client, 'live-node/sensor/temp_1/state', '21.5');
    await waitFor(
      () => String(api.listPendingIO.all().find((row) => row.device_id === 'live-node' && row.key === 'temp_1')?.last_value || '') === '21.5',
      'updated pending value',
    );
    const second = api.listPendingIO.all().find((row) => row.device_id === 'live-node' && row.key === 'temp_1');
    expect(second.id).toBe(first.id);
    expect(api.approvePending({ pending_id: first.id, name: 'Live Temp', type: 'sensor' }).ok).toBe(true);
  });

  it('standard and ELARIS channels with the same canonical key collapse into one pending row', async () => {
    const { api, client } = await openHarness();

    await publish(client, 'dup-node/switch/relay_1/state', 'ON');
    await publish(client, 'elaris/dup-node/state/relay_1', 'ON');
    await publish(client, 'dup-node/sensor/ht_1/state', '21.5');
    await publish(client, 'elaris/dup-node/tele/ht_1', '21.5');

    await waitFor(() => {
      const rows = api.listPendingIO.all().filter((row) => row.device_id === 'dup-node');
      return rows.some((row) => row.key === 'relay_1') && rows.some((row) => row.key === 'ht_1');
    }, 'deduplicated pending rows');
    await new Promise((resolve) => setTimeout(resolve, 150));

    const rows = api.listPendingIO.all().filter((row) => row.device_id === 'dup-node');
    expect(rows.filter((row) => row.key === 'relay_1')).toHaveLength(1);
    expect(rows.filter((row) => row.key === 'ht_1')).toHaveLength(1);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.key === 'relay_1')).toMatchObject({
      command_topic: 'dup-node/switch/relay_1/command',
      state_topic: 'dup-node/switch/relay_1/state',
    });
    expect(rows.find((row) => row.key === 'ht_1')).toMatchObject({
      group_name: 'tele',
      state_topic: 'dup-node/sensor/ht_1/state',
    });
  });
});
