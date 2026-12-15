import { describe, it, expect } from 'vitest';
import net from 'net';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import retainedModule from '../../src/esphome/retained_topics.js';

const { listRetainedTopics, clearRetainedTopics } = retainedModule;

async function withBroker(fn) {
  const broker = await Aedes.createBroker();
  const server = net.createServer(broker.handle);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `mqtt://127.0.0.1:${port}`;
  const client = mqtt.connect(url, { reconnectPeriod: 0 });
  await new Promise((resolve, reject) => {
    client.once('connect', resolve);
    client.once('error', reject);
  });
  const publishRetained = (topic, payload) => new Promise((resolve, reject) => {
    client.publish(topic, payload, { qos: 0, retain: true }, (err) => (err ? reject(err) : resolve()));
  });
  try {
    await fn({ url, publishRetained, client });
  } finally {
    try { client.end(true); } catch {}
    try { await new Promise((resolve) => server.close(() => resolve())); } catch {}
    try { await broker.close(); } catch {}
  }
}

describe('retained topics helper over a real broker', () => {
  it('lists retained topics under a prefix and clears only the selected ones', async () => {
    await withBroker(async ({ url, publishRetained }) => {
      await publishRetained('homeassistant/switch/old_1/config', '{"a":1}');
      await publishRetained('homeassistant/cover/old_2/config', '{"b":2}');
      await publishRetained('other/topic/keep', 'keep');

      const listed = await listRetainedTopics({ url, prefix: 'homeassistant', timeoutMs: 120 });
      expect(listed.ok).toBe(true);
      expect(listed.topics.map((t) => t.topic).sort()).toEqual([
        'homeassistant/cover/old_2/config',
        'homeassistant/switch/old_1/config',
      ]);

      const cleared = await clearRetainedTopics({ url, prefix: 'homeassistant', topics: ['homeassistant/switch/old_1/config'], settleMs: 80 });
      expect(cleared).toEqual({ ok: true, cleared: 1, topics: ['homeassistant/switch/old_1/config'] });

      await expect(clearRetainedTopics({ url, prefix: 'other', topics: ['homeassistant/cover/old_2/config'] }))
        .rejects.toThrow('topic_outside_prefix');

      const afterHa = await listRetainedTopics({ url, prefix: 'homeassistant', timeoutMs: 120 });
      expect(afterHa.topics.map((t) => t.topic)).toEqual(['homeassistant/cover/old_2/config']);

      const afterOther = await listRetainedTopics({ url, prefix: 'other', timeoutMs: 120 });
      expect(afterOther.topics.map((t) => t.topic)).toEqual(['other/topic/keep']);
    });
  });

  it('rejects unsafe topics', async () => {
    await expect(clearRetainedTopics({ url: 'mqtt://127.0.0.1:1', prefix: '#', topics: ['$SYS/broker/uptime'] }))
      .rejects.toThrow('invalid_topic');
    await expect(clearRetainedTopics({ url: 'mqtt://127.0.0.1:1', topics: ['homeassistant/a'] }))
      .rejects.toThrow('invalid_prefix');
  });
});
