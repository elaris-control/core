# ESPHome Onboarding UX (subsystem spec)

> Spec-first plan for the next ESPHome UX increment, aligned with the invariants in
> `docs/modules/esphome_safety.md`. Status: parts 1 (discovery settings UI), 2 (Detect board
> UI) and 3 (API encryption key in generated YAML + rotation endpoint) implemented;
> parts 4–5 specified, pending implementation.

## 1. Discovery settings UI

- Engineer endpoint `GET /api/esphome/discovery-settings` returns:
  `{ ok, ha_discovery_filter, esphome_autodiscover }`.
- `PATCH /api/esphome/discovery-settings` accepts either/both fields:
  - `ha_discovery_filter`: string or array; split on commas, trim tokens, drop empty,
    join with `, `; max 500 chars; empty value deletes the setting (= import all).
  - `esphome_autodiscover`: boolean-ish; stored as `'1'` / `'0'` in `app_settings`.
- Validation happens before any write (no partial save on invalid input).
- Changes apply immediately because the MQTT pipeline reads these settings per message.
- UI: Admin → Runtime card “ESPHome Discovery Settings” (checkbox + allowlist input + Save).
- Settings are not secrets; they never require restart.

## 2. Detect board (read-only probe + catalog)

- Tools button “Detect board” on the ESPHome page opens a read-only panel.
- Panel shows:
  - `GET /api/esphome/ports/probe` results per serial port: chip / family / MAC / flash size
    or a clear error per port (empty list when no USB board is attached);
  - searchable `GET /api/esphome/device-catalog?q=&limit=` results (title, name, link).
- Never flashes, never writes YAML, never touches the DB.

## 3. Generated `api:` block with encryption key (implemented)

- Every generated/imported device gets a stable API encryption key stored in
  `esphome_devices.encryption_key` (generate when missing; reuse on later regenerations;
  explicit rotate action only).
- Generated YAML contains:
  ```yaml
  api:
    encryption:
      key: "<base64 key>"
  ```
- `resolveConfig()` reuses the stored key or generates one for preview; `persistInstallState()`
  persists it on the device row. `POST /api/esphome/devices/:id/rotate-api-key` (engineer) rotates
  explicitly and returns the new key for reflashing. Native import keeps storing its key.
- The key is used by the native import/session layer and is never logged in plaintext;
  the regular device list endpoint does not select it.
- Migration: existing devices receive a key and an `api:` block on their next YAML
  regenerate + OTA; existing native-imported devices keep their stored key.

## 4. Device management polish (pending)

- Display names (`friendly_name`) shown everywhere a pending/device list renders, while
  `device_id` stays the technical transport identity.
- Bulk approve for filtered pending rows (e.g. approve all sensors of a device) using the
  same `approvePending` path/types as individual approval.
- Rename stays display-only (invariant from `esphome_safety.md`).

## 5. Native discovery (pending)

- Discover `_esphome._tcp` mDNS hosts on the LAN; show hostname/IP/version/MAC; one click
  prefills the native import form. Discovery never auto-imports; user confirms.
- Discovery is read-only, bounded in time, and does not replace MQTT/discovery paths.

## Invariants

1. Saving discovery settings never restarts the app/MQTT and never partially applies.
2. An empty `ha_discovery_filter` allows all HA entities; a non-empty list admits only matches.
3. `esphome_autodiscover = 0` prevents creation of new cards/pending rows from unknown
   standard-topic devices.
4. Detect-board actions are strictly read-only (no flash, no YAML, no DB writes).
5. API encryption keys are stable per device, present in generated YAML, never logged, and
   never exposed by list endpoints.
6. Bulk approval produces the same rows/types as individual approval and respects
   read-only/blocked rules.
7. mDNS discovery never writes to the DB without explicit user confirmation.
