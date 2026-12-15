# ESPHome subsystem — audit 2026-12-06

Scope: flashing / board support / discovery of cards that already have firmware.
Method: full source read + pure functions executed + route/db tests. No real hardware was flashed.

Owner direction (2026-12-06):

- **Windows is out of scope for now.** Production target is Linux (Raspberry Pi). Do not spend time
  on the Windows installer or COM-port registry handling.
- **The board-profile catalog is no longer the flashing strategy.** Flashing should go through
  ESPHome's own tooling (opened from the ELARIS ESPHome page), because it can identify the board.
- **Priority: find already-flashed cards** — Home Assistant discovery and native API.

## Flash path — current state (v0.7.4)

- One spawn: `esphome run <yaml> --no-logs --device <port|ip>` (`src/api/esphome/flash_routes.js:625`).
  It compiles and uploads; no separate `esptool` call, no `--chip`, no `--baud`.
- Profiles: 15 seed entries (`buildSeedProfiles()`), **all ESP32** — KinCony A4/A8/A16/A32/E16S/F8/F16/
  F24/F32/B4/B24/A6V3, WT32-ETH01, generic ESP32 devkit(s). No ESP8266, C3, C6, H2, RP2040 profiles.
- No chip detection: `listPorts()` returns bare `COMx` / `ttyUSBx` / `ttyACMx`
  (`src/esphome/helpers.js:397-424`). No VID/PID, no `esptool chip_id`.
- Unknown profile → `400 unknown_board_profile` (`flash_routes.js:614`). The advertised "Custom…"
  escape hatch is dead code: `board_profiles/generic.js` is never required and `board_custom` is
  never read by the generator.
- `spawn()` has no timeout and an open stdin pipe → an ESPHome prompt (`OTA Password:`) hangs
  forever and blocks every other flash (`flash_routes.js:627`, `:776`, `peripheral_routes.js:188`).
- Success = exit code 0. No post-flash verification, no `esphome config` pre-check, no firmware
  version read-back.
- The Windows installer (`bash -c '… bin/pip …'`, `flash_routes.js:579`) and the `/^\/dev\//`
  serial-vs-IP classification (`helpers.js:742-783`) are wrong on Windows — **deferred by owner**.

## Discovery paths — current state

| Path | Automatic | Creates device row | Notes |
|---|---|---|---|
| `elaris/<dev>/config` | yes | yes, after this audit | retained replay now creates a `seen` row |
| standard ESPHome topics | enrichment only | no | dropped when the device is not registered |
| ESPHome native API | manual (IP + 6053 + PSK) | yes | requires `api:` in the device YAML |
| HA MQTT discovery | yes | yes, after this audit | no allowlist — imports the whole HA estate |

Known limits: identity is the **name string** (no unique constraint on `name`/`mac_address`); MAC is
never used for lookup; renaming does not migrate `device_id` in `io`/`pending_io`/`device_state`/
`events`; native import does not persist the MAC and hardcodes port 6053; there is no mDNS scan;
the generator does **not** emit `api:`, so native API/live state is impossible for ELARIS-flashed
devices; `encryption_key` is stored in plaintext.

## Fixed in this audit (2026-12-06)

| # | Bug | Fix |
|---|---|---|
| P0-A | `normalizePendingRowsForDevice()` deleted and re-inserted pending rows with only 7 columns, dropping `command_topic`, `state_topic`, `ha_*` and `source`. Opening `/api/pending-io` therefore broke every HA-discovered entity. | Aggregation now keeps the full row (`insertPendingRowFull`); older duplicate rows may only fill gaps. |
| P0-B | `GET /api/pending-io` called `purgeOrphanEspHomeArtifacts()`, hard-deleting `io`/`pending_io`/`device_state`/`events` of any device without an `esphome_devices` row (config restores, renamed devices, HA-only devices). | Purge removed from the GET; it stays a maintenance action. |
| P0-C | HA discovery passed `retained: true`, and `upsertEspHomeRegistry()` returned `null` for unknown devices → no device card, and the pending rows were then purged. | New `createIfMissing` option; discovery creates a `seen` row. |
| P0-D | After a DB reset/restore, a retained `elaris/<dev>/config` never recreated the device row → the device disappeared on the next purge. | Same `createIfMissing` for `noteDeviceConfig`; retained rows get `status='seen'` and no `last_seen_at`. |

Tests added: `tests/integration/ha_discovery.db.test.js` (canonicalisation keeps metadata),
`tests/integration/esphome.registry.test.js` (retained replay creates the row, no duplicates, no
revival of deleted devices), `tests/unit/entities.pending-routes.test.js` (GET is read-only, restored
IO survives).

## Read-only additions (2026-12-06, steps 1-2)

No existing flash code was touched. The legacy `/api/esphome/ports` and `/api/esphome/flash` paths
are unchanged and remain the default.

