'use strict';
// src/api/esphome/native_discovery_routes.js — read-only LAN mDNS discovery route.
//   GET /api/esphome/native-discovery -> { ok, count, hosts[] }

const { discoverNativeHosts } = require('../../esphome/native_discovery');

function mountNativeDiscoveryRoutes({
  app,
  requireEngineerAccess,
  dataDir,
  discoverFn = discoverNativeHosts,
}) {
  const mountGet = typeof app.get === 'function' ? app.get.bind(app) : app.post.bind(app);
  mountGet('/api/esphome/native-discovery', requireEngineerAccess, async (req, res) => {
    try {
      const out = await discoverFn({ dataDir });
      if (!out || out.ok === false) return res.status(out?.error === 'esphome_not_installed' ? 503 : 500).json(out || { ok: false, error: 'discovery_failed' });
      res.json(out);
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });
}

module.exports = { mountNativeDiscoveryRoutes };
