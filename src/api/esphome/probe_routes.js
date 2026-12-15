'use strict';
// src/api/esphome/probe_routes.js — READ-ONLY endpoints:
//   GET /api/esphome/ports/probe  -> chip / MAC / flash size per serial port
//   GET /api/esphome/boards       -> board list from the installed ESPHome package
// These never flash, never write YAML and never touch the database.

const { probePorts, listEspHomeBoards } = require('../../esphome/device_probe');
const { listEspHomeDevices, searchDevices } = require('../../esphome/device_catalog');

function mountProbeRoutes({
  app,
  dataDir,
  requireEngineerAccess,
  probePortsFn = probePorts,
  listBoardsFn = listEspHomeBoards,
  listDevicesFn = listEspHomeDevices,
}) {
  const mountGet = typeof app.get === 'function' ? app.get.bind(app) : app.post.bind(app);

  mountGet('/api/esphome/ports/probe', requireEngineerAccess, async (req, res) => {
    try {
      const rawPorts = req.query && req.query.ports;
      const ports = rawPorts
        ? String(rawPorts).split(',').map((p) => p.trim()).filter(Boolean)
        : undefined;

      const result = await probePortsFn({ dataDir, ports });
      const notInstalled = (result.ports || []).some((p) => p.error === 'esphome_not_installed');
      if (notInstalled) {
        return res.status(503).json({ ...result, ok: false, error: 'esphome_not_installed' });
      }
      res.json(result);
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });

  mountGet('/api/esphome/boards', requireEngineerAccess, async (_req, res) => {
    try {
      const result = await listBoardsFn({ dataDir });
      if (!result.ok) {
        const status = result.error === 'esphome_not_installed' ? 503 : 500;
        return res.status(status).json(result);
      }
      res.json(result);
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });

  // ESPHome's own device catalog (github.com/esphome/devices.esphome.io).
  // Read-only, cached on disk so it still answers when the Pi is offline.
  mountGet('/api/esphome/device-catalog', requireEngineerAccess, async (req, res) => {
    try {
      const result = await listDevicesFn({ dataDir });
      if (!result.ok) {
        return res.status(503).json(result);
      }
      const found = searchDevices(result.devices, {
        q: req.query && req.query.q,
        limit: req.query && req.query.limit,
        offset: req.query && req.query.offset,
      });
      res.json({
        ok: true,
        source: result.source || 'esphome-devices',
        stale: !!result.stale,
        total: result.count,
        ...found,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });
}

module.exports = { mountProbeRoutes };
