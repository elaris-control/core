'use strict';
// src/api/esphome/discovery_settings_routes.js — Engineer discovery settings API.
//   GET   /api/esphome/discovery-settings
//   PATCH /api/esphome/discovery-settings { ha_discovery_filter?, esphome_autodiscover? }
// Settings are read by the MQTT pipeline on each message, so changes apply immediately.

function parseBoolSetting(raw, fallback = true) {
  if (raw == null) return fallback;
  const v = String(raw).trim().toLowerCase();
  if (['0', 'false', 'no', 'off', 'disabled'].includes(v)) return false;
  if (['1', 'true', 'yes', 'on', 'enabled'].includes(v)) return true;
  return fallback;
}

function normalizeDiscoveryFilter(value) {
  if (value == null) return '';
  const raw = Array.isArray(value) ? value.join(',') : String(value);
  if (raw.length > 2000) return null;
  const tokens = raw.split(',').map((t) => t.trim()).filter(Boolean);
  const out = tokens.join(', ');
  if (out.length > 500) return null;
  return out;
}

function mountDiscoverySettingsRoutes({ app, requireEngineerAccess, dbApi }) {
  const mountGet = typeof app.get === 'function' ? app.get.bind(app) : app.post.bind(app);
  const mountPatch = typeof app.patch === 'function' ? app.patch.bind(app) : app.post.bind(app);

  function readSettings() {
    const filter = String(dbApi?.getAppSetting?.('ha_discovery_filter', '') || '');
    const rawAuto = dbApi?.getAppSetting?.('esphome_autodiscover', null);
    return {
      ok: true,
      ha_discovery_filter: filter,
      esphome_autodiscover: parseBoolSetting(rawAuto, true),
    };
  }

  mountGet('/api/esphome/discovery-settings', requireEngineerAccess, (req, res) => {
    try {
      res.json(readSettings());
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });

  mountPatch('/api/esphome/discovery-settings', requireEngineerAccess, (req, res) => {
    try {
      const body = req.body || {};
      const updates = [];
      if (body.ha_discovery_filter !== undefined) {
        const normalized = normalizeDiscoveryFilter(body.ha_discovery_filter);
        if (normalized === null) return res.status(400).json({ ok: false, error: 'filter_too_long' });
        updates.push(['ha_discovery_filter', normalized || null]);
      }
      if (body.esphome_autodiscover !== undefined) {
        const enabled = !(body.esphome_autodiscover === false || body.esphome_autodiscover === 0
          || ['0', 'false', 'no', 'off', 'disabled'].includes(String(body.esphome_autodiscover).trim().toLowerCase()));
        updates.push(['esphome_autodiscover', enabled ? '1' : '0']);
      }
      if (!updates.length) return res.status(400).json({ ok: false, error: 'no_fields' });
      for (const [key, value] of updates) {
        if (typeof dbApi?.setAppSetting !== 'function') return res.status(503).json({ ok: false, error: 'settings_unavailable' });
        dbApi.setAppSetting(key, value);
      }
      res.json(readSettings());
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e?.message || e) });
    }
  });
}

module.exports = { mountDiscoverySettingsRoutes, normalizeDiscoveryFilter, parseBoolSetting };
