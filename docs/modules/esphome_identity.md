# ESPHome Identity (subsystem spec)

> One physical device = one card, regardless of renames, MAC identifiers, retained replays
> or duplicate discovery paths. This spec records the identity layer added in v0.7.4.

## Why

MQTT topics carry the device **name**, while Home Assistant (and the ESPHome native API) often
identify the same hardware by **MAC**. Without an alias layer a rename orphans every approved IO
row, and a HA discovery message with a MAC identifier creates a second card for the same board.
The canonical key stays the device name (changing the storage primary key is not worth it while
topics are name-based); the alias layer makes identity independent of the current name.

## Model

### `device_aliases` table (migration `device_aliases_v1`)

| Column | Meaning |
|---|---|
| `alias` | lowercased alias (old name, MAC); PRIMARY KEY |
| `device_id` | canonical card name |
| `kind` | `name` \| `rename` \| `mac` |
| `created_ts` | epoch ms |

The migration seeds MAC aliases for existing `esphome_devices` rows that already have a
`mac_address`. Every alias is stored lowercased; MACs are normalized to lowercase `aa:bb:cc:dd:ee:ff`.

### Pure helpers — `src/esphome/device_identity.js`

- `isMacAddress(value)` / `normalizeMac(value)` — accepts `:` or `-`, returns lowercase colon form.
- `setAliasRow(db, alias, deviceId, kind)` — upsert; refuses empty/same-as-target aliases.
- `renameDeviceIdRows(db, from, to)` — moves rows in `io`, `pending_io`, `blocked_io`,
  `device_state`, `events`, `device_site` with `UPDATE OR REPLACE` inside one transaction, then
  records the old name as a `rename` alias.
- `renameDevice(db, from, to)` — wraps `renameDeviceIdRows` and updates `esphome_devices.name`
  atomically.

### Canonical resolver — `resolveDeviceId(candidate)`

Resolution order:

1. live card (`deleted_at IS NULL`) by exact name (case-insensitive);
2. live card by MAC (`mac_address`);
3. alias table → the alias target (resolved to a live card name when present);
4. the raw value unchanged.

Every ingestion path goes through it: `noteDeviceConfig`, `noteDeviceAndMaybePendingIO`,
`noteHaDiscoveryEntity`, `upsertEspHomeRegistry`, `touchEspHomeRegistry`, `updateEspHomeIdentity`,
`findEspHomeRegistry`, `renameEspHomeDevice`.

### Rename, merge, MAC

- `renameEspHomeDevice(oldName, newName)` resolves the old name first, then calls `renameDevice`.
- When a card learns its MAC (`upsertEspHomeRegistry` with `macAddress`, `updateEspHomeIdentity`)
  the normalized MAC is stored as a `mac` alias to that card.
- HA discovery whose `device.identifiers[0]` is a MAC resolves to the existing card and persists
  the MAC there instead of creating a new card.
- Duplicate cleanup (`_cleanupEsphomeDuplicatesForCanonical`, `purgeEsphomeSameMacDuplicates`)
  moves rows of the duplicate card to the surviving card **before** deleting/soft-deleting it;
  `_repointEsphomeChildren` moves generated configs, install jobs and overrides.
- Native import persists the MAC from the session payload.

## Invariants — what must never happen

1. A rename never loses approved IO, pending rows, state, events or site assignment.
2. After a rename, the old name (or a retained topic using it) never creates a second card or
   orphan `device_id`; it always resolves to the renamed card.
3. The same hardware never gets two live cards because one path used its MAC and another its
   name; a MAC identifier always attaches to the existing card.
4. A duplicate merge never deletes rows of the duplicate before moving them to the surviving card.
5. Renaming to the same name, or with an empty name, is a no-op and never throws.
6. A card soft-deleted by the engineer is not revived by alias resolution or by a retained
   config/status replay.
7. Alias keys are case-insensitive; MAC aliases are always stored lowercased with `:` separators.
8. No table is ever keyed by an alias: an alias only points to the canonical card.

## Test plan / coverage

- `tests/unit/device-identity.test.js` — MAC parsing, alias upsert, row move.
- `tests/integration/device-alias.test.js` — MAC alias, rename keeps IO, old name routes pending
  rows to the canonical card, HA MAC identifier resolves.
- `tests/integration/ha_identity.test.js` — HA identifier MAC vs name, allowlist.
- `tests/integration/esphome.identity-merge.test.js` — duplicate merge moves IO/pending/state.
- `tests/integration/mqtt.broker.test.js` — end-to-end rename over a real broker (embedded Aedes):
  approved IO follows the rename and a replayed old topic lands on the new card.
