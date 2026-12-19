# ESPHome Status Checkpoint

This note summarizes the current ESPHome status in ELARIS after the latest offline testing pass.

---

## What is now tested

### Core adapter / helper layer

Covered by tests:
- `tests/unit/esphome.adapter.test.js`
- `tests/unit/esphome.helpers.test.js`
- `tests/unit/esphome.native-import.test.js`
- `tests/unit/esphome.generator.test.js`
- `tests/unit/esphome.validator.test.js`
- `tests/unit/esphome.yaml-importer.test.js`

What this means:
- adapter capabilities and ownership defaults are covered
- local ESPHome binary / venv detection is covered
- native import payload normalization is covered
- YAML generation / override logic is covered
- validator behavior for supported vs unsupported shared-pin patterns is covered
- importer shape is covered at least for current common YAML parsing paths

---

### Route / installer-adjacent layer

Covered by tests:
- `tests/unit/esphome.catalog-routes.test.js`
- `tests/unit/esphome.device-routes.test.js`
- `tests/unit/esphome.peripheral-preview-routes.test.js`

What this means:
- `/api/esphome/check` is covered
- `/api/esphome/catalog/parse-yaml` is covered
- `/api/esphome/add-peripheral-to-draft` is covered
- `/api/esphome/validate` is covered for:
  - failure when `board_profile_id` is not catalog-backed
  - success when `board_profile_id` resolves from catalog/DB
- saved config routes are covered
- device YAML read route is covered
- peripheral preview add/edit flows are covered

Important confirmed behavior:
- `/api/esphome/validate` does **not** use an inline profile object as source of truth
- it expects `board_profile_id` that resolves through the catalog/DB path

---

### Native live / client layer

Covered by tests:
- `tests/unit/esphome.native-live.test.js`
- `tests/unit/esphome.native-client.test.js`

What this means:
- runtime payload merge against existing device records is covered
- TCP reachability probe behavior is covered
- profile-assisted entity discovery is covered
- sync handoff into native import step is covered
- native client connect flow is covered with mocked client module
- native client fallback mode is covered when `esphome-client` is unavailable
- native client command execution is covered for representative command types

Important confirmed behavior:
- `syncNativeAssist()` returns the **import-step summary**, not the raw discovery payload
- native command execution depends on resolved live entities from the connected session

---

## Current tested result

Current suite result (updated 2026-12-18):
- **61 test files passed**
- **337 tests passed, 1 skipped**

### Hardware validation snapshot (2026-12-18)

Known from Pi sessions / deployment checks:
- Pi broker has `mosquitto_pub`, `mosquitto_sub`, `sqlite3` and `scripts/hw_ha_discovery_check.sh`.
- `kc868_a16` is online via MQTT with `elaris/kc868_a16`, MAC persisted, OTA config updates
  applied and native API encryption key present (`encryption_key` set in DB/YAML, port 6053 reachable).
