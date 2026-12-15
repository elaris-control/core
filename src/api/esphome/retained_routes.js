'use strict';
// src/api/esphome/retained_routes.js — Engineer-only broker retained topic helper.
//   GET  /api/esphome/retained-topics?prefix=<prefix>
//   POST /api/esphome/retained-topics/clear { topics: [...] }
// Listing/clearing uses a separate MQTT client and never writes to the database.

const { normalizeRetainedPrefix, isSafeTopic, topicMatchesPrefix, listRetainedTopics, clearRetainedTopics } = require('../../esphome/retained_topics');

function mountRetainedRoutes({
  app,
  requireEngineerAccess,
  listRetainedFn = listRetainedTopics,
  clearRetainedFn = clearRetainedTopics,
  mqttUrl = process.env.MQTT_URL || 'mqtt://localhost:1883',
}) {
  const mountGet = typeof app.get === 'function' ? app.get.bind(app) : app.post.bind(app);
  const mountPost = typeof app.post === 'function' ? app.post.bind(app) : app.get.bind(app);

  mountGet('/api/esphome/retained-topics', requireEngineerAccess, async (req, res) => {
    const prefix = normalizeRetainedPrefix(req.query && req.query.prefix);
    if (!prefix) return res.status(400).json({ ok: false, error: 'invalid_prefix' });
    try {
      const out = await listRetainedFn({ url: mqttUrl, prefix });
      res.json(out);
    } catch (e) {
      const msg = String(e?.message || e);
      res.status(msg === 'invalid_prefix' ? 400 : 503).json({ ok: false, error: msg });
    }
  });

  mountPost('/api/esphome/retained-topics/clear', requireEngineerAccess, async (req, res) => {
    const prefix = normalizeRetainedPrefix(req.body?.prefix);
    if (!prefix) return res.status(400).json({ ok: false, error: 'invalid_prefix' });
    const topics = Array.isArray(req.body?.topics) ? req.body.topics.map((t) => String(t == null ? '' : t).trim()).filter(Boolean) : null;
    if (!topics || !topics.length) return res.status(400).json({ ok: false, error: 'topics_required' });
    if (topics.length > 1000) return res.status(400).json({ ok: false, error: 'too_many_topics' });
    if (topics.some((t) => !isSafeTopic(t))) return res.status(400).json({ ok: false, error: 'invalid_topic' });
    if (topics.some((t) => !topicMatchesPrefix(t, prefix))) {
      return res.status(400).json({ ok: false, error: 'topic_outside_prefix' });
    }
    if (req.body?.dry_run === true) {
      return res.json({ ok: true, dry_run: true, prefix, would_clear: Array.from(new Set(topics)), count: new Set(topics).size });
    }
    if (req.body?.confirm !== true) {
      return res.status(400).json({ ok: false, error: 'confirmation_required' });
    }
    try {
      const out = await clearRetainedFn({ url: mqttUrl, prefix, topics });
      res.json(out);
    } catch (e) {
      const msg = String(e?.message || e);
      const status = ['topics_required', 'too_many_topics', 'invalid_topic', 'invalid_prefix', 'topic_outside_prefix'].includes(msg) ? 400 : 503;
      res.status(status).json({ ok: false, error: msg });
    }
  });
}

module.exports = { mountRetainedRoutes };
