'use strict';
// src/api/esphome/retained_routes.js — Engineer-only broker retained topic helper.
//   GET  /api/esphome/retained-topics?prefix=<prefix>
//   POST /api/esphome/retained-topics/clear { topics: [...] }
// Listing/clearing uses a separate MQTT client and never writes to the database.

const { normalizeRetainedPrefix, listRetainedTopics, clearRetainedTopics } = require('../../esphome/retained_topics');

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
    const topics = Array.isArray(req.body?.topics) ? req.body.topics : null;
    if (!topics || !topics.length) return res.status(400).json({ ok: false, error: 'topics_required' });
    if (topics.length > 1000) return res.status(400).json({ ok: false, error: 'too_many_topics' });
    try {
      const out = await clearRetainedFn({ url: mqttUrl, topics });
      res.json(out);
    } catch (e) {
      const msg = String(e?.message || e);
      const status = ['topics_required', 'too_many_topics', 'invalid_topic'].includes(msg) ? 400 : 503;
      res.status(status).json({ ok: false, error: msg });
    }
  });
}

module.exports = { mountRetainedRoutes };
