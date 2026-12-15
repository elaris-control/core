'use strict';
// src/esphome/device_identity.js — device identity helpers shared by helpers.js,
// db.js and the native import. Kept dependency-free so it can be required anywhere.

function isMacAddress(value) {
  return /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(String(value == null ? '' : value).trim());
}

function normalizeMac(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  return isMacAddress(raw) ? raw.replace(/-/g, ':') : null;
}

/**
 * Registers a stable alias (a name the device used, its MAC, ...) that points to the
 * canonical card. Aliases are what make renames non-destructive: an old name keeps
 * resolving to the same card forever.
 */
function setAliasRow(db, alias, deviceId, kind = 'name') {
  const key = String(alias == null ? '' : alias).trim().toLowerCase();
  const target = String(deviceId == null ? '' : deviceId).trim();
  if (!db || !key || !target || key === target.toLowerCase()) return false;
  try {
    db.prepare(`
      INSERT INTO device_aliases(alias, device_id, kind, created_ts) VALUES(?,?,?,?)
      ON CONFLICT(alias) DO UPDATE SET device_id=excluded.device_id, kind=excluded.kind
    `).run(key, target, String(kind || 'name'), Date.now());
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Moves every row keyed by `device_id` from `from` to `to`.
 * Called when a device is renamed (same hardware, new name) so approved IO,
 * pending rows, state, site assignment and events are not orphaned.
 * `UPDATE OR REPLACE` resolves UNIQUE conflicts instead of throwing.
 */
function renameDeviceIdRows(db, from, to) {
  const oldId = String(from == null ? '' : from).trim();
  const newId = String(to == null ? '' : to).trim();
  if (!db || !oldId || !newId || oldId === newId) return { ok: true, renamed: false };

  const tables = ['io', 'pending_io', 'blocked_io', 'device_state', 'events', 'device_site'];
  let moved = 0;
  db.transaction(() => {
    for (const table of tables) {
      try {
        moved += db.prepare(`UPDATE OR REPLACE ${table} SET device_id=? WHERE device_id=?`).run(newId, oldId).changes || 0;
      } catch (_) {}
    }
  })();
  // The old name must keep resolving to the same card (topic changes, retained replays).
  setAliasRow(db, oldId, newId, 'rename');
  return { ok: true, renamed: true, moved };
}

/**
 * Atomic device rename: move rows, alias the old name and update the registry card.
 * Safe to call from the flash path (raw db) and from the DB closure.
 */
function renameDevice(db, from, to) {
  const oldId = String(from == null ? '' : from).trim();
  const newId = String(to == null ? '' : to).trim();
  if (!db || !oldId || !newId || oldId === newId) return { ok: true, renamed: false };
  let moved = 0;
  db.transaction(() => {
    const result = renameDeviceIdRows(db, oldId, newId);
    moved = Number(result?.moved || 0);
    try {
      db.prepare(`UPDATE esphome_devices SET name=?, updated_at=? WHERE lower(name)=lower(?)`)
        .run(newId, new Date().toISOString(), oldId);
    } catch (_) {}
  })();
  return { ok: true, renamed: true, moved };
}

module.exports = { isMacAddress, normalizeMac, setAliasRow, renameDeviceIdRows, renameDevice };