- `src/esphome/device_probe.js` — `probePort()` runs `python -m esptool --port <port> flash_id` inside
  the ELARIS venv and parses chip / family / MAC / flash size. It only accepts ports returned by
  `listPorts()` (the value goes to a child process), closes stdin and has a hard timeout.
  `listEspHomeBoards()` asks the installed ESPHome package for its own ESP32/ESP8266 board list
  (cached 1 h) — no curated catalog required.
- `src/api/esphome/probe_routes.js` — `GET /api/esphome/ports/probe` and
  `GET /api/esphome/boards`, mounted from `src/esphome_routes.js`. Both read-only.
- `src/esphome/device_catalog.js` — `GET /api/esphome/device-catalog?q=&limit=&offset=` returns
  ESPHome's own device list from `github.com/esphome/devices.esphome.io` (792 devices at the time of
  writing, one GitHub tree request, in-memory + on-disk cache under `data/esphome/`, 24 h TTL). Works
  offline from the cache; returns `503 catalog_unreachable` only when there is no cache at all.
- Tests: `tests/unit/esphome.device-probe.test.js` (16), `tests/unit/esphome.device-catalog.test.js`
  (10).

Not done on purpose: no UI wiring, no change to the flash wizard, no change to `esphome run`.

## Workflow fixes (2026-12-06, part 2)

Four changes to the discovery/approval flow, all covered by tests:

1. **Standard ESPHome topics are now a discovery signal.** The first `<dev>/status` or
   `<dev>/sensor|switch|binary_sensor/.../state` from an unknown device creates a `seen` card and
   its pending rows instead of being dropped. Disable with app setting `esphome_autodiscover = 0`.
   `mqtt_topic_root` now means "speaks the ELARIS topic scheme": third-party devices keep it NULL,
   so pending discovery is not skipped, and `touchEspHomeRegistry()` never invents one.
   `upsertEspHomeRegistry` is finally exported (the MQTT path used optional chaining, so the call
   would have been a silent no-op).
2. **One approver.** `GET /pending-io` returns `suggested_type` (from `ha_config._elaris.io_type`,
   fallback by group). The installer type select offers `sensor` / `relay` / `ao` and preselects it,
   and the approve call sends `site_id`.
3. **HA discovery allowlist + MAC resolution.** App setting `ha_discovery_filter` (comma list)
   matches device id / key / topic; empty = import everything. When the HA identifier is a MAC,
   discovery resolves it to the existing card (`mac_address`) instead of creating a second card, and
   persists the MAC there.
4. **Canonical identity (aliases).** New `device_aliases` table (migration `device_aliases_v1`, MAC
   backfill on upgrade). `resolveDeviceId()` resolves, in order: live card by exact name → alias
   (old name / MAC) → the raw value. Every ingestion path (`noteDeviceConfig`,
   `noteDeviceAndMaybePendingIO`, `noteEsphomeDiscovery`, `upsertEspHomeRegistry`,
   `touchEspHomeRegistry`, `updateEspHomeIdentity`, `findEspHomeRegistry`) goes through it, so a
   renamed device, a retained topic or a MAC identifier always lands on the same card. Renames are
   atomic (`renameDevice` / `renameEspHomeDevice`: move rows + alias old name + update the card in one
   transaction). Duplicate merges move the rows before deleting the duplicate. `io`/`pending`/`state`
   are still keyed by the device name on disk, but the alias layer makes identity independent of it.
   Native import persists the MAC from the session.

Tests: `tests/unit/device-identity.test.js`, `tests/integration/ha_identity.test.js`,
`tests/integration/esphome.identity-merge.test.js`, `tests/integration/device-alias.test.js`,
`tests/unit/mqtt.autodiscover.test.js`, plus additions to the registry and pending-route tests.

## Open (needs owner decisions)

1. **Flashing architecture.** Two real options:
   - **ESPHome Web** (`web.esphome.io`) opened from the ELARIS page: runs in the engineer's browser
     via Web Serial, so the board is plugged into the laptop, not the Pi. Can install ESPHome's
     factory image, or a `.bin` we compiled on the Pi. Cannot be iframed; needs Chrome/Edge + HTTPS.
   - **ESPHome Dashboard** (local, port 6052): board picker, serial install and OTA, YAML editor;
     runs on the Pi, so USB flashing requires the board to be plugged into the Pi.
2. **Board profiles**: keep as pin-layout templates for YAML generation / peripherals, or drop them
   and rely on "Use My YAML"?
3. **`api:` in generated YAML**: without it, native API import and live native state can never work
   for ELARIS-flashed devices.
4. **HA discovery scope**: import everything on the broker, or an allowlist/prefix?
5. Rename migration for `device_id`, MAC persistence in native import, mDNS discovery.
