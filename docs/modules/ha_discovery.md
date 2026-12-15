# HA Discovery (subsystem spec)

> Target: **full control** for HA-imported entities, not just read-only import.
> Current code (`v0.7.4`) imports `cover` as read-only and `climate` as a temperature sensor only.
> This document is the spec for the change; it is written before the code.

## Why

ELARIS imports entities that Home Assistant already publishes on
`homeassistant/<component>/[<node_id>/]<object_id>/config`. Today a cover cannot be moved and a
climate cannot be set — the engineer sees values but cannot act. The goal is that every imported
entity can be **read and commanded** from the existing engineer "force output" UI, without adding new
IO types or new dashboard widgets.

## Model: one IO row per facet

ELARIS IO rows are simple: one `command_topic`, one `state_topic`, one type (`relay` / `ao` /
`sensor`). HA entities are not: a cover has one command topic with OPEN/CLOSE/STOP payloads, a
climate has separate mode / setpoint / temperature topics.

Therefore one discovery message produces **several facets**, each a normal IO row:

| Facet kind | IO `type` | `group_name` | Has command | Has state |
|---|---|---|---|---|
| read | `sensor` (or `di` for binary) | `tele` | no | yes |
| discrete command | `relay` | `state` | yes (fixed payload) | no |
| analog command | `ao` | `state` | yes (numeric value) | maybe |

No new IO types, no new UI widgets: a discrete command is just a relay that the engineer can force
ON, and ON means "publish this facet's fixed payload".

## Facets per component

### Unchanged (1 facet)

| Component | key | type | group | command | state |
|---|---|---|---|---|---|
| `sensor` | `<key>` | sensor | tele | `command_topic` | `state_topic` |
| `binary_sensor` | `<key>` | di→sensor | tele | `command_topic` | `state_topic` |
| `switch` | `<key>` | relay | state | `command_topic` | `state_topic` |
| `number` | `<key>` | ao | state | `command_topic` | `state_topic` |
| `light` | `<key>` | relay | state | `command_topic` | `state_topic` |
| `fan` | `<key>` | relay | state | `command_topic` | `state_topic` |

### `cover` — 1 read + up to 3 commands

| key | type | group | command_topic | state_topic | payload published on ON |
|---|---|---|---|---|---|
| `<key>` (base key) | sensor (di) | state | — | `state_topic` | — |
| `<key>_open` | relay | state | `command_topic` | — | `payload_open` ‖ `OPEN` |
| `<key>_close` | relay | state | `command_topic` | — | `payload_close` ‖ `CLOSE` |
| `<key>_stop` | relay | state | `command_topic` | — | `payload_stop` ‖ `STOP` |

