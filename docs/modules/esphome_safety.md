# ESPHome Safety Spec — Discovery, Duplicates, Rename & Commands

> Status: **implemented 2026-12-15**. Goal: the user can rename devices, change/regenerate
> firmware YAML, use third-party ESPHome devices, reconnect/replay retained messages — and the system
> stays correct: no double values, no lost IO, no broken commands, no surprise floods.
> Implementation notes: generator entity names use the ELARIS keys; standard discovery derives
> command topics for `switch` and `number` (components with unambiguous ON/OFF or numeric payloads;
> other standard components without a safe payload contract are not auto-controlled); card rename
> updates `friendly_name` only; retained-topics helper lives at `/api/esphome/retained-topics`
> (`GET` preview, `POST .../clear` with required `prefix`, server-side prefix containment check,
> `dry_run: true` preview and explicit `confirm: true`) and in Admin → Runtime → Broker Retained
> Topics Helper. sht3x humidity keys are collision-allocated (`sht3x_temp` → `sht3x_hum` only when
> free, otherwise `${key}_hum`).

## Failure modes observed in real hardware test (2026-12-15)

1. **Duplicate entities (double values).** The generated YAML publishes every physical entity through
   two channels:
   - standard ESPHome entity topics because the entity has a `name:`
     (`<dev>/sensor/ds18b20_1/state`, `<dev>/switch/relay_1/state`, ...), and
   - explicit `mqtt.publish` actions to ELARIS topics
     (`elaris/<dev>/tele/ht_1`, `elaris/<dev>/state/relay_1`, ...).
   ELARIS v0.7.4 discovers both channels as separate pending keys
   (`ds18b20_1` vs `ht_1`, `sht3x_temperature` vs `sht3x_temp`,
   `bh1750_illuminance` vs `bh1750_lux`) → 5 physical sensors became 10 entries.
2. **Config publish did not arrive.** The `elaris/kc868_a16/config` payload from the YAML's
   `on_connect` never reached the broker. The device stayed `mqtt_topic_root = NULL`, so the
   pipeline treated it as third-party and did not suppress standard-topic discovery.
3. **Rename vs outbound commands.** The Dec-15 identity layer (`device_aliases`, `resolveDeviceId`,
   `renameDevice`, `persistInstallState`) fixes inbound routing after a rename: old names/topics
   resolve to the same card and rows move with `device_id`. But for an IO with `command_topic = NULL`,
   `sendIOCommand()` builds the command from `io.device_id` / `mqtt_topic_root`; renaming only the
   app-side card changes the outbound topic while the firmware still listens on the old prefix.
4. **Third-party standard entities have no command topic.** A switch discovered only from standard
   topics is approved with `command_topic = NULL`; the engine publishes to the ELARIS convention
   `elaris/<device>/cmnd/<key>`, which a non-ELARIS ESPHome YAML does not listen to.
5. **Retained broker history floods the Installer.** Old retained HA/standard topics on the broker
   were turned into 30 cards / 272 pending rows on restart once discovery was enabled.

## Design rules

### A. One physical entity → one canonical key

- The firmware contract and ELARIS discovery must agree on **one** key per entity.
- **Generator rule (preferred):** either emit only one wire representation per entity, or keep both
  channels with identical canonical keys: standard ESPHome slug must equal the ELARIS config key.
  - `HT 1` → `ht_1` (config key `ht_1`)
  - `SHT3x Temp` → `sht3x_temp`, `SHT3x Hum` → `sht3x_hum`
  - `BH1750 Lux` → `bh1750_lux`
  - `Relay 1` → `relay_1`, `DI 1` → `di_1` (already aligned)
  - ELARIS display names (`DS18B20 1`, `SHT3x Temperature`, ...) stay in config metadata, not in
    the MQTT key/slug.
- **Discovery rule (must exist even if generator changes):**
  - `noteDeviceAndMaybePendingIO` / `noteHaDiscoveryEntity` / `noteDeviceConfig` resolve every
    incoming key to the canonical key of the device's config/profile before writing.
  - When the same `(device_id, group_name, canonical key)` arrives from standard topics, ELARIS
    topics or config, it updates the same pending/IO row. Arrival order must not matter.
  - For an ELARIS-managed device (`mqtt_topic_root` set), standard-topic discovery must not create
    pending rows in addition to the config entities.
- **Config publish must be reliable:**
  - `elaris/<dev>/config` is published retained on connect, within the firmware's MQTT payload
    limits (or split/proxied), and ELARIS must tolerate it arriving after first state messages.
  - If config is missing, standard discovery still yields the same canonical keys and no duplicates.

### B. Display name is separate from transport identity

- Persist the transport contract on the device/IO: `mqtt_topic_root`, `command_topic`, `state_topic`.
  These are derived from the firmware topics, **never** recomputed from the mutable display/device name.
- Renaming a card/display name:
  - moves `io`, `pending_io`, `blocked_io`, `device_state`, `events`, `device_site` in one transaction;
  - keeps the old name as an alias for inbound messages;
  - does **not** change `command_topic`, `state_topic` or `mqtt_topic_root`;
  - outbound commands after rename use the same topic as before rename.
