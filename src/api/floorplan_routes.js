'use strict';
// /api/floorplan/:site_id — per-site floor plan layout stored in app_settings.

const express = require('express');
const { sanitizeFloorplanLayout } = require('../floorplan_utils');

const MAX_LAYOUT_BYTES = 900 * 1024;

function initFloorplanRoutes({ db, access, requireLogin, requireEngineerAccess }) {
  const router = express.Router();

  function requireSiteAccess(req, res, siteId) {
    const ref = access.getSiteRef(siteId);
    if (!ref) { res.status(404).json({ ok: false, error: 'site_not_found' }); return null; }
    if (!access.canAccessSiteRef(req, ref)) { res.status(403).json({ ok: false, error: 'forbidden' }); return null; }
    return ref;
  }

  function settingKey(siteId) {
    return `floorplan:${siteId}`;
  }

  router.get('/:site_id', requireLogin, (req, res) => {
    try {
      const siteId = Number(req.params.site_id);
      if (!requireSiteAccess(req, res, siteId)) return;
      const row = db.prepare('SELECT value, updated_ts FROM app_settings WHERE key = ?').get(settingKey(siteId));
      let raw = null;
      try { raw = row && row.value ? JSON.parse(row.value) : null; } catch (_) { raw = null; }
      const layout = sanitizeFloorplanLayout(raw || {});
      res.json({ ok: true, site_id: siteId, layout, updated_ts: row?.updated_ts || null });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e?.message || e) });
    }
  });

  router.put('/:site_id', requireLogin, requireEngineerAccess, (req, res) => {
    try {
      const siteId = Number(req.params.site_id);
      if (!requireSiteAccess(req, res, siteId)) return;
      const layout = sanitizeFloorplanLayout(req.body?.layout);
      const serialized = JSON.stringify(layout);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_LAYOUT_BYTES) {
        return res.status(413).json({ ok: false, error: 'layout_too_large' });
      }
      const ts = Date.now();
      db.prepare(`
        INSERT INTO app_settings(key, value, updated_ts) VALUES(?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_ts = excluded.updated_ts
      `).run(settingKey(siteId), serialized, ts);
      res.json({ ok: true, site_id: siteId, layout, updated_ts: ts });
    } catch (e) {
      res.status(400).json({ ok: false, error: String(e?.message || e) });
    }
  });

  return router;
}

module.exports = { initFloorplanRoutes, MAX_LAYOUT_BYTES };