- The state facet keeps the base key, so an already approved cover keeps its row (no duplicate).
- If the payload has no `command_topic`, only the state facet is created (read-only cover,
  exactly today's behaviour).
- `payload_open` / `payload_close` / `payload_stop` default to the HA defaults.
- State normalisation: `state_open`/`state_opening` → `ON`, `state_closed`/`state_closing` → `OFF`
  (uses `state_open` / `state_closed` from the payload when present, HA defaults otherwise).

### `climate` — read + setpoint + mode

| key | type | group | command_topic | state_topic | value |
|---|---|---|---|---|---|
| `<key>` (base key) | sensor | tele | — | `current_temperature_topic` ‖ `state_topic` | °C (read) |
| `<key>_setpoint` | ao | state | `temperature_command_topic` | `temperature_state_topic` | °C (read/write) |
| `<key>_mode` | sensor | tele | — | `mode_state_topic` | mode text (read) |
| `<key>_mode_heat` | relay | state | `mode_command_topic` | — | publishes `heat` |
| `<key>_mode_cool` | relay | state | `mode_command_topic` | — | publishes `cool` |
| `<key>_mode_off` | relay | state | `mode_command_topic` | — | publishes `off` |

- The temperature facet keeps the base key (today's behaviour: already approved rows are updated).
- A facet is created only when its topic exists in the payload. A climate with only
  `current_temperature_topic` therefore yields exactly one facet — today's behaviour.
- Mode command facets are created only for modes listed in `cfg.modes` (default HA list:
  `off`, `heat`, `cool`, `auto`, `dry`, `fan_only`); we model `heat`, `cool`, `off`.
- The published payload is the mode string itself, as HA expects.
- `climate` payloads can define no topics at all — then nothing is imported (`no_topics`).

## Parsing rules (unchanged)

Order matters — the first failing rule wins:

1. `invalid_json` — payload is not valid JSON.
2. `invalid_payload` — parsed value is not a plain object.
3. `invalid_topic` — fewer than 4 `/` segments.
4. `unsupported_component` — `parts[1]` not in `HA_SUPPORTED_COMPONENTS`.
5. `no_key` — `object_id` → `unique_id` → `parts[len-2]`, empty or literally `config`.
6. `no_device_id` — `device.identifiers[0]` → `parts[2]` (node id) → `parts[2]`.

`key` and `deviceId` are derived once per message; every facet reuses them with a suffix.
All topics go through `String(v || '').trim() || null` — never `''`.

Additional failure reason: `no_topics` — the component would produce no facet at all (e.g. a cover
or climate whose payload defines none of the relevant topics).

## Outputs

Parsed message (pure function result):

```
{ ok: true, component, deviceId, key, friendlyName, entities: [
  { key, group, type, role, commandTopic, stateTopic, payload, edge, haConfig }
] }
```

Every facet carries `ha_config` = the parsed payload plus

```
_elaris: { role, io_type, edge, component?, payload?, payload_on?, payload_off? }
```

`role` is `state` / `entity` / `setpoint` / `mode_state` / `open` / `close` / `stop` /
`mode_heat` / `mode_cool` / `mode_off`. `io_type` is what `approvePending()` uses when the engineer
does not pick a type explicitly. No DB migration is needed — facets reuse the existing
`command_topic`, `state_topic` and `ha_config` columns.

DB layer adds the write result and keeps these fields for consumers (`src/mqtt.js`):

```
{ ok: true, reason: 'pending_upserted' | 'approved_updated',
  deviceId, component, entities[], stateTopics[], oldStateTopics[],
  key, group, commandTopic, stateTopic, oldStateTopic, haConfig }   // legacy first-facet view
```

`oldStateTopics` are the previously stored `state_topic`s that are no longer used; `mqtt.js`
unsubscribes them.

Deletion returns `{ ok: true, stateTopics: [...], stateTopic }` — the legacy single-topic field is
still present.

## Publishing rules

- A facet with `_elaris.payload` publishes **that exact string** on ON, regardless of its IO type.
- ON → publish payload. **OFF publishes nothing** (`edge: true`) and is reported as
  `{ ok: true, skipped: true, reason: 'edge_command' }`.
- Plain HA switch/light/number entities: publish `payload_on` / `payload_off` when the discovery
  payload defines them, otherwise the current `ON` / `OFF` / numeric value.
- Anything without HA metadata (`esphome_*`, ELARIS custom devices) keeps today's behaviour exactly.

## Identity and deletion

- Pending identity becomes `(ha_discovery_topic, key)` — sibling facets share the topic and differ
  by key, so several rows can belong to one discovery message without collisions.
- Removing an entity (`homeassistant/.../config` with empty payload) deletes **all** pending facets
  of that topic and clears `command_topic` / `state_topic` on **all** approved facets, but never
  deletes the approved IO rows.
- Discovery results become arrays: `entities[]`, `stateTopics[]`, `oldStateTopics[]`. The MQTT layer
  subscribes/unsubscribes each entry. Legacy single facets keep the same top-level fields as today.

## Invariants — what must never happen

1. No row for an unsupported or malformed entity: every `ok: false` writes nothing.
2. A cover's `_open` / `_close` / `_stop` relay publishes only its own fixed payload — never `ON`
   and never another facet's payload.
3. A `_stop` (or any edge facet) never publishes on OFF — no phantom commands on toggle-off.
4. An approved IO is updated in place; never duplicated by a later discovery message.
5. Changing `device_id` / `group` / `key` for the same `ha_discovery_topic` replaces rows inside one
   transaction; siblings are never deleted by a sibling update.
6. A removed discovery entity never deletes approved IO rows.
7. A non-HA IO (`elaris_*`, `esphome_*`) is never affected by the payload mapping.
8. A climate facet is only created when its topic exists — no empty-topic rows.
9. `ha_config` with unparsable JSON yields `null` in `listHaStateTopics()`, never a throw.

## Delta from `v0.7.4` (explicit)

| Area | Before | After |
|---|---|---|
| `cover` | read-only `di`, no command topic | state facet + open/close/stop relays |
| `climate` | temperature sensor only, mode topic stored but unreachable | temperature + setpoint + mode read + 3 mode relays |
| discovery result | one entity | array of facets (legacy fields kept) |
| pending identity | `ha_discovery_topic` | `(ha_discovery_topic, key)` |
| publish payload | normalised ON/OFF by IO type | HA facet payload wins, OFF is a no-op for edges |
| `mqtt.js` | subscribes one state topic | subscribes every facet state topic; payload normalisation moved into the discovery module |
| schema | — | **no migration** — facets reuse `command_topic`, `state_topic`, `ha_config` |

## Non-goals (phase 1)

- New dashboard widgets/buttons for covers or thermostats (control goes through the existing
  engineer force-output flow). Modules can map to the new facet keys later
  (e.g. `awning.relay_open` ← `<cover>_open`).
- Position/percentage covers (`position_topic`, `set_position_topic`).
- Fan speed / swing / preset modes on climate.
- `value_template` evaluation (Jinja2 stays unsupported).

## Test plan

`tests/unit/ha_discovery.test.js` (pure):

1. Facet table: one case per component, including cover with/without `command_topic`, climate with
   only `current_temperature_topic`, and climate with all topics.
2. Payload defaults and mode filtering (`modes`).
3. Key/device-id derivation and each failure reason in order.
4. Whitespace/empty topic values → `null`.
5. `normalizeHaStatePayload`: payload_on/off, cover state defaults, JSON `{ state }`, climate mode
   text, `value_template` passthrough.

`tests/unit/engine.ha-publish.test.js`:

6. Facet relay publishes its fixed payload on ON, nothing on OFF.
7. Edge commands are re-sent even when the previous value matched.
8. Numeric setpoint for `ao`.
9. Plain switch publishes `payload_on` when defined.
10. A non-HA IO keeps ON/OFF behaviour; corrupt `ha_config` falls back to it.

`tests/integration/ha_discovery.db.test.js` (real SQLite):

11. One cover message → 4 pending rows sharing the topic, different keys.
12. Approving one facet leaves the siblings pending; facet type wins over the component default.
13. Empty payload deletes all pending facets of the topic and clears approved routing.
14. Re-publishing the message updates rows instead of duplicating them.
15. `listHaStateTopics()` returns one state topic per entity, approved winning over pending.
16. Unsupported components write nothing.
