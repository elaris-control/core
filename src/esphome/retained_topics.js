'use strict';
// Broker retained-topic helper (Engineer tools).
// Uses a dedicated short-lived MQTT connection so listing/clearing retained topics
// never feeds the ELARIS ingestion pipeline or touches the database.

const mqttDefault = require('mqtt');

function normalizeRetainedPrefix(raw) {
  let p = String(raw == null ? '' : raw).trim();
  if (!p) return null;
  if (p === '#' || p === '*') return '#';
  p = p.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!p) return null;
  if (p.endsWith('/#')) p = p.slice(0, -2);
  if (!p) return '#';
  p = p.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!p || p.includes('#') || p.includes('+')) return null;
  if (/^\$sys(\/|$)/i.test(p)) return null;
  return p;
}

function isSafeTopic(topic) {
  const t = String(topic == null ? '' : topic).trim();
  if (!t || t.length > 1024) return false;
  if (t.includes('#') || t.includes('+') || t.includes('\0')) return false;
  if (/^\$sys(\/|$)/i.test(t)) return false;
  return true;
}

function topicMatchesPrefix(topic, prefix) {
  const p = normalizeRetainedPrefix(prefix);
  const t = String(topic == null ? '' : topic).trim();
  if (!p || !isSafeTopic(t)) return false;
  if (p === '#') return true;
  return t === p || t.startsWith(`${p}/`);
}

function connectClient({ url, mqttOptions, mqttImpl }) {
  const impl = mqttImpl || mqttDefault;
  return impl.connect(url, {
    reconnectPeriod: 0,
    connectTimeout: 4000,
    clientId: `elaris-retained-${Math.random().toString(16).slice(2, 10)}`,
    ...(mqttOptions || {}),
  });
}

function listRetainedTopics({ url, prefix, timeoutMs = 900, mqttOptions, mqttImpl } = {}) {
  const normalized = normalizeRetainedPrefix(prefix);
  if (!normalized) return Promise.reject(new Error('invalid_prefix'));
  const subTopic = normalized === '#' ? '#' : `${normalized}/#`;
  const waitMs = Math.max(50, Number(timeoutMs) || 900);
  return new Promise((resolve, reject) => {
    const found = new Map();
    let settled = false;
    let timer = null;
    const client = connectClient({ url, mqttOptions, mqttImpl });
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { client.end(true); } catch (_) {}
      if (err) return reject(err);
      const topics = Array.from(found.values()).sort((a, b) => a.topic.localeCompare(b.topic));
      resolve({ ok: true, prefix: normalized, count: topics.length, topics });
    };
    client.once('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
    client.once('connect', () => {
      client.subscribe(subTopic, { qos: 0 }, (err) => {
        if (err) return finish(err);
        timer = setTimeout(() => finish(), waitMs);
      });
    });
    client.on('message', (topic, payload, packet) => {
      if (!packet || !packet.retain) return;
      const text = Buffer.isBuffer(payload) ? payload.toString('utf8') : String(payload == null ? '' : payload);
      found.set(topic, {
        topic,
        bytes: Buffer.byteLength(text, 'utf8'),
        payload_preview: text.length > 240 ? `${text.slice(0, 240)}…` : text,
      });
    });
  });
}

function clearRetainedTopics({ url, topics, prefix, mqttOptions, mqttImpl, settleMs = 250 } = {}) {
  const normalizedPrefix = normalizeRetainedPrefix(prefix);
  if (!normalizedPrefix) return Promise.reject(new Error('invalid_prefix'));
  const list = Array.isArray(topics) ? Array.from(new Set(topics.map((t) => String(t == null ? '' : t).trim()))) : [];
  if (!list.length) return Promise.reject(new Error('topics_required'));
  if (list.length > 1000) return Promise.reject(new Error('too_many_topics'));
  const bad = list.find((t) => !isSafeTopic(t));
  if (bad) return Promise.reject(new Error('invalid_topic'));
  const outside = list.find((t) => !topicMatchesPrefix(t, normalizedPrefix));
  if (outside) return Promise.reject(new Error('topic_outside_prefix'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const client = connectClient({ url, mqttOptions, mqttImpl });
    const finish = (err) => {
      if (settled) return;
      settled = true;
      try { client.end(true); } catch (_) {}
      if (err) return reject(err);
      resolve({ ok: true, cleared: list.length, topics: list });
    };
    client.once('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
    client.once('connect', () => {
      let pending = list.length;
      let failed = null;
      list.forEach((topic) => {
        client.publish(topic, '', { qos: 0, retain: true }, (err) => {
          if (err && !failed) failed = err;
          pending -= 1;
          if (pending === 0) {
            if (failed) return finish(failed);
            setTimeout(() => finish(), Math.max(0, Number(settleMs) || 0));
          }
        });
      });
    });
  });
}

module.exports = { normalizeRetainedPrefix, isSafeTopic, topicMatchesPrefix, listRetainedTopics, clearRetainedTopics };
