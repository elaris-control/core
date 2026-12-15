# ESPHome Onboarding UX (subsystem spec)

> Spec-first plan for the next ESPHome UX increment, aligned with the invariants in
> `docs/modules/esphome_safety.md`. Status: all parts implemented — discovery settings UI,
> Detect board UI, API encryption key + rotation, friendly names + bulk approve, and mDNS
> native host discovery with one-click prefill.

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

## 4. Device management polish (implemented)

- Display names (`friendly_name`) shown everywhere a pending/device list renders
  (`device_friendly_name` on `/pending-io` and `/entities`, Entities filter/rows and Installer
  rows/filter), while `device_id` stays the technical transport identity.
- Bulk approve for filtered pending rows: Installer button "Approve filtered (N)" runs each
  visible row through the same approve endpoint/payload (type/name/zone/source), reports
  ok/failed counts, and reloads once. Read-only/blocked rows fail per-row via the existing API.
- Rename stays display-only (invariant from `esphome_safety.md`).

## 5. Native discovery (implemented)

- `GET /api/esphome/native-discovery` (engineer) runs zeroconf from the ESPHome venv to browse
  `_esphome._tcp.local.` and `_esphomelib._tcp.local.` (bounded wait, hard timeout); returns name, hostname, addresses,
  port, MAC, version, platform, board, friendly_name.
- External Native Import panel has “Scan LAN” + per-host “Use” that prefills the form
  (device name, friendly name, hostname, IP, API host/port). Discovery never auto-imports;
  user still clicks Probe/Connect/Import.
- Discovery is read-only and does not replace MQTT/discovery paths.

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