- Native mDNS discovery found `kc868_a16` at `<a16-ip>:6053` (previous session).
- `kc868_a16` was USB-flashed from the Pi (job #99) with the expose-all generator output and is
  online over Ethernet + MQTT (`<a16-ip>`, `/dev/ttyUSB0` still connected).
- `docs/HARDWARE_CHECK_HA_DISCOVERY.md` sections 1–6 executed on the Pi on 2026-12-18:
  **18/18 checks passed**, helper `verify` **10 passed, 0 failed** (cover + climate facets
  discovered, P0-A metadata kept, edge commands/open-close-stop payloads, climate setpoint `ao`
  + mode `heat`, third-party standard YAML auto-discovery, state cache `open -> ON`, cleanup with
  0 test rows left). Optional `blind_test_close`/CLOSE and `esphome_autodiscover=0` sub-checks
  were not run.

### Executed on real hardware (2026-12-18)

- **Real OTA flash/install jobs through the ELARIS route** (`POST /api/esphome/flash-from-yaml`):
  - `test_1v3` (KC868-A6) job #95: success, exit 0, 94s; backup
    `<pi>/esphome_backup_20261218_172649`.
  - `kc868_a16` (KC868-A16) job #96: success, exit 0, 56s; backup
    `<pi>/esphome_backup_20261218_172842`; API encryption key preserved.
  - Config-changing rebuilds take ~10 min on the Pi (jobs #97/#98); unchanged configs ~1–1.5 min.
- **Real native API sessions**:
  - `kc868_a16` with stored encryption key: encrypted Noise connect
    (`protocol_phase: stream_connected_noise`), live entity stream (IP/MAC identity sensors),
    disconnect, reconnect and refresh all succeeded.
  - `test_1v3` original config has no API key: plaintext native connect + live stream succeeded.
  - Native command path validated on `test_1v3` with a temporary encrypted config exposing
    `relay_1` (job #97): encrypted connect, live stream (`switch-relay_1` present), native
    `switch` command (same-state `off`, no physical change) returned `ok: true`, then original
    YAML restored (`job #98`) and `encryption_key` reset to NULL.
- **Engineer-authenticated browser pass** (headless Chrome/CDP, temporary ADMIN session):
  25/25 checks passed on `esphome.html`, `installer.html`, `entities.html` — device cards
  (`test_1v3`, `kc868_a16` online), Detect board catalog search (Kincony 73 matches), port probe,
  Board Profiles, External Native Import capability + mDNS Scan LAN finding both devices, Guide,
  Paste & Flash YAML panel, Installer pending rows (44), Entities page; no JS exceptions.
- **Real USB serial flash through the ELARIS route** on `kc868_a16` (KC868-A16):
  - USB probe on `/dev/ttyUSB0` (CH340 `1a86:7523`) returned ESP32, MAC `<a16-mac>`, 4MB.
  - Job #99 (`POST /api/esphome/flash-from-yaml`, USB port `/dev/ttyUSB0`): success, exit 0,
    ~256s with real upload + verify + hard reset; backup
    `<pi>/esphome_backup_20261218_191149`.
  - Device came back online at `<a16-ip>:6053` with all 40 native entities:
    16 `binary_sensor` (`di_1..di_16`), 16 `switch` (`relay_1..relay_16`), 6 `sensor`
    (`ht_1..ht_3`, `bh1750_lux`, `sht3x_temp`, `sht3x_hum`), 2 `text_sensor`
    (`ip_address`, `mac_address`); no IO key missing.
  - Encrypted Noise native session (`stream_connected_noise` / `state_stream`), disconnect
    (DB status stayed `online` due to `mqtt_topic_root`), reconnect/refresh OK.
  - Native `switch` command validated on real hardware: optimistic command `relay_1` `off`
    returned `ok: true` and produced live MQTT `elaris/kc868_a16/state/relay_1 OFF`; same-state
    command on `relay_16` returned `ok: true` (`entity_id: switch-relay_16`).
  - MQTT command path validated with `elaris/kc868_a16/cmnd/relay_16` `ON` -> retained/live
    `state/relay_16 ON` -> `OFF` -> retained/live `state/relay_16 OFF`.
  - `topic_prefix:` (null) verified: after clearing stale retained standard topics, 0 live
    messages appeared on `kc868_a16/#` while ELARIS `elaris/kc868_a16/#` traffic flowed normally.
  - Sensor comms root cause (2026-12-18): at the default 50 kHz I2C speed the A16 external
    sensor bus was marginal/flaky — the scan/ACK results changed per power cycle (BH1750 missing
    or ACKing then `Power on failed`/`nan`; SHT3x intermittent `Retrying to reconnect`; DS18B20
    count varied 2-3). Flashing the A16 YAML with `i2c: frequency: 10kHz` (OTA job #101,
    `/api/esphome/flash-from-yaml`, success exit 0) stabilised everything: scan finds 0x23
    (BH1750) + 0x44 (SHT3x) + 4x PCF8574, all 3 DS18B20 present, and every sensor updates every
    30 s via MQTT/DB — BH1750 ~4 lx, SHT3x ~21.7-22.1 °C / 52-53 %, ht_1..3 ~21.2-21.7 °C.
    Backup `esphome_backup_20261218_203842`. Generator now emits `frequency` from the board
    profile and `kincony_a16` sets `frequency: 10000` so regenerated YAML keeps the fix.
    Relays/DI/native command and MQTT paths are unaffected.
  - UI fix: main dashboard sensor values now read the stored `ts` and are marked `STALE`
    (amber pill + last-updated tooltip) when older than 120 s, instead of presenting cached
    DB values as current; `sensorLastSeen` is seeded from `/api/devices/:id/state` on load and
    refreshed by WS updates. Pinned dashboard sensors (`/api/io/pinned`) also return
    `stale`/`value_ts` and render `· STALE`; floorplan stale limit aligned to 120 s.
  - Sensor freshness fail-safe (2026-12-18, owner-approved): engine reads `value, ts` and
    treats mapped periodic sensors (`sensor`/`ai`, excluding relays/DI/binary event IOs) as
    stale when older than **120 s**, missing (no row), or reporting a non-numeric value
    (`nan`/`inf`/empty — ESPHome Dallas sensors publish `nan` with a fresh timestamp when a
    probe drops out). Stale periodic inputs make `ctx.value()`/`ctx.state()` return `null` and
    skip the entire module evaluation for that tick. Rest-state fail-safe: mapped outputs of
    the paused module are driven to OFF (DO/relay/switch/light) or `0` (AO/dimmer), logged as
    `SENSOR_STALE_SAFE_OFF` (only when the output is not already in rest state); explicit
    manual/forced IO overrides are respected and not overridden. The first stale transition
    sends one notification through `engine.notify` (`level: warning`, tag
    `sensor_stale_<device>_<key>`, cooldown 300 s; body includes `Safe state: relay_1=OFF`
    when applied) and broadcasts `sensor_stale`; recovery clears the episode automatically and
    a new stale episode notifies again. Verified live on A16 with Dallas removed: `ht_1=nan`
    paused Basic Thermostat and drove `relay_1` from ON to OFF (`[ENGINE] Basic Thermostat
    (basic_thermostat): Sensor stale fail-safe ... — safe state → ac_relay=OFF`). Added
    `tests/unit/engine.sensor-stale.test.js` (8 tests) and updated stale fake DB doubles.
  - Module card stale banner (2026-12-19): engine exposes `sensor_stale` (device/key/state_key,
    reason `age|invalid_value|missing`, last value, last update timestamp, age/limit, since,
    safe outputs) on `/api/automation/status/:id` and broadcasts an `automation` WS event on
    stale/safe-state transitions. A shared page wrapper injects the English banner into every
    module card (`Safe state: sensor data is stale (ht_1, last update ...). Check the sensor or
    its connection.` + `Outputs at rest: relay_1=OFF.` when applied) and removes it on recovery.
    Verified in a headless Chrome session on `/page.html?module=basic_thermostat` (banner text
    present, 0 JS exceptions) and API state cleared after restoring freshness.
  - Modules page Advanced settings (2026-12-19, uncommitted): shared Basic / collapsible
    `Advanced` layout for every module card; metadata-driven (`sp.advanced`, group `open`),
    test mode always advanced and no longer dropped on grouped modules; zoned thermostat zone
    setpoints and irrigation zone fields render again; open state persists per instance.
    Spec: `docs/modules/ui_advanced_settings.md`; tests:
    `tests/unit/ui.modules-advanced.test.js`.
  - Review follow-up (2026-12-19, uncommitted): `min_run_time` / `min_off_time` stay visible in
    Basic on all thermostat modules (equipment protection); the stale safe-state banner is
    shared via `public/sensor_stale_banner.js`, also rendered on Modules page cards, and the
    dashboard banner reads `sensor_stale` from the card's existing status fetch / WS events
    instead of issuing a second request per render. `.gitattributes` normalizes repo text files
    to LF.
  - DS18B20 fixed ROM addresses (2026-12-18): generator now emits `address:` instead of
    shuffle-prone `index:` when an entity supplies a 64-bit ROM address; the A16 device YAML
    was paired to the three probes' fixed ROM addresses via OTA job #102 (backup
    `esphome_backup_20261218_213034`). Boot log shows the 3 Dallas addresses and `ht_1/2/3`
    return live numeric values (~20.9/20.5/20.6 °C) after sensor reattach without index
    reshuffling; unplugging/replugging the same probes recovers on the next 30s poll without a
    power cycle (owner-verified). Replacing a probe with a different ROM address uses the guided
    1-Wire re-pair flow below.
  - Guided 1-Wire / DS18B20 replace-repair flow (2026-12-18): ESPHome page Tools → `1-Wire /
    DS18B20` panel. Backend `POST /api/esphome/device/:id/onewire/scan` runs a short
    `esphome logs` snapshot to parse the boot 1-Wire scan (`gpio.one_wire Found devices`) and
    returns configured keys with `paired/missing/legacy_index` status plus unassigned ROM
    addresses; `POST /api/esphome/device/:id/onewire/pair` validates key/address (no duplicate
    assignment), swaps the `address:` line in the YAML block, and flashes OTA via the existing
    peripheral flash pipeline (`action: onewire_pair`, rollback on failure). Helpers in
    `src/esphome/onewire_pairing.js` + `tests/unit/onewire_pairing.test.js` (5 tests). Same
    physical probe unplug/replug still recovers automatically without re-pair.
- **Real delete -> native discovery -> expose-all OTA re-flash on `test_1v3` (KC868-A6)**:
  - `DELETE /api/esphome/devices/80` succeeded (`removed: 1, purged: true`, retained topics
    cleared, YAML removed, io/pending/state/jobs cleaned); backup
    `<pi>/esphome_backup_20261218_193820` and DB backup
    `data/elaris.db.bak-a6del-20261218_193820`.
  - mDNS/native discovery still found the physical A6 at `<a6-ip>:6053` with
    `friendly_name: KC868-A6` after the card was deleted.
  - Note: while the old firmware was still running, its standard MQTT topics re-created an
    `mqtt_discovered` placeholder card by auto-discovery; the OTA flash reused/replaced that
    placeholder with the managed card (`board_profile_id: kincony_kc868_a6v3`).
  - OTA flash from YAML job #100 (`/api/esphome/flash-from-yaml`, port `<a6-ip>`,
    expose-all YAML with `internal: true` removed and `topic_prefix:` null): success, exit 0;
    backup `<pi>/esphome_backup_20261218_193954`.
  - A6 came online with managed card id 89, `config_source: use_my_yaml_overlay`,
    `mqtt_topic_root: elaris/test_1v3`, YAML 0 `internal: true` lines; 16 IO entities seeded
    to pending (`relay_1..6`, `ao_1..2`, `di_1..6`, `ds18b20_1..2`).
  - Native API session (plaintext, no key) exposed **18 entities**: 6 `switch`, 2 `light`
    (ELARIS `ao_1`/`ao_2` light components), 6 `binary_sensor`, 2 `sensor`, 2 `text_sensor`
    (`ip_address`, `mac_address`); no expected IO key missing; native `switch` command on
    `relay_1` returned `ok: true`; disconnect kept DB status `online`.
  - After clearing old-firmware retained standard topics (`test_1v3/debug`, `test_1v3/status`),
    0 live standard MQTT messages appeared while `elaris/test_1v3/config` retained and state
    flow worked.
  - Re-approved `ao_1`, `ao_2`, `relay_1` via `/api/pending-io/:id/approve`; final state:
    `io` = 3 (`ao_1`, `ao_2`, `relay_1`), pending = 13, device online.

### Findings from the hardware/browser pass

1. **Resolved 2026-12-18:** generated ELARIS YAML marked every non-identity entity
   `internal: true`; the native API exposed only IP/MAC text sensors, so native `command`
   returned `native_entity_type_not_supported` unless an entity was deliberately exposed.
   Generator now emits **no** `internal: true` lines (all IO exposed to the native API) and sets
   `topic_prefix:` (null) under `mqtt:` to suppress ESPHome standard MQTT topics; validated by
   unit tests, `esphome config` exit 0, and the real A16 USB flash/native/MQTT run above.
   (Stale retained standard topics from older firmware must be cleared once after the first
   flash; they were cleared on the Pi broker for `kc868_a16/#`.)
2. **Fixed 2026-12-18:** native session `disconnect` no longer downgrades MQTT-managed devices to
   `imported` — devices with `mqtt_topic_root` stay `online`; native-only imports still return to
   `imported`. Added 2 unit tests and verified live on `kc868_a16` (DB status stayed `online`).
3. **Fixed 2026-12-18:** Installer `loadBoardProfileSummary()` skips the placeholder ids
   `mqtt_discovered` / `yaml_draft`, removing the 404 `/api/esphome/profile/mqtt_discovered`.
4. **Fixed 2026-12-18:** CSP allows Google Fonts (`style-src ... https://fonts.googleapis.com`,
   `font-src 'self' https://fonts.gstatic.com`); 0 console/CSP errors in browser pass.
5. **Fixed 2026-12-18:** `detect_board.js` catalog search now ignores stale overlapping responses
   (rapid opening/search could overwrite Kincony results with the initial empty-query result).
6. **Fixed 2026-12-18:** deleting an ESPHome device with approved IO threw
   `TypeError: Illegal invocation` in `detachIoReferences` (`stmt.run.apply(null, ids)` with
   better-sqlite3). Switched to `stmt.run(...ids)` in
   `src/api/esphome/device_routes.js`, added a regression test in
   `tests/unit/esphome.device-routes.test.js`, and verified real card deletion on `test_1v3`.

Still to run / close on real hardware:
- Optional HA discovery sub-checks (`blind_test_close`/CLOSE, `esphome_autodiscover = 0`).
- Full guided 1-Wire re-pair flash on a spare replacement DS18B20 probe (scan endpoint and
  validation tested live on A16; actual swap flash pending a spare probe).
- UX follow-up: guided end-user USB detect/flash flow in the ESPHome UI.

---

## What remains unverified / weaker

### 1. Real ESPHome binary / flash execution
Verified on real hardware 2026-12-18: OTA jobs (#95/#96/#97/#98), USB serial job (#99),
real device install job logs, and encrypted/plaintext native sessions were exercised.
Residual: full guided 1-Wire re-pair flash against a different replacement probe.

### 2. Real authenticated browser flows
Verified on real hardware 2026-12-18: engineer-authenticated headless Chrome pass 25/25 across
`esphome.html`, `installer.html`, `entities.html` with 0 JS exceptions/CSP errors.

### 3. Real native hardware / real network behavior
Verified on real hardware 2026-12-18: encrypted Noise session, live entity stream, reconnect,
native switch commands, MQTT command path, and suppressed standard MQTT topics on A16.
Residual: none for the tested A16/A6 hardware paths.

### 4. Flash / install mutation routes
Still lighter coverage than the preview side:
- add/edit/remove with actual flash runner path
- install jobs, rollback on failed flash, streamed logs, ws notifications

Reason:
- these are much closer to real binary + real device orchestration

---

## Practical conclusion

ESPHome in ELARIS is now in a much better state from a code-quality and regression perspective.

### Strong offline confidence now exists for:
- adapter wiring
- YAML/config generation and validation
- importer/import normalization
- installer-adjacent route behavior
- native live helper behavior
- native client session/command behavior

### Real-environment validation completed (2026-12-18):
- real OTA and USB flash/install execution
- real device/native session behavior (plaintext + encrypted Noise, commands, streams)
- real authenticated UI path (headless Chrome 25/25)
- real MQTT command + suppressed standard-topic behavior

### Remaining real-environment checks:
- optional HA discovery edge sub-checks
- guided end-user USB detect/flash UX
- full guided 1-Wire re-pair flash on a spare replacement probe

---

## Suggested next steps (when desired)

### Highest-value real-world checks
1. ~~verify ESPHome toolchain install~~ (done: Pi venv ESPHome 2026.3.1)
2. ~~run one real preview → flash flow on a non-critical test board~~ (done: OTA #95-#98, USB #99)
3. ~~verify one real native API device session~~ (done: plaintext + encrypted Noise)
4. ~~verify one engineer-authenticated browser path end-to-end~~ (done: 25/25)
5. ~~A6 delete -> native discovery -> expose-all OTA flash~~ (done: job #100)

### Highest-value remaining code tests
1. flash/install job route tests with heavier mocking
2. websocket/log streaming tests around install jobs
3. more importer coverage for richer bus / multi-entity YAML cases

---

## Short summary

- ESPHome OTA/USB flash, native sessions/commands, MQTT command path, browser path, both
  boards' all-IO native exposure, A16 sensor stability at 10 kHz I2C, and DS18B20 fail-safe /
  hot-replug recovery are proven on real hardware (2026-12-18); guided end-user USB UX and a
  spare-probe re-pair flash remain
- ESPHome **is well-covered offline** across helper, route, and native runtime layers
- run `npm test` for the current suite result; checkpoint was **337 passing, 1 skipped**
