'use strict';
// src/api/devices_routes.js — /api/devices/*
const express = require('express');

function initDevicesRoutes({ dbApi, mqttApi, engine, access, requireEngineerAccess }) {
  const router = express.Router();
  const getIOByDeviceAndKey = dbApi.db.prepare(`SELECT * FROM io WHERE device_id=? AND key=? LIMIT 1`);

  function requireDeviceAccess(req, res, deviceId) {
    const ref = access.getDeviceSiteRef(deviceId);
    if (!ref) { res.status(404).json({ ok: false, error: 'device_not_found' }); return false; }
    if (!access.canAccessSiteRef(req, ref)) { res.status(403).json({ ok: false, error: 'forbidden' }); return false; }
    return true;
  }

  router.get('/', (req, res) => {
    const devices = dbApi.listDevicesFromState
      .all()
      .map(r => r.device_id)
      .filter(id => access.canAccessSiteRef(req, access.getDeviceSiteRef(id)));
    res.json({ devices });
  });

  router.get('/:id/state', (req, res) => {
    if (!requireDeviceAccess(req, res, req.params.id)) return;
    res.json({ deviceId: req.params.id, state: dbApi.getDeviceState.all(req.params.id) });
  });

  router.get('/:id/io', (req, res) => {
    if (!requireDeviceAccess(req, res, req.params.id)) return;
    res.json({ deviceId: req.params.id, io: dbApi.listIOByDevice.all(req.params.id) });
  });

  // Display-only rename: updates the card label (friendly_name). The transport identity
  // (name/device_id, mqtt_topic_root, command/state topics) stays untouched so existing
  // readings and outbound commands keep working.
  router.patch('/:id', requireEngineerAccess, (req, res) => {
    const body = req.body || {};
    if (body.friendly_name === undefined) {
      return res.status(400).json({ ok: false, error: 'missing_friendly_name' });
    }
    let deviceId = String(req.params.id || '').trim();
    try { if (typeof dbApi.resolveDeviceId === 'function') deviceId = dbApi.resolveDeviceId(deviceId); } catch (_) {}
    if (!requireDeviceAccess(req, res, deviceId)) return;
    try {
      const out = dbApi.setDeviceDisplayName(deviceId, body.friendly_name);
      if (!out.ok) return res.status(out.error === 'device_not_found' ? 404 : 400).json(out);
      res.json({ ...out, display_only: true });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e?.message || e) });
    }
  });

  router.post('/:id/command', requireEngineerAccess, (req, res) => {
    if (!requireDeviceAccess(req, res, req.params.id)) return;
    const { key, value } = req.body || {};
    if (!key) return res.status(400).json({ ok: false, error: 'Missing key' });

    const io = getIOByDeviceAndKey.get(req.params.id, key);
    if (!io) return res.status(404).json({ ok: false, error: 'io_not_found' });

    if (engine?.sendIOCommand) {
      const result = engine.sendIOCommand(io, value ?? 'TOGGLE', {
        reason: 'Manual device command',
        source: 'api.devices.command',
      });
      return res.status(result.ok ? 200 : 400).json({ ...result, ts: Date.now() });
    }

    const result = mqttApi.sendCommand(req.params.id, key, value ?? 'TOGGLE');
    res.json({ ok: true, sent: result, ts: Date.now() });
  });

  return router;
}

module.exports = { initDevicesRoutes };
