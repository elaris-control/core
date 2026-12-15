'use strict';
// src/esphome/api_key.js — ESPHome native API encryption keys (32 random bytes, base64).

const crypto = require('crypto');

function generateApiKey() {
  return crypto.randomBytes(32).toString('base64');
}

function isValidApiKey(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return false;
  try {
    const buf = Buffer.from(raw, 'base64');
    if (buf.length !== 32) return false;
    return buf.toString('base64').replace(/=+$/, '') === raw.replace(/=+$/, '');
  } catch (_) {
    return false;
  }
}

function normalizeApiKey(value) {
  const raw = String(value == null ? '' : value).trim();
  return isValidApiKey(raw) ? raw : null;
}

/**
 * Read the stored key for a device (by name, case-insensitive, live cards only).
 * If missing and create is true, generate and persist one on that row.
 */
function ensureDeviceApiKey(db, deviceId, { create = true } = {}) {
  if (!db) return null;
  const id = String(deviceId || '').trim();
  if (!id) return null;
  let row = null;
  try {
    row = db.prepare(`SELECT id, encryption_key FROM esphome_devices WHERE deleted_at IS NULL AND lower(name)=lower(?) ORDER BY id DESC LIMIT 1`).get(id);
  } catch (_) {
    row = null;
  }
  if (row) {
    const existing = normalizeApiKey(row.encryption_key);
    if (existing) return existing;
    if (!create) return null;
    const key = generateApiKey();
    db.prepare(`UPDATE esphome_devices SET encryption_key=?, updated_at=? WHERE id=?`)
      .run(key, new Date().toISOString(), row.id);
    return key;
  }
  return create ? generateApiKey() : null;
}

function rotateDeviceApiKey(db, deviceId) {
  if (!db) return { ok: false, error: 'no_db' };
  const id = String(deviceId || '').trim();
  if (!id) return { ok: false, error: 'missing_device' };
  let row = null;
  try {
    row = db.prepare(`SELECT id, name FROM esphome_devices WHERE deleted_at IS NULL AND lower(name)=lower(?) ORDER BY id DESC LIMIT 1`).get(id);
  } catch (_) {
    row = null;
  }
  if (!row) return { ok: false, error: 'device_not_found' };
  const key = generateApiKey();
  db.prepare(`UPDATE esphome_devices SET encryption_key=?, updated_at=? WHERE id=?`)
    .run(key, new Date().toISOString(), row.id);
  return { ok: true, device_id: row.name, encryption_key: key };
}

module.exports = { generateApiKey, isValidApiKey, normalizeApiKey, ensureDeviceApiKey, rotateDeviceApiKey };
