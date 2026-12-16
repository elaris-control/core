// src/db.js
const Database = require("better-sqlite3");
const { getDBPath, ensureDirForFile } = require("./paths");
const { getProfile } = require("./esphome/board_profiles");
const { ensureProfileCatalogTables, seedProfileCatalog, getCatalogProfile } = require("./esphome/profile_registry");
const { findBoardPort } = require("./esphome/board_port_registry");
const { HA_COMPONENT_TYPE } = require("./mqtt_topics");
const { parseHaDiscoveryMessage, mergeHaStateTopics, parseHaConfig } = require("./integrations/discovery/ha_discovery");
const { isMacAddress, normalizeMac, renameDeviceIdRows, renameDevice, setAliasRow } = require("./esphome/device_identity");

function initDB(dbPath) {
  if (!dbPath) dbPath = getDBPath();
  ensureDirForFile(dbPath);
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS device_state (
      device_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      ts INTEGER NOT NULL,
      PRIMARY KEY (device_id, key)
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      topic TEXT NOT NULL,
      payload TEXT NOT NULL,
      ts INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      name TEXT,
      last_seen INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS zones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS io (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      key TEXT NOT NULL,
      group_name TEXT NOT NULL,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      zone_id INTEGER,
      created_ts INTEGER NOT NULL,
      stale INTEGER NOT NULL DEFAULT 0,
      UNIQUE(device_id, group_name, key)
    );

    CREATE TABLE IF NOT EXISTS pending_io (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      key TEXT NOT NULL,
      group_name TEXT NOT NULL,
      source TEXT,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      last_value TEXT,
      UNIQUE(device_id, group_name, key)
    );

    CREATE TABLE IF NOT EXISTS sites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      note TEXT,
      is_private INTEGER NOT NULL DEFAULT 0,
      lat TEXT,
      lon TEXT,
      timezone TEXT,
      address TEXT,
      created_ts INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blocked_io (
      device_id TEXT NOT NULL,
      group_name TEXT NOT NULL,
      key TEXT NOT NULL,
      created_ts INTEGER NOT NULL,
      reason TEXT,
      PRIMARY KEY (device_id, group_name, key)
    );

    CREATE TABLE IF NOT EXISTS device_site (
      device_id TEXT PRIMARY KEY,
      site_id INTEGER NOT NULL,
      assigned_ts INTEGER NOT NULL,
      FOREIGN KEY(site_id) REFERENCES sites(id)
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_ts INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS io_history_rollups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      io_id INTEGER NOT NULL,
      bucket_start_ts INTEGER NOT NULL,
      bucket_size TEXT NOT NULL,
      min_value REAL,
      max_value REAL,
      avg_value REAL,
      last_value REAL,
      sample_count INTEGER NOT NULL DEFAULT 0,
      created_ts INTEGER NOT NULL,
      UNIQUE(io_id, bucket_start_ts, bucket_size)
    );

    CREATE INDEX IF NOT EXISTS idx_io_history_rollups_lookup ON io_history_rollups(io_id, bucket_size, bucket_start_ts);

    CREATE TABLE IF NOT EXISTS module_instances (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      module_id   TEXT NOT NULL,
      name        TEXT,
      active      INTEGER NOT NULL DEFAULT 1,
      config      TEXT,
      created_ts  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS module_mappings (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id INTEGER NOT NULL REFERENCES module_instances(id) ON DELETE CASCADE,
      input_key   TEXT NOT NULL,
      io_id       INTEGER,
      UNIQUE(instance_id, input_key)
    );
  `);

  // Ensure optional columns exist (safe for older DBs)
  const blockedCols = db.prepare(`PRAGMA table_info(blocked_io);`).all().map(r => r.name);
  if(!blockedCols.includes("hidden")) db.exec(`ALTER TABLE blocked_io ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;`);

  const ioCols = db.prepare(`PRAGMA table_info(io);`).all().map(r => r.name);
  function ensureIoCol(name, ddl){
    if (!ioCols.includes(name)) {
      try { db.exec(ddl); } catch (_) {}
    }
  }
  ensureIoCol("enabled", `ALTER TABLE io ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;`);
  ensureIoCol("hw_type", `ALTER TABLE io ADD COLUMN hw_type TEXT;`);
  ensureIoCol("kind", `ALTER TABLE io ADD COLUMN kind TEXT;`);
  ensureIoCol("unit", `ALTER TABLE io ADD COLUMN unit TEXT;`);
  ensureIoCol("device_class", `ALTER TABLE io ADD COLUMN device_class TEXT;`);
  ensureIoCol("pinned", `ALTER TABLE io ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;`);
  ensureIoCol("source", `ALTER TABLE io ADD COLUMN source TEXT;`);
  ensureIoCol("port_id", `ALTER TABLE io ADD COLUMN port_id TEXT;`);
  ensureIoCol("bus_id", `ALTER TABLE io ADD COLUMN bus_id TEXT;`);
  ensureIoCol("board_profile_id", `ALTER TABLE io ADD COLUMN board_profile_id TEXT;`);
  ensureIoCol("stale", `ALTER TABLE io ADD COLUMN stale INTEGER NOT NULL DEFAULT 0;`);
  ensureIoCol("command_topic",     `ALTER TABLE io ADD COLUMN command_topic TEXT;`);
  ensureIoCol("state_topic",       `ALTER TABLE io ADD COLUMN state_topic TEXT;`);
  ensureIoCol("ha_config",         `ALTER TABLE io ADD COLUMN ha_config TEXT;`);
  ensureIoCol("ha_discovery_topic",`ALTER TABLE io ADD COLUMN ha_discovery_topic TEXT;`);
  try{
    const zCols = db.prepare(`PRAGMA table_info(zones);`).all().map(r=>r.name);
    if(!zCols.includes("site_id")) db.exec(`ALTER TABLE zones ADD COLUMN site_id INTEGER;`);
  }catch(_){}
  try{
    const pCols = db.prepare(`PRAGMA table_info(pending_io);`).all().map(r=>r.name);
    if(!pCols.includes("site_id"))            db.exec(`ALTER TABLE pending_io ADD COLUMN site_id INTEGER;`);
    if(!pCols.includes("source"))             db.exec(`ALTER TABLE pending_io ADD COLUMN source TEXT;`);
    if(!pCols.includes("command_topic"))      db.exec(`ALTER TABLE pending_io ADD COLUMN command_topic TEXT;`);
    if(!pCols.includes("state_topic"))        db.exec(`ALTER TABLE pending_io ADD COLUMN state_topic TEXT;`);
    if(!pCols.includes("ha_component"))       db.exec(`ALTER TABLE pending_io ADD COLUMN ha_component TEXT;`);
    if(!pCols.includes("ha_config"))          db.exec(`ALTER TABLE pending_io ADD COLUMN ha_config TEXT;`);
    if(!pCols.includes("ha_discovery_topic")) db.exec(`ALTER TABLE pending_io ADD COLUMN ha_discovery_topic TEXT;`);
  }catch(_){}


  // ensure optional sites columns exist (safe for older DBs)
  const cols = db.prepare(`PRAGMA table_info(sites);`).all().map(r => r.name);
  if (!cols.includes("note"))       { try { db.exec(`ALTER TABLE sites ADD COLUMN note TEXT;`); } catch (_) {} }
  if (!cols.includes("is_private")) { try { db.exec(`ALTER TABLE sites ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0;`); } catch (_) {} }
  ["lat","lon","timezone","address"].forEach(col => {
    if (!cols.includes(col)) { try { db.exec(`ALTER TABLE sites ADD COLUMN ${col} TEXT`); } catch(_) {} }
  });


  // ── ESPHome board profile catalog (DB-backed, seeded from bundled profiles) ──
  ensureProfileCatalogTables(db);
  seedProfileCatalog(db);

  // ── ESPHome registry tables (used by installer + MQTT discovery) ─────
  // Migrations for columns added after initial deploy
  try {
    const esCols = db.prepare('PRAGMA table_info(esphome_devices)').all().map(r => r.name);
    if (!esCols.includes('deleted_at'))     db.exec(`ALTER TABLE esphome_devices ADD COLUMN deleted_at TEXT`);
    if (!esCols.includes('deleted_reason')) db.exec(`ALTER TABLE esphome_devices ADD COLUMN deleted_reason TEXT`);
  } catch (_) {}
  try {
    const esCols2 = db.prepare('PRAGMA table_info(esphome_devices)').all().map(r => r.name);
    if (!esCols2.includes('integration_key')) db.exec(`ALTER TABLE esphome_devices ADD COLUMN integration_key TEXT NOT NULL DEFAULT 'esphome'`);
    if (!esCols2.includes('ownership_mode')) db.exec(`ALTER TABLE esphome_devices ADD COLUMN ownership_mode TEXT NOT NULL DEFAULT 'managed_internal'`);
    if (!esCols2.includes('config_source'))  db.exec(`ALTER TABLE esphome_devices ADD COLUMN config_source TEXT`);
    if (!esCols2.includes('read_only'))      db.exec(`ALTER TABLE esphome_devices ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0`);
    if (!esCols2.includes('encryption_key')) db.exec(`ALTER TABLE esphome_devices ADD COLUMN encryption_key TEXT`);
  } catch (_) {}
  try {
    const cfgCols = db.prepare('PRAGMA table_info(esphome_generated_configs)').all().map(r => r.name);
    if (!cfgCols.includes('integration_key')) db.exec(`ALTER TABLE esphome_generated_configs ADD COLUMN integration_key TEXT NOT NULL DEFAULT 'esphome'`);
    if (!cfgCols.includes('ownership_mode')) db.exec(`ALTER TABLE esphome_generated_configs ADD COLUMN ownership_mode TEXT NOT NULL DEFAULT 'managed_internal'`);
    if (!cfgCols.includes('config_source'))  db.exec(`ALTER TABLE esphome_generated_configs ADD COLUMN config_source TEXT`);
    if (!cfgCols.includes('read_only'))      db.exec(`ALTER TABLE esphome_generated_configs ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0`);
  } catch (_) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS esphome_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      friendly_name TEXT,
      board_profile_id TEXT NOT NULL,
      chip TEXT,
      framework TEXT,
      transport TEXT,
      network_mode TEXT,
      status TEXT DEFAULT 'new',
      serial_port TEXT,
      mac_address TEXT,
      ip_address TEXT,
      hostname TEXT,
      mqtt_topic_root TEXT,
      firmware_version TEXT,
      yaml_path TEXT,
      yaml_hash TEXT,
      last_validation_json TEXT,
      integration_key TEXT NOT NULL DEFAULT 'esphome',
      ownership_mode TEXT NOT NULL DEFAULT 'managed_internal',
      config_source TEXT,
      read_only INTEGER NOT NULL DEFAULT 0,
      encryption_key TEXT,
      last_seen_at TEXT,
      deleted_at TEXT,
      deleted_reason TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_esphome_devices_site_id ON esphome_devices(site_id);
    CREATE INDEX IF NOT EXISTS idx_esphome_devices_name ON esphome_devices(name);
    CREATE INDEX IF NOT EXISTS idx_esphome_devices_status ON esphome_devices(status);
    CREATE INDEX IF NOT EXISTS idx_esphome_devices_mqtt_root ON esphome_devices(mqtt_topic_root);
    CREATE INDEX IF NOT EXISTS idx_esphome_devices_mac ON esphome_devices(mac_address);
    CREATE INDEX IF NOT EXISTS idx_esphome_devices_deleted_at ON esphome_devices(deleted_at);

    CREATE TABLE IF NOT EXISTS esphome_generated_configs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      esphome_device_id INTEGER NOT NULL,
      config_mode TEXT NOT NULL,
      board_profile_id TEXT NOT NULL,
      yaml_text TEXT NOT NULL,
      yaml_hash TEXT,
      validation_json TEXT,
      integration_key TEXT NOT NULL DEFAULT 'esphome',
      ownership_mode TEXT NOT NULL DEFAULT 'managed_internal',
      config_source TEXT,
      read_only INTEGER NOT NULL DEFAULT 0,
      generated_by TEXT DEFAULT 'system',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (esphome_device_id) REFERENCES esphome_devices(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS esphome_install_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      esphome_device_id INTEGER NOT NULL,
      config_id INTEGER,
      job_type TEXT NOT NULL,
      target_port TEXT,
      target_ip TEXT,
      status TEXT DEFAULT 'queued',
      started_at TEXT,
      finished_at TEXT,
      exit_code INTEGER,
      output_log TEXT,
      error_text TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (esphome_device_id) REFERENCES esphome_devices(id) ON DELETE CASCADE,
      FOREIGN KEY (config_id) REFERENCES esphome_generated_configs(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS esphome_device_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      esphome_device_id INTEGER NOT NULL,
      override_key TEXT NOT NULL,
      override_value TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(esphome_device_id, override_key),
      FOREIGN KEY (esphome_device_id) REFERENCES esphome_devices(id) ON DELETE CASCADE
    );
  `);

  try {
    const eCols = db.prepare(`PRAGMA table_info(esphome_devices)`).all().map(r => r.name);
    if (!eCols.includes('deleted_at')) db.exec(`ALTER TABLE esphome_devices ADD COLUMN deleted_at TEXT;`);
    if (!eCols.includes('deleted_reason')) db.exec(`ALTER TABLE esphome_devices ADD COLUMN deleted_reason TEXT;`);
  } catch (_) {}

  // ── Lightweight migration runner / index hardening ──────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_ts INTEGER NOT NULL
    );
  `);

  function applyMigration(name, fn) {
    const done = db.prepare(`SELECT 1 FROM schema_migrations WHERE name = ?`).get(name);
    if (done) return false;
    const tx = db.transaction(() => {
      fn();
      db.prepare(`INSERT INTO schema_migrations(name, applied_ts) VALUES(?, ?)`).run(name, Date.now());
    });
    tx();
    return true;
  }

  applyMigration("core_indexes_v1", () => {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_events_device_ts ON events(device_id, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_events_topic_ts ON events(topic, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_pending_io_last_seen ON pending_io(last_seen DESC);
      CREATE INDEX IF NOT EXISTS idx_io_zone_id ON io(zone_id);
      CREATE INDEX IF NOT EXISTS idx_device_site_site_id ON device_site(site_id);
      CREATE INDEX IF NOT EXISTS idx_zones_site_id ON zones(site_id);
    `);
  });

  // Migration: change zones UNIQUE(name) → UNIQUE(name, COALESCE(site_id,0))
  // so the same zone name can exist in different sites.
  // Migration: add config column to module_instances
  applyMigration("module_instances_config_v1", () => {
    // Guard: skip on fresh install — table doesn't exist yet, CREATE TABLE below already includes config
    const tableExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='module_instances'`).get();
    if (!tableExists) return;
    const miCols = db.prepare(`PRAGMA table_info(module_instances)`).all().map(r => r.name);
    if (!miCols.includes("config")) {
      db.exec(`ALTER TABLE module_instances ADD COLUMN config TEXT;`);
    }
  });

  // Migration: change zones UNIQUE(name) → UNIQUE(name, COALESCE(site_id,0))
  // so the same zone name can exist in different sites.
  applyMigration("zones_unique_per_site_v1", () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS zones_new (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        name    TEXT NOT NULL,
        site_id INTEGER
      );
      INSERT OR IGNORE INTO zones_new(id, name, site_id)
        SELECT id, name, site_id FROM zones;
      DROP TABLE zones;
      ALTER TABLE zones_new RENAME TO zones;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_zones_name_site
        ON zones(name, COALESCE(site_id, 0));
      CREATE INDEX IF NOT EXISTS idx_zones_site_id2 ON zones(site_id);
    `);
  });

  // One-time dedupe: remove duplicate rows created by old import logic.
  // Repoints all references before deleting, so no FK or JSON refs are left dangling.
  applyMigration("dedupe_import_duplicates_v1", () => {
    const miExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='module_instances'`).get();
    const scExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='scenes'`).get();
    const ssExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='scene_schedules'`).get();

    // ── 1. module_instances ──────────────────────────────────────────────
    if (miExists) {
      const miDupGroups = db.prepare(`
        SELECT MIN(id) AS keeper_id, site_id, module_id, COALESCE(name,'') AS grp_name
        FROM module_instances
        GROUP BY site_id, module_id, COALESCE(name,'')
        HAVING COUNT(*) > 1
      `).all();

      const getDupInstances    = db.prepare(`SELECT id FROM module_instances WHERE site_id=? AND module_id=? AND COALESCE(name,'')=? AND id != ?`);
      const deleteConflictMap  = db.prepare(`DELETE FROM module_mappings WHERE instance_id=? AND input_key IN (SELECT input_key FROM module_mappings WHERE instance_id=?)`);
      const repointMappings    = db.prepare(`UPDATE module_mappings SET instance_id=? WHERE instance_id=?`);
      const deleteInstance     = db.prepare(`DELETE FROM module_instances WHERE id=?`);
      const getScenes          = scExists ? db.prepare(`SELECT id, actions_json FROM scenes`) : null;
      const updateSceneJSON    = scExists ? db.prepare(`UPDATE scenes SET actions_json=? WHERE id=?`) : null;

      for (const g of miDupGroups) {
        const dups = getDupInstances.all(g.site_id, g.module_id, g.grp_name, g.keeper_id);
        for (const dup of dups) {
          // 1. Dedupe dup's own mappings (same input_key twice on same instance — keep MIN id)
          db.prepare(`DELETE FROM module_mappings WHERE instance_id=? AND id NOT IN (SELECT MIN(id) FROM module_mappings WHERE instance_id=? GROUP BY input_key)`).run(dup.id, dup.id);
          // 2. Drop dup's mappings that still conflict with keeper's existing input_keys
          deleteConflictMap.run(dup.id, g.keeper_id);
          // 3. Repoint remaining dup mappings to keeper — now guaranteed conflict-free
          repointMappings.run(g.keeper_id, dup.id);
          // Repoint set_setpoint instance_id inside scenes.actions_json
          if (getScenes) {
            for (const scene of getScenes.all()) {
              let actions; try { actions = JSON.parse(scene.actions_json || '[]'); } catch(_) { continue; }
              let changed = false;
              actions = actions.map(a => {
                if (a.type === 'set_setpoint' && a.instance_id === dup.id) { changed = true; return Object.assign({}, a, { instance_id: g.keeper_id }); }
                return a;
              });
              if (changed) updateSceneJSON.run(JSON.stringify(actions), scene.id);
            }
          }
          deleteInstance.run(dup.id);
        }
      }
    }

    // ── 2. scenes ────────────────────────────────────────────────────────
    if (scExists) {
      const scDupGroups = db.prepare(`
        SELECT MIN(id) AS keeper_id, COALESCE(site_id,0) AS site_key, name
        FROM scenes
        GROUP BY COALESCE(site_id,0), name
        HAVING COUNT(*) > 1
      `).all();

      const getDupScenes    = db.prepare(`SELECT id FROM scenes WHERE COALESCE(site_id,0)=? AND name=? AND id != ?`);
      const repointSchedules= ssExists ? db.prepare(`UPDATE scene_schedules SET scene_id=? WHERE scene_id=?`) : null;
      const repointLog      = db.prepare(`UPDATE scene_log SET scene_id=? WHERE scene_id=?`);
      const deleteScene     = db.prepare(`DELETE FROM scenes WHERE id=?`);

      for (const g of scDupGroups) {
        const dups = getDupScenes.all(g.site_key, g.name, g.keeper_id);
        for (const dup of dups) {
          if (repointSchedules) repointSchedules.run(g.keeper_id, dup.id);
          repointLog.run(g.keeper_id, dup.id);
          deleteScene.run(dup.id);
        }
      }

      // ── 3. scene_schedules (after scene repoint, keeper may now have dups) ──
      if (ssExists) {
        const ssDupGroups = db.prepare(`
          SELECT MIN(id) AS keeper_id, scene_id, time, days
          FROM scene_schedules
          GROUP BY scene_id, time, days
          HAVING COUNT(*) > 1
        `).all();
        const deleteSched = db.prepare(`DELETE FROM scene_schedules WHERE scene_id=? AND time=? AND days=? AND id != ?`);
        for (const g of ssDupGroups) {
          deleteSched.run(g.scene_id, g.time, g.days, g.keeper_id);
        }
      }
    }
  });

  // Add unique indexes to prevent logical duplicates at DB level (runs after dedupe above)
  applyMigration("unique_indexes_v1", () => {
    const miExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='module_instances'`).get();
    const scExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='scenes'`).get();
    const ssExists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='scene_schedules'`).get();
    if (miExists) db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_module_instances_unique ON module_instances(site_id, module_id, COALESCE(name,''))`);
    if (scExists) db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_scenes_unique ON scenes(COALESCE(site_id,0), name)`);
    if (ssExists) db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_scene_schedules_unique ON scene_schedules(scene_id, time, days)`);
  });

  // Fix: old unique index included inactive (soft-deleted) instances, blocking re-create with same name
  applyMigration("module_instances_active_unique_v1", () => {
    db.exec(`DROP INDEX IF EXISTS idx_module_instances_unique`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_module_instances_unique ON module_instances(site_id, module_id, COALESCE(name,'')) WHERE active = 1`);
  });

  applyMigration("sites_created_ts_alignment_v1", () => {
    const siteCols = db.prepare(`PRAGMA table_info(sites)`).all().map(r => r.name);
    if (siteCols.includes("created_at") && !siteCols.includes("created_ts")) {
      db.exec(`ALTER TABLE sites ADD COLUMN created_ts INTEGER`);
      db.exec(`UPDATE sites SET created_ts = COALESCE(created_ts, created_at, strftime('%s','now') * 1000)`);
    } else if (siteCols.includes("created_ts")) {
      db.exec(`UPDATE sites SET created_ts = COALESCE(created_ts, strftime('%s','now') * 1000)`);
    }
  });

  applyMigration("device_aliases_v1", () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS device_aliases (
        alias TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        kind TEXT,
        created_ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_device_aliases_device ON device_aliases(device_id);
    `);
    // Seed MAC aliases for cards that already know their MAC.
    const rows = db.prepare(`SELECT name, mac_address FROM esphome_devices WHERE COALESCE(mac_address,'') <> ''`).all();
    const ins = db.prepare(`INSERT OR IGNORE INTO device_aliases(alias, device_id, kind, created_ts) VALUES(?,?,?,?)`);
    for (const row of rows) {
      const mac = normalizeMac(row.mac_address);
      const name = String(row.name || '').trim();
      if (mac && name) ins.run(mac, name, 'mac', Date.now());
    }
  });

  // Ensure default site exists
  db.prepare(`INSERT OR IGNORE INTO sites(name, created_ts) VALUES(?, ?)`).run("ELARIS Home", Date.now());

  const getDefaultSite = db.prepare(`SELECT id, name FROM sites ORDER BY id ASC LIMIT 1`);

  // ── Device state ──────────────────────────────────────────────────────────
  const insertEvent = db.prepare(`INSERT INTO events (device_id, topic, payload, ts) VALUES (@device_id, @topic, @payload, @ts)`);
  const getDeviceState = db.prepare(`SELECT key, value, ts FROM device_state WHERE device_id=? ORDER BY key`);
  const listDevicesFromState = db.prepare(`SELECT DISTINCT device_id FROM device_state ORDER BY device_id`);
  const listIOByDevice = db.prepare(`SELECT * FROM io WHERE device_id=? ORDER BY name`);
  const listPinnedIOWithState = db.prepare(`
    SELECT io.*,
      (SELECT sv.value FROM device_state sv WHERE sv.device_id=io.device_id AND sv.key=io.key LIMIT 1) AS value
    FROM io WHERE io.pinned=1 AND COALESCE(io.enabled,1)=1 ORDER BY io.name
  `);
  const getDeviceSite = db.prepare(`SELECT site_id FROM device_site WHERE device_id=?`);

  // ── Device-site assignment ─────────────────────────────────────────────────
  const assignDeviceToSiteStmt = db.prepare(`INSERT INTO device_site (device_id, site_id, assigned_ts) VALUES (?,?,?) ON CONFLICT(device_id) DO UPDATE SET site_id=excluded.site_id, assigned_ts=excluded.assigned_ts`);
  const getDeviceSiteStmt = db.prepare(`SELECT site_id FROM device_site WHERE device_id=?`);
  const listDevicesForSite = db.prepare(`SELECT device_id FROM device_site WHERE site_id=?`);

  function ensureDeviceAssigned(deviceId) {
    let row = getDeviceSiteStmt.get(deviceId);
    if (row) return row;
    const site = getDefaultSite.get();
    const siteId = site?.id || 1;
    assignDeviceToSiteStmt.run(deviceId, siteId, Date.now());
    return { site_id: siteId };
  }

  // ── Pending IO ─────────────────────────────────────────────────────────────
  const listPendingIO = db.prepare(`SELECT * FROM pending_io ORDER BY device_id, group_name, key COLLATE NOCASE`);
  const isApprovedIO = db.prepare(`SELECT 1 FROM io WHERE device_id=? AND group_name=? AND key=? LIMIT 1`);
  const isBlockedIO = db.prepare(`SELECT 1 FROM blocked_io WHERE device_id=? AND group_name=? AND key=? LIMIT 1`);
  const findApprovedIOByPath = db.prepare(`
    SELECT 1 FROM io
    WHERE device_id=?
      AND (
        upper(COALESCE(port_id,''))=upper(?) OR
        upper(COALESCE(source,''))=upper(?) OR
        upper(COALESCE(bus_id,''))=upper(?)
      )
    LIMIT 1
  `);
  const upsertPendingIO = db.prepare(`
    INSERT INTO pending_io
      (device_id, key, group_name, source, first_seen, last_seen, last_value,
       command_topic, state_topic, ha_component)
    VALUES
      (@device_id, @key, @group_name, @source, @ts, @ts, @last_value,
       @command_topic, @state_topic, @ha_component)
    ON CONFLICT(device_id, group_name, key) DO UPDATE SET
      last_seen=excluded.last_seen,
      last_value=excluded.last_value,
      source=COALESCE(excluded.source, pending_io.source),
      command_topic=COALESCE(pending_io.command_topic, excluded.command_topic),
      state_topic=COALESCE(pending_io.state_topic, excluded.state_topic),
      ha_component=COALESCE(pending_io.ha_component, excluded.ha_component)
  `);
  // Full pending row (keeps discovery metadata). Used by normalizePendingRowsForDevice so
  // canonicalisation never drops command_topic / state_topic / ha_* columns.
  const insertPendingRowFull = db.prepare(`
    INSERT INTO pending_io
      (device_id, key, group_name, source, first_seen, last_seen, last_value, site_id,
       command_topic, state_topic, ha_component, ha_config, ha_discovery_topic)
    VALUES
      (@device_id, @key, @group_name, @source, @first_seen, @last_seen, @last_value, @site_id,
       @command_topic, @state_topic, @ha_component, @ha_config, @ha_discovery_topic)
  `);
  const hideBlockedIO = db.prepare(`UPDATE blocked_io SET hidden=1 WHERE device_id=? AND group_name=? AND key=?`);

  function deletePendingIO(id) {
    db.prepare(`DELETE FROM pending_io WHERE id=?`).run(id);
  }

  function deletePendingIOAndBlock(id) {
    const row = db.prepare(`SELECT * FROM pending_io WHERE id=?`).get(id);
    if (!row) return;
    db.transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO blocked_io (device_id, group_name, key, created_ts) VALUES (?,?,?,?)`).run(row.device_id, row.group_name, row.key, Date.now());
      db.prepare(`DELETE FROM pending_io WHERE id=?`).run(id);
    })();
  }

  function unblockPendingIO(deviceId, groupName, key) {
    db.prepare(`DELETE FROM blocked_io WHERE device_id=? AND group_name=? AND key=?`).run(deviceId, groupName, key);
  }

  function resetPendingForDevice(deviceId, { clearBlocked = true, clearPending = true } = {}) {
    const id = String(deviceId || '').trim();
    if (!id) return { ok: false, error: 'device_required', cleared_blocked: 0, cleared_pending: 0 };
    let clearedBlocked = 0;
    let clearedPending = 0;
    db.transaction(() => {
      if (clearBlocked) clearedBlocked = db.prepare(`DELETE FROM blocked_io WHERE device_id=?`).run(id).changes || 0;
      if (clearPending) clearedPending = db.prepare(`DELETE FROM pending_io WHERE device_id=?`).run(id).changes || 0;
    })();
    return { ok: true, device_id: id, cleared_blocked: clearedBlocked, cleared_pending: clearedPending };
  }

  function getRuntimeBoardProfile(boardProfileId) {
    const id = String(boardProfileId || '').trim();
    if (!id) return null;
    return getCatalogProfile(db, id) || getProfile(id) || null;
  }

  function getDeviceEspHomeRow(deviceId) {
    const id = String(deviceId || '').trim();
    if (!id) return null;
    return getEspHomeByName.get(id) || getEspHomeAnyByName.get(id) || null;
  }

  function getDeviceBoardProfileId(deviceId) {
    const row = getDeviceEspHomeRow(deviceId);
    return row?.board_profile_id ? String(row.board_profile_id).trim() : null;
  }

  function canonicalGroupFromPortGroup(group, fallback) {
    const g = String(group || '').trim().toLowerCase();
    if (g === 'do' || g === 'ao') return 'state';
    if (g) return 'tele';
    return String(fallback || '').trim().toLowerCase() === 'state' ? 'state' : 'tele';
  }

  function canonicalizePendingIdentity({ deviceId, group, key, source = null, boardProfileId = null } = {}) {
    const rawGroup = String(group || '').trim().toLowerCase() || 'tele';
    const rawKey = String(key || '').trim();
    const rawSource = String(source || '').trim();
    const deviceRow = getDeviceEspHomeRow(deviceId);
    const configSource = String(deviceRow?.config_source || '').trim().toLowerCase();
    if (configSource === 'use_my_yaml_overlay') {
      return {
        group_name: rawGroup === 'state' ? 'state' : 'tele',
        key: rawKey,
        source: rawSource || null,
        port_id: rawSource || null,
        board_profile_id: deviceRow?.board_profile_id ? String(deviceRow.board_profile_id).trim() : null,
        canonical: false,
      };
    }
    const resolvedProfileId = String(boardProfileId || getDeviceBoardProfileId(deviceId) || '').trim();
    const profile = getRuntimeBoardProfile(resolvedProfileId);
    if (!profile || (!rawKey && !rawSource)) {
      return {
        group_name: rawGroup === 'state' ? 'state' : 'tele',
        key: rawKey,
        source: rawSource || null,
        port_id: null,
        board_profile_id: resolvedProfileId || null,
        canonical: false,
      };
    }

    const port = findBoardPort(profile, [rawSource, rawKey]);
    if (!port) {
      // Reverse lookup: if no source was provided, try to find the port via entityDefaults.
      // e.g. MQTT sends key='relay_1' (no source), but the approved entity was stored as
      // canonical key='DO1' (via entityDefault source='OUT1'). Without this, the approved
      // entity would not be found and a duplicate pending row would be created.
      if (!rawSource && rawKey && Array.isArray(profile.entityDefaults)) {
        const def = profile.entityDefaults.find(e => String(e.key || '').trim() === rawKey);
        if (def?.source) {
          const altPort = findBoardPort(profile, def.source);
          if (altPort) {
            const canonicalKey = String(altPort.id || altPort.label || rawKey || '').trim() || rawKey;
            return {
              group_name: canonicalGroupFromPortGroup(altPort.group, rawGroup),
              key: canonicalKey,
              source: canonicalKey,
              port_id: canonicalKey,
              board_profile_id: resolvedProfileId || null,
              canonical: true,
              port_group: String(altPort.group || '').trim().toLowerCase() || null,
              raw_key: rawKey || null,
              raw_source: null,
            };
          }
        }
      }
      return {
        group_name: rawGroup === 'state' ? 'state' : 'tele',
        key: rawKey,
        source: rawSource || null,
        port_id: null,
        board_profile_id: resolvedProfileId || null,
        canonical: false,
      };
    }

    const canonicalKey = String(port.id || port.label || rawKey || rawSource || '').trim() || rawKey;
    return {
      group_name: canonicalGroupFromPortGroup(port.group, rawGroup),
      key: canonicalKey,
      source: canonicalKey,
      port_id: canonicalKey,
      board_profile_id: resolvedProfileId || null,
      canonical: true,
      port_group: String(port.group || '').trim().toLowerCase() || null,
      raw_key: rawKey || null,
      raw_source: rawSource || null,
    };
  }

  function normalizePendingRowsForDevice(deviceId) {
    const id = String(deviceId || '').trim();
    if (!id) return { ok: false, device_id: id, before: 0, after: 0, deduped: 0 };
    const rows = db.prepare(`SELECT * FROM pending_io WHERE device_id=? ORDER BY last_seen DESC, id DESC`).all(id);
    if (!rows.length) return { ok: true, device_id: id, before: 0, after: 0, deduped: 0 };

    const aggregated = new Map();
    for (const row of rows) {
      const meta = canonicalizePendingIdentity({ deviceId: id, group: row.group_name, key: row.key });
      const canonicalGroup = String(meta.group_name || row.group_name || 'tele').trim();
      const canonicalKey = String(meta.key || row.key || '').trim();
      if (!canonicalKey) continue;
      const mapKey = `${canonicalGroup}::${canonicalKey}`;
      const firstSeen = Number(row.first_seen) || Number(row.last_seen) || Date.now();
      const lastSeen = Number(row.last_seen) || firstSeen;
      const siteId = row.site_id == null ? null : row.site_id;
      const current = aggregated.get(mapKey);
      if (!current) {
        aggregated.set(mapKey, {
          device_id: id,
          group_name: canonicalGroup,
          key: canonicalKey,
          first_seen: firstSeen,
          last_seen: lastSeen,
          last_value: row.last_value == null ? null : String(row.last_value),
          site_id: siteId,
          source: row.source ?? null,
          command_topic: row.command_topic ?? null,
          state_topic: row.state_topic ?? null,
          ha_component: row.ha_component ?? null,
          ha_config: row.ha_config ?? null,
          ha_discovery_topic: row.ha_discovery_topic ?? null,
        });
        continue;
      }
      // Merge duplicates at the same canonical (device, group, key) position.
      // Rows are ordered newest-first, so the first row wins conflicts and older
      // rows only fill gaps — discovery metadata must never be erased.
      current.first_seen = Math.min(current.first_seen, firstSeen);
      const incomingIsNewer = lastSeen > current.last_seen;
      current.last_seen = Math.max(current.last_seen, lastSeen);
      if (incomingIsNewer && row.last_value != null) {
        current.last_value = String(row.last_value);
      } else if (current.last_value == null && row.last_value != null) {
        current.last_value = String(row.last_value);
      }
      if (current.site_id == null && siteId != null) current.site_id = siteId;
      for (const column of ['source', 'command_topic', 'state_topic', 'ha_component', 'ha_config', 'ha_discovery_topic']) {
        if (current[column] == null && row[column] != null) current[column] = row[column];
      }
    }

    // If both state::key and tele::key exist for the same key, drop the tele entry
    const stateKeys = new Set();
    for (const [mapKey, row] of aggregated) {
      if (row.group_name === 'state') stateKeys.add(row.key);
    }
    for (const mapKey of aggregated.keys()) {
      const row = aggregated.get(mapKey);
      if (row.group_name === 'tele' && stateKeys.has(row.key)) aggregated.delete(mapKey);
    }

    // Fast path: nothing to canonicalise/dedupe. Skipping the DELETE+INSERT rewrite
    // keeps pending row ids stable when live MQTT state updates arrive, so an
    // approval clicked between two updates never races against id churn.
    const originalKeys = new Set(rows.map((r) => `${String(r.group_name || 'tele')}::${String(r.key || '').trim()}`));
    const aggregatedKeys = new Set(aggregated.keys());
    const alreadyCanonical = rows.length === aggregated.size
      && originalKeys.size === rows.length
      && originalKeys.size === aggregatedKeys.size
      && Array.from(originalKeys).every((k) => aggregatedKeys.has(k))
      && !rows.some((r) => isApprovedIO.get(id, String(r.group_name || 'tele'), String(r.key || '').trim()));
    if (alreadyCanonical) {
      return { ok: true, device_id: id, before: rows.length, after: rows.length, deduped: 0 };
    }

    db.transaction(() => {
      db.prepare(`DELETE FROM pending_io WHERE device_id=?`).run(id);
      for (const row of aggregated.values()) {
        if (isApprovedIO.get(id, row.group_name, row.key)) continue;
        insertPendingRowFull.run(row);
      }
    })();

    return { ok: true, device_id: id, before: rows.length, after: aggregated.size, deduped: Math.max(0, rows.length - aggregated.size) };
  }

  function approvePending({ pending_id, name, type, zone_id, hw_type, kind, unit, source, port_id, bus_id, board_profile_id }) {
    const row = db.prepare(`SELECT * FROM pending_io WHERE id=?`).get(pending_id);
    if (!row) return { ok: false, error: 'not_found' };
    const ts = Date.now();
    // If type not explicitly provided, prefer the facet type recorded at discovery time,
    // then the HA component mapping, then 'sensor'.
    const rowCfg = parseHaConfig(row.ha_config);
    const facetType = rowCfg && rowCfg._elaris && rowCfg._elaris.io_type
      ? String(rowCfg._elaris.io_type).trim()
      : null;
    const resolvedType = type || facetType || (row.ha_component && HA_COMPONENT_TYPE[row.ha_component]) || 'sensor';
    const info = db.prepare(`
      INSERT INTO io (device_id, key, group_name, type, name, zone_id, created_ts, hw_type, kind, unit, source, port_id, bus_id, board_profile_id, command_topic, state_topic, ha_config, ha_discovery_topic)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(device_id, group_name, key) DO UPDATE SET
        name=excluded.name, type=excluded.type, zone_id=excluded.zone_id,
        hw_type=excluded.hw_type, kind=excluded.kind, unit=excluded.unit,
        source=excluded.source, port_id=excluded.port_id, bus_id=excluded.bus_id,
        board_profile_id=excluded.board_profile_id,
        command_topic=COALESCE(excluded.command_topic, io.command_topic),
        state_topic=COALESCE(excluded.state_topic, io.state_topic),
        ha_config=COALESCE(excluded.ha_config, io.ha_config),
        ha_discovery_topic=COALESCE(excluded.ha_discovery_topic, io.ha_discovery_topic)
    `).run(row.device_id, row.key, row.group_name, resolvedType, name, zone_id||null, ts, hw_type||null, kind||null, unit||null, source||null, port_id||null, bus_id||null, board_profile_id||null, row.command_topic||null, row.state_topic||null, row.ha_config||null, row.ha_discovery_topic||null);
    db.prepare(`DELETE FROM pending_io WHERE id=?`).run(pending_id);
    return { ok: true, io_id: info.lastInsertRowid };
  }

  function noteDeviceAndMaybePendingIO({ deviceId, group, key, value, ts, retained, allowRetained = false, source = null, boardProfileId = null, commandTopic = null, stateTopic = null, component = null }) {
  if (retained && !allowRetained) return { ok: false, reason: 'retained_ignored', deviceId: resolveDeviceId(deviceId) };

  const rawGroup = String(group || '').trim().toLowerCase();
  if (rawGroup === 'cmnd') return { ok: false, reason: 'command_topic_ignored', deviceId: resolveDeviceId(deviceId) };
  if (rawGroup === 'meta') {
    const resolved = resolveDeviceId(deviceId);
    // Device availability status is metadata, not an IO point. Clean up any legacy
    // pending row created by older builds when the device reports its status.
    try {
      db.prepare(`DELETE FROM pending_io WHERE device_id=? AND group_name='tele' AND key=? AND ha_component IS NULL AND ha_config IS NULL AND ha_discovery_topic IS NULL`)
        .run(resolved, String(key || '').trim());
    } catch (_) {}
    return { ok: false, reason: 'meta_topic_ignored', deviceId: resolved };
  }

  deviceId = resolveDeviceId(deviceId);
  const canonical = canonicalizePendingIdentity({ deviceId, group, key, source, boardProfileId });
  const finalGroup = canonical.group_name;
  const finalKey = canonical.key;

  if (isApprovedIO.get(deviceId, finalGroup, finalKey)) return { ok: false, reason: 'already_approved', deviceId };
  if (canonical.port_id && findApprovedIOByPath.get(deviceId, canonical.port_id, canonical.source || canonical.port_id, canonical.port_id)) {
    return { ok: false, reason: 'already_approved', deviceId };
  }
  if (isBlockedIO.get(deviceId, finalGroup, finalKey)) return { ok: false, reason: 'blocked', deviceId };

  upsertPendingIO.run({
    device_id: deviceId,
    key: finalKey,
    group_name: finalGroup,
    source: canonical.source || null,
    ts,
    last_value: value,
    command_topic: commandTopic || null,
    state_topic: stateTopic || null,
    ha_component: component || null,
  });
  normalizePendingRowsForDevice(deviceId);
  return { ok: true, reason: 'pending_upserted', canonical, deviceId };
}

  const markAllIoStale  = db.prepare(`UPDATE io SET stale=1 WHERE device_id=?`);
  const clearIoStale    = db.prepare(`UPDATE io SET stale=0 WHERE device_id=? AND group_name=? AND key=?`);
  const listStaleIO     = db.prepare(`SELECT id FROM io WHERE device_id=? AND stale=1`);
  const deleteStaleIO   = db.prepare(`DELETE FROM io WHERE id=?`);
  const deleteModMapById = db.prepare(`DELETE FROM module_mappings WHERE io_id=?`);

  function noteDeviceConfig({ deviceId, config, ts, retained }) {
    deviceId = resolveDeviceId(deviceId);
    // (entities from config use the canonical ELARIS keys; standard-topic discovery
    // uses the same keys from the generator so both paths collapse into one pending row)
    if (!config || !deviceId) return;
    ensureDeviceAssigned(deviceId);
    const entities = Array.isArray(config.entities) ? config.entities : [];
    const boardProfileId = String(config?.board_profile_id || getDeviceBoardProfileId(deviceId) || '').trim() || null;

    const reportedKeys = [];
    for (const e of entities) {
      if (!e?.key) continue;
      const group = e.group || (['relay', 'analog_out', 'ao', 'dimmer'].includes(e.type) ? 'state' : 'tele');
      const canonical = canonicalizePendingIdentity({ deviceId, group, key: e.key, source: e.source || e.port_id || e.bus_id || e.pin || null, boardProfileId });
      reportedKeys.push({ group_name: canonical.group_name, key: canonical.key });
      if (isApprovedIO.get(deviceId, canonical.group_name, canonical.key)) continue;
      if (canonical.port_id && findApprovedIOByPath.get(deviceId, canonical.port_id, canonical.source || canonical.port_id, canonical.port_id)) continue;
      if (isBlockedIO.get(deviceId, canonical.group_name, canonical.key)) continue;
      upsertPendingIO.run({
        device_id: deviceId,
        key: canonical.key,
        group_name: canonical.group_name,
        source: canonical.source || null,
        ts,
        last_value: null,
        command_topic: null,
        state_topic: null,
        ha_component: null,
      });
    }

    // Mark IOs that no longer appear in the device config as stale
    if (reportedKeys.length > 0) {
      db.transaction(() => {
        markAllIoStale.run(deviceId);
        for (const { group_name, key } of reportedKeys) {
          clearIoStale.run(deviceId, group_name, key);
        }
      })();
    }

    normalizePendingRowsForDevice(deviceId);
    upsertEspHomeRegistry({ deviceId, retained, reviveDeleted: !retained, createIfMissing: true, ts });
  }

  // Optional HA discovery allowlist: app setting `ha_discovery_filter` holds a
  // comma-separated list matched against device id, key or topic.
  // Empty/unset = import everything (current default).
  function haDiscoveryAllowed({ deviceId, key, topic }) {
    let raw = null;
    try { raw = getAppSetting('ha_discovery_filter', null); } catch (_) {}
    const tokens = String(raw == null ? '' : raw)
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean);
    if (!tokens.length) return true;
    const haystack = `${deviceId || ''} ${key || ''} ${topic || ''}`.toLowerCase();
    return tokens.some((token) => haystack.includes(token));
  }

  function noteHaDiscoveryEntity({ topic, payload, ts }) {
    const parsed = parseHaDiscoveryMessage({ topic, payload });
    if (!parsed.ok) {
      return parsed.component
        ? { ok: false, reason: parsed.reason, component: parsed.component }
        : { ok: false, reason: parsed.reason };
    }

    const { component, entities } = parsed;

    // The HA identifier is often the MAC, while ELARIS cards are keyed by name.
    // Resolve to an existing card first so the same hardware never gets two cards.
    const requestedId = String(parsed.deviceId || '').trim();
    const mac = isMacAddress(requestedId) ? normalizeMac(requestedId) : null;
    const deviceId = resolveDeviceId(requestedId);

    if (!haDiscoveryAllowed({ deviceId, key: parsed.key, topic })) {
      return { ok: false, reason: 'filtered', deviceId, component };
    }

    // Register device in esphome registry so registry gate passes
    ensureDeviceAssigned(deviceId);
    upsertEspHomeRegistry({ deviceId, retained: true, reviveDeleted: true, createIfMissing: true, topicRoot: null, ts,
      friendlyName: parsed.friendlyName || null,
      macAddress: mac,
    });

    const lookupApprovedByTopicKey = db.prepare(`
      SELECT id, state_topic FROM io
      WHERE (ha_discovery_topic=? AND key=?) OR (device_id=? AND group_name=? AND key=?)
      LIMIT 1
    `);
    const findPendingByTopicKey = db.prepare(`SELECT id, state_topic, first_seen FROM pending_io WHERE ha_discovery_topic=? AND key=?`);
    const deletePendingById = db.prepare(`DELETE FROM pending_io WHERE id=?`);
    // Remove a stale row at the target (device_id, group_name, key) position that belongs
    // to a different discovery topic — avoids UNIQUE constraint failure. `IS NOT` also
    // covers rows seeded by other sources (ha_discovery_topic NULL).
    const deleteConflictingPending = db.prepare(
      `DELETE FROM pending_io WHERE device_id=? AND group_name=? AND key=? AND ha_discovery_topic IS NOT ?`
    );
    const updateApproved = db.prepare(`UPDATE io SET command_topic=?, state_topic=?, ha_config=?, ha_discovery_topic=? WHERE id=?`);
    const insertPending = db.prepare(`
      INSERT INTO pending_io
        (device_id, key, group_name, first_seen, last_seen, last_value,
         command_topic, state_topic, ha_component, ha_config, ha_discovery_topic)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `);

    const accepted = [];
    const oldStateTopics = [];
    let pendingWritten = 0;

    for (const ent of entities) {
      if (isBlockedIO.get(deviceId, ent.group, ent.key)) continue;

      const haConfig = JSON.stringify(ent.haConfig || {});

      // Check if already approved — update the live io row so routing stays fresh.
      // Look up by ha_discovery_topic + key first (survives deviceId derivation changes),
      // then fall back to device_id + group_name + key.
      const approvedIoRow = lookupApprovedByTopicKey.get(topic, ent.key, deviceId, ent.group, ent.key);
      if (approvedIoRow) {
        const oldStateTopic = approvedIoRow.state_topic || null;
        if (oldStateTopic && oldStateTopic !== ent.stateTopic) oldStateTopics.push(oldStateTopic);
        updateApproved.run(ent.commandTopic, ent.stateTopic, haConfig, topic, approvedIoRow.id);
        accepted.push({ id: approvedIoRow.id, ...ent });
        continue;
      }

      let oldStateTopic = null;
      db.transaction(() => {
        const existing = findPendingByTopicKey.get(topic, ent.key);
        let firstSeen = ts;
        if (existing) {
          oldStateTopic = existing.state_topic || null;
          firstSeen = existing.first_seen || ts;
          deletePendingById.run(existing.id);
        }

        deleteConflictingPending.run(deviceId, ent.group, ent.key, topic);

        insertPending.run(deviceId, ent.key, ent.group, firstSeen, ts, null,
          ent.commandTopic, ent.stateTopic, component, haConfig, topic);
      })();

      if (oldStateTopic && oldStateTopic !== ent.stateTopic) oldStateTopics.push(oldStateTopic);
      pendingWritten += 1;
      accepted.push({ ...ent });
    }

    if (accepted.length === 0) return { ok: false, reason: 'blocked', deviceId, component };

    const first = accepted[0];
    return {
      ok: true,
      reason: pendingWritten > 0 ? 'pending_upserted' : 'approved_updated',
      deviceId,
      component,
      entities: accepted,
      stateTopics: accepted.filter((e) => e.stateTopic).map((e) => e.stateTopic),
      oldStateTopics,
      // Legacy single-entity fields (first facet) — kept for existing consumers.
      key: first.key,
      group: first.group,
      commandTopic: first.commandTopic,
      stateTopic: first.stateTopic,
      oldStateTopic: oldStateTopics[0] || null,
      haConfig: first.haConfig,
    };
  }

  // Handle empty HA discovery payload (entity removed from HA).
  // For pending entities: delete the row entirely.
  // For approved entities: clear routing fields so the entity stops getting updates,
  //   but keep the io row (user approved it intentionally).
  // Lookup is by ha_discovery_topic — immune to deviceId derivation mismatches.
  function deleteHaDiscoveryEntity({ topic }) {
    if (!topic) return { ok: false, reason: 'invalid_topic' };

    const stateTopics = new Set();
    let found = false;

    const pendingRows = db.prepare(`SELECT state_topic FROM pending_io WHERE ha_discovery_topic=?`).all(topic);
    if (pendingRows.length > 0) {
      for (const row of pendingRows) if (row.state_topic) stateTopics.add(row.state_topic);
      db.prepare(`DELETE FROM pending_io WHERE ha_discovery_topic=?`).run(topic);
      found = true;
    }

    const ioRows = db.prepare(`SELECT id, state_topic FROM io WHERE ha_discovery_topic=?`).all(topic);
    if (ioRows.length > 0) {
      const clearRouting = db.prepare(`UPDATE io SET state_topic=NULL, command_topic=NULL WHERE id=?`);
      for (const row of ioRows) {
        if (row.state_topic) stateTopics.add(row.state_topic);
        clearRouting.run(row.id);
      }
      found = true;
    }

    if (!found) return { ok: false, reason: 'not_found' };
    const list = Array.from(stateTopics);
    return { ok: true, stateTopics: list, stateTopic: list[0] || null };
  }

  function listHaStateTopics() {
    const fromPending = db.prepare(`SELECT device_id, key, group_name, state_topic, ha_config FROM pending_io WHERE state_topic IS NOT NULL`).all();
    const fromIo      = db.prepare(`SELECT device_id, key, group_name, state_topic, ha_config FROM io WHERE state_topic IS NOT NULL`).all();
    return mergeHaStateTopics(fromPending, fromIo);
  }

  function removeStaleIO(deviceId) {
    const rows = listStaleIO.all(deviceId);
    db.transaction(() => {
      for (const { id } of rows) {
        deleteModMapById.run(id);
        deleteStaleIO.run(id);
      }
    })();
    return rows.length;
  }

  // ── Zones ──────────────────────────────────────────────────────────────────
  const listZones = db.prepare(`SELECT * FROM zones ORDER BY name`);
  const listZonesBySite = db.prepare(`SELECT * FROM zones WHERE site_id=? ORDER BY name`);
  const createZone = db.prepare(`INSERT OR IGNORE INTO zones (name, site_id) VALUES (?,?)`);
  const renameZoneStmt = db.prepare(`UPDATE zones SET name=? WHERE id=?`);
  const deleteZoneStmt = db.prepare(`DELETE FROM zones WHERE id=?`);
  const moveIOZone = db.prepare(`UPDATE io SET zone_id=? WHERE zone_id=?`);
  const clearIOZone = db.prepare(`UPDATE io SET zone_id=NULL WHERE zone_id=?`);
  const countIOByZone = db.prepare(`SELECT COUNT(*) AS c FROM io WHERE zone_id=?`);

  // ── Sites ──────────────────────────────────────────────────────────────────
  const listSites = db.prepare(`SELECT * FROM sites ORDER BY id`);
  const createSite = db.prepare(`INSERT INTO sites (name, note, is_private, created_ts) VALUES (?,?,?,?)`);
  const setSitePrivacy = db.prepare(`UPDATE sites SET is_private=? WHERE id=?`);

  function deleteSite(id) {
    db.transaction(() => {
      db.prepare(`UPDATE io SET zone_id=NULL WHERE device_id IN (SELECT device_id FROM device_site WHERE site_id=?)`).run(id);
      db.prepare(`DELETE FROM zones WHERE site_id=?`).run(id);
      db.prepare(`DELETE FROM device_site WHERE site_id=?`).run(id);
      db.prepare(`DELETE FROM sites WHERE id=?`).run(id);
    })();
  }

  const getEspHomeByName = db.prepare(`
    SELECT * FROM esphome_devices WHERE deleted_at IS NULL AND lower(name)=lower(?) ORDER BY id DESC LIMIT 1
  `);
  const getEspHomeByTopicRoot = db.prepare(`
    SELECT * FROM esphome_devices WHERE deleted_at IS NULL AND mqtt_topic_root=? ORDER BY id DESC LIMIT 1
  `);
  const getEspHomeAnyByName = db.prepare(`
    SELECT * FROM esphome_devices WHERE lower(name)=lower(?) ORDER BY id DESC LIMIT 1
  `);
  const getEspHomeAnyByTopicRoot = db.prepare(`
    SELECT * FROM esphome_devices WHERE mqtt_topic_root=? ORDER BY id DESC LIMIT 1
  `);
  const getEspHomeByMac = db.prepare(`
    SELECT * FROM esphome_devices
    WHERE deleted_at IS NULL AND lower(trim(COALESCE(mac_address,'')))=lower(trim(?))
    ORDER BY id DESC LIMIT 1
  `);
  const getDeviceAlias = db.prepare(`SELECT device_id, kind FROM device_aliases WHERE alias=?`);

  // Canonical identity resolver. Order: live card by exact name → alias (old name / MAC)
  // → the raw value. Everything that ingests a device id goes through this, so a
  // renamed device (or an old retained topic) always lands on the same card.
  function resolveDeviceId(candidate) {
    const raw = String(candidate == null ? '' : candidate).trim();
    if (!raw) return raw;
    const byName = getEspHomeByName.get(raw) || getEspHomeByMac.get(raw);
    if (byName) return String(byName.name || raw).trim();
    try {
      const alias = getDeviceAlias.get(raw.toLowerCase());
      if (alias?.device_id) {
        const target = getEspHomeByName.get(alias.device_id);
        return String(target?.name || alias.device_id).trim();
      }
    } catch (_) {}
    return raw;
  }
  const insertEspHomeDevice = db.prepare(`
    INSERT INTO esphome_devices (
      site_id, name, friendly_name, board_profile_id, chip, framework, transport,
      network_mode, status, serial_port, mac_address, ip_address, hostname,
      mqtt_topic_root, firmware_version, yaml_path, yaml_hash, last_validation_json,
      last_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateEspHomeDevice = db.prepare(`
    UPDATE esphome_devices
    SET friendly_name = COALESCE(?, friendly_name),
        status = COALESCE(?, status),
        hostname = COALESCE(?, hostname),
        firmware_version = COALESCE(?, firmware_version),
        mqtt_topic_root = COALESCE(?, mqtt_topic_root),
        transport = COALESCE(?, transport),
        network_mode = COALESCE(?, network_mode),
        mac_address = COALESCE(?, mac_address),
        ip_address = COALESCE(?, ip_address),
        last_seen_at = COALESCE(?, last_seen_at),
        updated_at = ?,
        deleted_at = CASE WHEN ? THEN NULL ELSE deleted_at END,
        deleted_reason = CASE WHEN ? THEN NULL ELSE deleted_reason END
    WHERE id = ?
  `);

  function seedPendingFromBoardProfile(deviceId, boardProfileId, ts) {
    const profile = getRuntimeBoardProfile(boardProfileId);
    const defaults = Array.isArray(profile?.entityDefaults) ? profile.entityDefaults : [];
    for (const e of defaults) {
      const group = ['relay', 'analog_out', 'ao', 'dimmer'].includes(e.type) ? 'state' : 'tele';
      const canonical = canonicalizePendingIdentity({ deviceId, group, key: e.key, source: e.source || e.port_id || e.bus_id || e.pin || null, boardProfileId });
      const alreadyApproved = isApprovedIO.get(deviceId, canonical.group_name, canonical.key)
        || (canonical.port_id && findApprovedIOByPath.get(deviceId, canonical.port_id, canonical.source || canonical.port_id, canonical.port_id));
      if (alreadyApproved) continue;
      const blocked = isBlockedIO.get(deviceId, canonical.group_name, canonical.key);
      if (blocked) continue;
      upsertPendingIO.run({
        device_id: deviceId,
        group_name: canonical.group_name,
        key: canonical.key,
        ts,
        last_value: null,
        command_topic: null,
        state_topic: null,
        ha_component: null,
      });
    }
    normalizePendingRowsForDevice(deviceId);
  }

  function upsertEspHomeRegistry({ deviceId, friendlyName = null, status = 'online', hostname = null, firmwareVersion = null, transport = null, networkMode = null, macAddress = null, ipAddress = null, retained = false, reviveDeleted = false, createIfMissing = false, topicRoot: topicRootOverride, ts = Date.now() }) {
    deviceId = resolveDeviceId(deviceId);
    const site = ensureDeviceAssigned(deviceId);
    // `mqtt_topic_root` marks devices that speak the ELARIS topic scheme. Third-party
    // ESPHome devices discovered from standard topics must NOT get one, otherwise the
    // pipeline treats them as managed and skips pending discovery.
    const topicRoot = topicRootOverride === undefined
      ? `elaris/${deviceId}`
      : (topicRootOverride ? String(topicRootOverride) : null);
    const nowIso = new Date(Number.isFinite(Number(ts)) ? Number(ts) : Date.now()).toISOString();
    const visibleRow = getEspHomeByName.get(deviceId) || (topicRoot ? getEspHomeByTopicRoot.get(topicRoot) : null);
    const anyRow = visibleRow || getEspHomeAnyByName.get(deviceId) || (topicRoot ? getEspHomeAnyByTopicRoot.get(topicRoot) : null);

    // A retained message proves the device exists, but not that it is alive right now.
    // Discovery (ELARIS config / HA discovery) may create the row as 'seen'; other
    // retained callers keep the old "don't create from replay" behaviour.
    if (!visibleRow && !anyRow && retained && !createIfMissing) return null;
    if (anyRow?.deleted_at && !reviveDeleted) return { id: anyRow.id, suppressed: true, deleted_at: anyRow.deleted_at };

    let row = visibleRow || anyRow || null;
    const effectiveLastSeen = retained ? (row?.last_seen_at || null) : nowIso;
    const shouldRevive = !!(row?.deleted_at && reviveDeleted);
    if (!row) {
      const inserted = insertEspHomeDevice.run(
        site.site_id,
        deviceId,
        friendlyName || deviceId,
        'mqtt_discovered',
        null,
        null,
        transport,
        networkMode,
        retained ? 'seen' : status,
        null,
        macAddress,
        ipAddress,
        hostname,
        topicRoot,
        firmwareVersion,
        null,
        null,
        null,
        effectiveLastSeen,
        nowIso,
        nowIso,
      );
      row = { id: inserted.lastInsertRowid };
    } else {
      updateEspHomeDevice.run(
        friendlyName,
        retained ? (row.status || 'seen') : status,
        hostname,
        firmwareVersion,
        topicRoot,
        transport,
        networkMode,
        macAddress,
        ipAddress,
        effectiveLastSeen,
        nowIso,
        shouldRevive ? 1 : 0,
        shouldRevive ? 1 : 0,
        row.id,
      );
    }
    const macAlias = normalizeMac(macAddress);
    if (macAlias && row?.id) setAliasRow(db, macAlias, deviceId, 'mac');
    return row.id ? { id: row.id } : row;
  }

  function touchEspHomeRegistry(deviceId, { status = 'online', ts = Date.now(), friendlyName = null, hostname = null, firmwareVersion = null, transport = null, networkMode = null, macAddress = null, ipAddress = null } = {}) {
    if (!deviceId) return null;
    deviceId = resolveDeviceId(deviceId);
    return upsertEspHomeRegistry({
      deviceId,
      friendlyName,
      status,
      hostname,
      firmwareVersion,
      transport,
      networkMode,
      macAddress,
      ipAddress,
      retained: false,
      reviveDeleted: false,
      topicRoot: null,
      ts,
    });
  }

  function isEspHomeRegistrySuppressed(deviceId) {
    const topicRoot = `elaris/${deviceId}`;
    const row = getEspHomeAnyByName.get(deviceId) || getEspHomeAnyByTopicRoot.get(topicRoot) || null;
    return !!(row && row.deleted_at);
  }

  // Atomic rename: move every row keyed by device_id, alias the old name and
  // update the card — so no message can land in the gap between the two steps.
  function renameEspHomeDevice(oldName, newName) {
    return renameDevice(db, resolveDeviceId(oldName), newName);
  }

  // Display-only rename: changes the card label (friendly_name) and never touches the
  // transport identity (name/device_id, mqtt_topic_root, command_topic, state_topic),
  // so MQTT routing and outbound commands stay exactly the same.
  function setDeviceDisplayName(deviceId, friendlyName) {
    const id = resolveDeviceId(deviceId);
    const label = String(friendlyName == null ? '' : friendlyName).trim().slice(0, 120);
    if (!id) return { ok: false, error: 'missing_device' };
    const row = getEspHomeByName.get(id);
    if (!row) return { ok: false, error: 'device_not_found' };
    const value = label || String(row.name || '').trim();
    db.prepare(`UPDATE esphome_devices SET friendly_name=?, updated_at=? WHERE id=?`)
      .run(value, new Date().toISOString(), row.id);
    return { ok: true, device_id: row.name, friendly_name: value };
  }

  function _repointEsphomeChildren(canonicalId, dupIds) {
    if (!canonicalId || !Array.isArray(dupIds) || !dupIds.length) return;
    const placeholders = dupIds.map(() => '?').join(',');
    db.prepare(`UPDATE esphome_generated_configs SET esphome_device_id=? WHERE esphome_device_id IN (${placeholders})`).run(canonicalId, ...dupIds);
    db.prepare(`UPDATE esphome_install_jobs SET esphome_device_id=? WHERE esphome_device_id IN (${placeholders})`).run(canonicalId, ...dupIds);
    db.prepare(`UPDATE esphome_device_overrides SET esphome_device_id=? WHERE esphome_device_id IN (${placeholders})`).run(canonicalId, ...dupIds);
  }

  function _cleanupEsphomeDuplicatesForCanonical(canonicalId) {
    if (!canonicalId) return [];
    const canonical = db.prepare('SELECT * FROM esphome_devices WHERE id=?').get(canonicalId);
    if (!canonical) return [];
    const norm = (v) => String(v || '').trim().toLowerCase();
    const strong = new Set([canonical.mac_address, canonical.ip_address, canonical.serial_port, canonical.hostname, canonical.mqtt_topic_root].map(norm).filter(Boolean));
    if (!strong.size) return [];
    const rows = db.prepare('SELECT * FROM esphome_devices WHERE id<>? ORDER BY updated_at DESC, id DESC').all(canonicalId);
    const dupIds = [];
    for (const row of rows) {
      const hits = [row.mac_address, row.ip_address, row.serial_port, row.hostname, row.mqtt_topic_root].map(norm).filter(Boolean);
      if (hits.some(v => strong.has(v))) dupIds.push(row.id);
    }
    if (!dupIds.length) return [];
    db.transaction(() => {
      // Merge, never orphan: a duplicate card may hold approved IO, pending rows and
      // state under its own name. Move them to the surviving card first.
      for (const row of rows) {
        if (!dupIds.includes(row.id)) continue;
        const dupName = String(row.name || '').trim();
        if (dupName && dupName !== String(canonical.name || '').trim()) {
          try { renameDeviceIdRows(db, dupName, canonical.name); } catch (_) {}
        }
      }
      _repointEsphomeChildren(canonicalId, dupIds);
      db.prepare(`UPDATE esphome_devices SET deleted_at=?, deleted_reason=?, status=?, updated_at=? WHERE id IN (${dupIds.map(() => '?').join(',')})`).run(new Date().toISOString(), 'merged_duplicate', 'deleted', new Date().toISOString(), ...dupIds)
    })()
    return dupIds;
  }

  function _purgeOldEsphomeIdentityRowsByIds(deviceRows, { mergeInto = null } = {}) {
    const rows = Array.isArray(deviceRows) ? deviceRows.filter(Boolean) : [];
    if (!rows.length) return { ok: true, purged: [] };
    const purged = [];
    db.transaction(() => {
      for (const row of rows) {
        const deviceId = String(row.name || '').trim();
        if (!deviceId) continue;
        // Same hardware, old card: move approved IO / pending / state to the surviving
        // card before removing this registry row.
        if (mergeInto && mergeInto !== deviceId) {
          try { renameDeviceIdRows(db, deviceId, mergeInto); } catch (_) {}
        }
        const ioIds = db.prepare(`SELECT id FROM io WHERE device_id=?`).all(deviceId).map(r => Number(r.id)).filter(Boolean);
        if (ioIds.length) {
          const qm = ioIds.map(() => '?').join(',');
          try { db.prepare(`DELETE FROM module_mappings WHERE io_id IN (${qm})`).run(...ioIds); } catch (_) {}
          try { db.prepare(`DELETE FROM io_runtime_overrides WHERE io_id IN (${qm})`).run(...ioIds); } catch (_) {}
          const ioIdSet = new Set(ioIds);
          let patchScene = null;
          try { patchScene = db.prepare('UPDATE scenes SET actions_json=? WHERE id=?'); } catch (_) { patchScene = null; }
          if (patchScene) {
            for (const scene of db.prepare('SELECT id, actions_json FROM scenes').all()) {
              let actions; try { actions = JSON.parse(scene.actions_json || '[]'); } catch (_) { continue; }
              let changed = false;
              actions = actions.map(a => {
                if (a && a.type === 'send_command' && ioIdSet.has(Number(a.io_id))) {
                  changed = true;
                  return { ...a, io_id: null };
                }
                return a;
              });
              if (changed) patchScene.run(JSON.stringify(actions), scene.id);
            }
          }
        }
        db.prepare('DELETE FROM io WHERE device_id=?').run(deviceId);
        db.prepare('DELETE FROM pending_io WHERE device_id=?').run(deviceId);
        db.prepare('DELETE FROM blocked_io WHERE device_id=?').run(deviceId);
        db.prepare('DELETE FROM device_state WHERE device_id=?').run(deviceId);
        db.prepare('DELETE FROM device_site WHERE device_id=?').run(deviceId);
        db.prepare('DELETE FROM events WHERE device_id=?').run(deviceId);
        db.prepare('DELETE FROM esphome_install_jobs WHERE esphome_device_id=?').run(row.id);
        db.prepare('DELETE FROM esphome_generated_configs WHERE esphome_device_id=?').run(row.id);
        db.prepare('DELETE FROM esphome_device_overrides WHERE esphome_device_id=?').run(row.id);
        db.prepare('DELETE FROM esphome_devices WHERE id=?').run(row.id);
        purged.push({ id: row.id, device_id: deviceId, mqtt_topic_root: String(row.mqtt_topic_root || '').trim() || null });
      }
    })();
    return { ok: true, purged };
  }

  function purgeEsphomeSameMacDuplicates(deviceId, macAddress) {
    const topicRoot = `elaris/${deviceId}`;
    const row = getEspHomeAnyByName.get(deviceId) || getEspHomeAnyByTopicRoot.get(topicRoot) || null;
    const mac = String(macAddress || '').trim().toLowerCase();
    if (!row || row.deleted_at || !mac) return { ok: true, purged: [] };
    const dupRows = db.prepare(`SELECT id, name, mqtt_topic_root FROM esphome_devices WHERE id<>? AND deleted_at IS NULL AND lower(trim(coalesce(mac_address,'')))=? ORDER BY updated_at DESC, id DESC`).all(row.id, mac);
    let out = { ok: true, purged: [] };
    if (dupRows.length) out = _purgeOldEsphomeIdentityRowsByIds(dupRows, { mergeInto: row.name });
    try { purgeOrphanEspHomeArtifacts(); } catch (_) {}
    return out;
  }

  function purgeOrphanEspHomeArtifacts() {
    const active = new Set(db.prepare(`SELECT name FROM esphome_devices WHERE deleted_at IS NULL`).all().map(r => String(r.name || '').trim()).filter(Boolean));
    if (!active.size) return { ok: true, purged: [] };
    const seen = new Set();
    const collect = (table) => {
      try {
        db.prepare(`SELECT DISTINCT device_id FROM ${table}`).all().forEach(r => {
          const id = String(r.device_id || '').trim();
          if (id && !active.has(id)) seen.add(id);
        });
      } catch (_) {}
    };
    ['pending_io','blocked_io','io','device_state','events','device_site'].forEach(collect);
    const purged = Array.from(seen);
    if (!purged.length) return { ok: true, purged: [] };
    db.transaction(() => {
      for (const id of purged) {
        db.prepare('DELETE FROM pending_io WHERE device_id=?').run(id);
        db.prepare('DELETE FROM blocked_io WHERE device_id=?').run(id);
        db.prepare('DELETE FROM io WHERE device_id=?').run(id);
        db.prepare('DELETE FROM device_state WHERE device_id=?').run(id);
        db.prepare('DELETE FROM device_site WHERE device_id=?').run(id);
        db.prepare('DELETE FROM events WHERE device_id=?').run(id);
      }
    })();
    return { ok: true, purged };
  }

  function updateEspHomeIdentity(deviceId, fields = {}) {
    deviceId = resolveDeviceId(deviceId);    const topicRoot = `elaris/${deviceId}`;
    const row = getEspHomeAnyByName.get(deviceId) || getEspHomeAnyByTopicRoot.get(topicRoot) || null;
    if (!row || row.deleted_at) return null;
    const mac = String(fields.mac_address || fields.macAddress || '').trim() || null;
    const ip = String(fields.ip_address || fields.ipAddress || '').trim() || null;
    const fw = String(fields.firmware_version || fields.firmwareVersion || '').trim() || null;
    const host = String(fields.hostname || '').trim() || null;
    const nowIso = new Date(Number.isFinite(Number(fields.ts)) ? Number(fields.ts) : Date.now()).toISOString();
    db.prepare(`UPDATE esphome_devices SET mac_address=COALESCE(?, mac_address), ip_address=COALESCE(?, ip_address), firmware_version=COALESCE(?, firmware_version), hostname=COALESCE(?, hostname), updated_at=? WHERE id=?`).run(mac, ip, fw, host, nowIso, row.id);
    if (mac) setAliasRow(db, normalizeMac(mac), row.name, 'mac');
    try { _cleanupEsphomeDuplicatesForCanonical(row.id); } catch (_) {}
    try { purgeOrphanEspHomeArtifacts(); } catch (_) {}
    return row.id;
  }

  function assignDeviceToSite(deviceId, siteId) {
    assignDeviceToSiteStmt.run(deviceId, siteId, Date.now());
    return { ok: true };
  }

  // ── Module instances tables ──────────────────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS module_instances (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      module_id   TEXT NOT NULL,
      name        TEXT,
      active      INTEGER NOT NULL DEFAULT 1,
      config      TEXT,
      created_ts  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS module_mappings (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      instance_id INTEGER NOT NULL REFERENCES module_instances(id) ON DELETE CASCADE,
      input_key   TEXT NOT NULL,
      io_id       INTEGER,
      UNIQUE(instance_id, input_key)
    );
  `);

  const upsertState = db.prepare(`
    INSERT INTO device_state (device_id, key, value, ts) VALUES (@device_id, @key, @value, @ts)
    ON CONFLICT(device_id, key) DO UPDATE SET value=excluded.value, ts=excluded.ts
  `);

  const getAppSettingStmt = db.prepare(`SELECT value, updated_ts FROM app_settings WHERE key = ?`);
  const setAppSettingStmt = db.prepare(`
    INSERT INTO app_settings (key, value, updated_ts) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_ts=excluded.updated_ts
  `);
  const deleteAppSettingStmt = db.prepare(`DELETE FROM app_settings WHERE key = ?`);

  function getAppSetting(key, fallback = null) {
    const row = getAppSettingStmt.get(String(key || '').trim());
    return row ? row.value : fallback;
  }

  function setAppSetting(key, value, ts = Date.now()) {
    const k = String(key || '').trim();
    if (!k) return { ok: false, error: 'missing_key' };
    if (value == null) {
      deleteAppSettingStmt.run(k);
      return { ok: true, deleted: true };
    }
    setAppSettingStmt.run(k, String(value), Number.isFinite(Number(ts)) ? Number(ts) : Date.now());
    return { ok: true };
  }

  function getBoolAppSetting(key, fallback = false) {
    const raw = getAppSetting(key, null);
    if (raw == null) return !!fallback;
    const v = String(raw).trim().toLowerCase();
    if (['1','true','yes','on','enabled'].includes(v)) return true;
    if (['0','false','no','off','disabled'].includes(v)) return false;
    return !!fallback;
  }

  return {
    db,

    upsertState,
    insertEvent,
    getDeviceState,
    listDevicesFromState,

    noteDeviceAndMaybePendingIO,
    noteDeviceConfig,
    noteHaDiscoveryEntity,
    deleteHaDiscoveryEntity,
    listHaStateTopics,
    removeStaleIO,
    listPendingIO,
    approvePending,
    listIOByDevice,
    listPinnedIOWithState,
    deletePendingIO,
    deletePendingIOAndBlock,
    unblockPendingIO,
    hideBlockedIO,
    resetPendingForDevice,
    seedPendingFromBoardProfile,
    canonicalizePendingIdentity,
    normalizePendingRowsForDevice,

    createZone,
    listZones,
    listZonesBySite,

    renameZone: (id, name) => renameZoneStmt.run(name, id),
    deleteZone: (id, reassign_zone_id = null) => {
      const tx = db.transaction(() => {
        if (reassign_zone_id != null && Number.isFinite(reassign_zone_id)) {
          moveIOZone.run(reassign_zone_id, id);
        } else {
          clearIOZone.run(id);
        }
        deleteZoneStmt.run(id);
      });
      tx();
      return { ok: true };
    },
    countIOByZone,

    listSites,
    createSite,
    deleteSite,
    setSitePrivacy,

    ensureDeviceAssigned,
    assignDeviceToSite,
    listDevicesForSite,
    getDefaultSite,
    getDeviceSite,
    findEspHomeRegistry: (deviceId) => {
      const resolvedId = resolveDeviceId(deviceId);
      return getEspHomeByName.get(resolvedId) || getEspHomeByTopicRoot.get(`elaris/${resolvedId}`) || null;
    },
    findEspHomeRegistryAny: (deviceId) => getEspHomeAnyByName.get(deviceId) || getEspHomeAnyByTopicRoot.get(`elaris/${deviceId}`) || null,
    isEspHomeRegistrySuppressed,
    touchEspHomeRegistry,
    upsertEspHomeRegistry,
    resolveDeviceId,
    renameDeviceIdRows: (from, to) => renameDeviceIdRows(db, from, to),
    renameEspHomeDevice,
    setDeviceDisplayName,
    updateEspHomeIdentity,
    purgeEsphomeSameMacDuplicates,
    purgeOrphanEspHomeArtifacts,
    getAppSetting,
    setAppSetting,
    getBoolAppSetting,
  };
}

module.exports = { initDB };
// This is appended — handled inline in initDB below