- Renaming the device at firmware level (`esphome: name`, regenerated YAML):
  - ELARIS wizard/regeneration updates DB and YAML together (atomic from the user's perspective);
  - a manual firmware rename is detected via MAC/config and merges onto the same card;
  - the active command root switches to the new prefix only once the device announces it (new
    config/standard topic with the new prefix); old root stays aliased for inbound.
- For third-party standard ESPHome entities, discovery stores the real standard `command_topic`
  (`<dev>/<component>/<key>/command`) when the component supports it (switch/number/light/fan/cover).
  If no command topic can be derived, the IO is marked read-only rather than publishing to a
  convention the firmware cannot hear.

### C. Discovery must be bounded and predictable

- Old retained broker history must not flood the Installer silently. Discovery has:
  - a documented allowlist/filter (`ha_discovery_filter` for HA, equivalent scope for standard
    ESPHome topics), and
  - a way to silence discovery (`esphome_autodiscover = 0`), and
  - a clear UI indication of what was auto-discovered vs configured.
- Removing/cleaning broker retained topics is a maintenance action, never required for correctness.

## Invariants — what must never happen

1. One physical entity produces at most one pending row and at most one approved IO row.
2. Same entity arriving via standard + ELARIS + config (any order, any replay) maps to the same
   canonical `(device, group, key)`; never duplicate rows or duplicate dashboard values.
3. A power cycle, reflash, reconnect or retained replay never duplicates cards, pending rows or IO.
4. Renaming a device/display name never loses approved IO, pending rows, state, events, site
   assignment or module mappings.
5. After rename, old name/topic messages still update the same IO; no ghost card is created.
6. After rename, a force command emits the **same MQTT topic** as before rename (unless the device
   itself announced a new firmware root, in which case it emits only the new active root).
7. A third-party ESPHome switch/number/light/fan/cover is controlled through its real standard
   command topic; ELARIS never silently sends an ELARIS-only command topic to non-ELARIS firmware
   (it is either routed correctly or marked read-only).
8. If `elaris/<dev>/config` is missing or late, standard-topic discovery still produces usable,
   non-duplicated entities.
9. Merges and renames are atomic: rows are moved before duplicates are deleted; module mappings
   (linked by `io.id`) survive; no orphaned IO/state/events remain.
10. Retained historical broker topics never produce an unbounded pending flood; discovery scope can
    be limited or disabled, and is documented.
11. Malformed discovery/config payloads write nothing and never partially update existing rows.
12. Concurrent messages during a rename/merge resolve deterministically to the surviving card; the
    transaction never leaves rows split across old and new identities.

## Test plan (to add before implementation)

- **Generator validation:** compile/static test that every generated entity has a single canonical
  key (standard slug == config key) or only one publish channel; config payload is retained and
  within MQTT limits.
- **Discovery ordering (unit + real SQLite):** feed standard + ELARIS + config messages in all
  permutations → exactly one pending row per entity.
- **Real-broker integration:**
  1. Duplicate publish (standard + ELARIS) → one pending row, one state key.
  2. Rename `kc868_a16` → `mhxanostasio` in app → force ON publishes the same topic as before;
     readings from the old prefix still update the IO.
  3. Firmware rename to new prefix + MAC → same card merged; commands switch to new root only
     after announcement.
  4. Third-party switch discovery → approve → force ON publishes `<dev>/switch/<key>/command`.
  5. Retained old history on broker → no flood beyond filter/scope setting.
- **Regression:** keep existing 233 tests green; add tests for each invariant above.

## Decisions — agreed by owner (2026-12-15)

1. **Canonical naming — align names to ELARIS keys (owner delegated to engineer, chosen option).**
   The generator uses the ELARIS key as the canonical standard slug
   (`HT 1` → `ht_1`, `SHT3x Temp` → `sht3x_temp`, `SHT3x Hum` → `sht3x_hum`,
   `BH1750 Lux` → `bh1750_lux`; `Relay 1` → `relay_1`, `DI 1` → `di_1` already match).
   Standard topics remain as a fallback when config is missing, but they map to the same canonical
   `(device, group, key)` so discovery dedupes them. Discovery canonicalization is implemented as
   defense-in-depth even if a misaligned/third-party payload arrives.
2. **Third-party ESPHome — auto-derive standard command topics.**
   When discovery sees a controllable standard component (switch/number/light/fan/cover where the
   standard command topic is known), it records the real standard `command_topic` (e.g.
   `<dev>/switch/<key>/command`) on the pending row so approval produces a working IO. Read-only
   components (sensor/binary_sensor/text_sensor) never get a command topic. If a component has no
   derivable command topic, the IO is marked read-only instead of sending an ELARIS-only topic.
3. **Rename — display only.**
   `esphome_devices.name` / `device_id` is the immutable transport identity (matches the MQTT topic
   contract); the editable card label is `friendly_name` (display name). Renaming a card changes
   `friendly_name` only; `device_id`, `mqtt_topic_root`, `command_topic`, `state_topic`, IO rows and
   module mappings stay untouched, so readings and outbound commands never change. A transport
   rename happens only through the ELARIS firmware/wizard flow (which updates DB + regenerated YAML
   together and keeps the old name as an alias). Manual firmware rename is merged via MAC/config.
4. **Clear retained topics helper — in scope (Engineer tools).**
   Engineer-only UI/endpoint that previews retained topics from the broker (scoped by prefix/device,
   e.g. `homeassistant/#`, `<device>/#`, `elaris/<device>/#`), clearly lists what will be deleted,
   requires explicit confirmation, optionally exports a backup first, and clears only the selected
   topics (empty retained publish). It never touches the database; discovery settings remain the
   primary safety control.
