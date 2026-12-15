# ESPHome Discovery & Approval Workflow (subsystem spec)

> How an already-flashed board appears in the Installer and becomes an approved IO row.
> Records the workflow fixes made in v0.7.4 (audit `docs/ESPHOME_AUDIT.md`).

## Discovery sources

| Source | What arrives | Registry | Pending discovery |
|---|---|---|---|
| ELARIS config | `elaris/<dev>/config` JSON | created on retained replay (`seen`) or live (`online`) with `createIfMissing` | entities listed in the config |
| Standard ESPHome topics | `<dev>/status`, `<dev>/<sensor\|binary_sensor\|switch\|text_sensor>/<key>/state` | unknown device gets a card on first contact | yes, unless the device is ELARIS-managed |
| HA MQTT discovery | `homeassistant/<component>/.../config` | `seen` card created with `createIfMissing`, `mqtt_topic_root` NULL | facets, see `docs/modules/ha_discovery.md` |
| ESPHome native API | manual import (IP + port + PSK) | card created/updated; MAC persisted | entities from the session |

### Rules

- `mqtt_topic_root` means "speaks the ELARIS topic scheme". Managed devices have
  `elaris/<dev>`; third-party ESPHome devices discovered from standard topics keep it `NULL`
  so pending discovery is not skipped.
- `esphome_autodiscover = 0` (app setting) disables creating cards/pending rows from standard
  ESPHome topics for unknown devices. Default: enabled.
- Retained replays create a card only when the caller passes `createIfMissing`; the card gets
  `status = 'seen'` and `last_seen_at = NULL`. A live message moves it to `online` with
  `last_seen_at` set.
- A card deleted by the engineer (`deleted_at` set) is not revived by a retained config/status
  replay.
- HA discovery allowlist: app setting `ha_discovery_filter` (comma list) matched against device
  id / key / topic; empty or unset = import everything.

## Approval

- Pending identity is `(device_id, group_name, key)`. `normalizePendingRowsForDevice()` rewrites
  rows to canonical positions while keeping the full row (`command_topic`, `state_topic`,
  `ha_component`, `ha_config`, `ha_discovery_topic`, `source`, `site_id`).
- `GET /api/pending-io` is **read-only**: it canonicalises rows for display and never purges.
  It adds `suggested_type` from `ha_config._elaris.io_type`, falling back to
  `state → relay`, `tele → sensor`.
- Installer UI preselects `suggested_type`, offers `sensor / relay / ao`, and sends `site_id`.
- `approvePending()` type resolution: explicit `type` → facet `_elaris.io_type` →
  `HA_COMPONENT_TYPE[component]` → `sensor`. The upsert is keyed by
  `(device_id, group_name, key)` and uses `COALESCE` so `command_topic`, `state_topic`,
  `ha_config` and `ha_discovery_topic` are never dropped. Only the approved pending row is
  deleted; sibling facets stay pending.
- Re-publishing a discovery message updates an already approved IO row's routing in place.
  Removing the HA entity clears routing but keeps the approved IO row (see `ha_discovery.md`).

## Read-only probe / catalog endpoints (legacy flash untouched)

- `GET /api/esphome/ports/probe` — `esptool flash_id` on ports returned by `listPorts()`:
  chip / family / MAC / flash size. Hard timeout, stdin closed.
- `GET /api/esphome/boards` — board list from the installed ESPHome package, cached 1 h.
- `GET /api/esphome/device-catalog` — ESPHome's own device catalog from GitHub, cached in memory
  and on disk (`data/esphome/`), works offline from cache.
- None of them flash, write YAML or touch the database. The legacy `/api/esphome/flash` path
  stays the default and is unchanged.

## Invariants — what must never happen

1. `GET /pending-io` never deletes or mutates rows other than canonicalising pending rows, and
   canonicalisation never drops discovery metadata (P0-A/P0-B).
2. Approving a pending entity never drops `command_topic`, `state_topic`, `ha_config` or
   `ha_discovery_topic`, creates/updates exactly one `io` row per `(device, group, key)`, and
   never removes sibling pending facets.
3. Repeated retained discovery/config/standard messages never duplicate a device card, pending
   row or approved IO row.
4. A third-party ESPHome device (standard topics only) appears in the Installer automatically
   with pending rows and `mqtt_topic_root IS NULL`.
5. With `esphome_autodiscover = 0`, an unknown device on standard topics writes no card and no
   pending rows.
6. A retained config/discovery replay after a DB reset/restore recreates the card (`seen`,
   `last_seen_at NULL`) so a later maintenance purge cannot orphan its rows (P0-C/P0-D).
7. Orphan purging never runs as part of a read/GET; it is a maintenance action only.
8. A device deleted by the engineer is not revived by a retained config/status replay.
9. When `ha_discovery_filter` is non-empty, a non-matching HA entity writes nothing.
10. Probe/boards/device-catalog endpoints never flash, never write YAML, never write to the DB.

## Test plan / coverage

- `tests/unit/entities.pending-routes.test.js` — read-only GET, metadata survives, suggested type.
- `tests/integration/esphome.registry.test.js` — retained replay card, no duplicates, online
  transitions, deleted card not revived, third-party `mqtt_topic_root` NULL.
- `tests/integration/ha_discovery.db.test.js` — facet pending rows, approve, delete, metadata.
- `tests/unit/mqtt.autodiscover.test.js` — `esphome_autodiscover` setting parsing.
- `tests/unit/esphome.device-probe.test.js` / `tests/unit/esphome.device-catalog.test.js` —
  read-only endpoints.
- `tests/integration/mqtt.broker.test.js` — end-to-end over a real embedded broker (Aedes):
  1. HA cover discovery → pending rows → pending list load → approve keeps `command_topic` /
     `state_topic`, and a HA state message updates the cached state.
  2. Rename keeps approved IO; a replayed old-name topic lands on the renamed card.
  3. A third-party ESPHome YAML publishing standard topics appears by itself with pending rows;
     `esphome_autodiscover = 0` suppresses unknown devices.
