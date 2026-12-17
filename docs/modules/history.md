# History (charts, rollups and CSV export)

The History page (`public/history.html`) shows per-IO time series from `/api/io/:id/history`
using tiered rollups where available.

## Classification and tiers

- Numeric IOs: `sensor`, `analog`, `ai`, `ao`, `analog_out`, `analog_output`, `analog_input`,
  `dimmer`, `pwm`, `number` — except binary-pattern sensors (e.g. `di_*`, `_call`, `switch`,
  `button`, `pir`).
- Binary IOs: relays/DO, DI, switches, binary sensors and legacy `sensor` rows with binary keys.
- Tier picker by request hours:
  - `<= 2h` → raw events
  - `2h–48h` → `5m` rollups
  - `48h–720h` → `1h` rollups
  - `> 720h` → `1d` rollups
  - fallback: raw events when no rollups exist.
- `group_name = 'tele'` is the normal ELARIS telemetry group for sensors and must **not** force
  a sensor to binary.

## UI features

- Range buttons: `6h`, `24h`, `2d`, `7d`, `30d`, `90d`; selection + IO list saved in
  `localStorage` (`elaris_history_sel`); deep link `?io=<id>`.
- Numeric cards: Now / Min / Max / Avg with inferred units when `io.unit` is missing
  (temperature °C, humidity %, lux lx, AO/dimmer %).
- Binary cards: Current / Active % / Transitions with step chart.
- Source badge and stats label show `5m rollup`, `1h rollup`, `1d rollup`, or `Raw events`.
- Per-chart **CSV** button exports `timestamp_iso,unix_ms,value[,unit]` for the loaded range;
  numeric values are rounded to max 4 decimal places (trailing zeros trimmed).
- Hover tooltip uses the same numeric formatting/unit as the card.

## Invariants

1. History is read-only: no writes to IO state or automation.
2. Access check per IO remains enforced (`getIoSiteRef` / `canAccessSiteRef`).
3. Numeric telemetry sensors must return real measured values, never coerced `0/1`.
4. Binary IOs stay step charts and never use numeric rollups.
5. CSV export uses only points already loaded for the current chart/range.
6. Missing rollups degrade to raw events; empty ranges show a clear empty state.

## Files

- `src/history_utils.js` — shared classification and bucket picker.
- `src/api/io_routes.js` — `/api/io/:io_id/history`.
- `src/history_rollups.js` — builds rollups for numeric IOs (including telemetry sensors).
- `public/history.html` — charts, stats, source labels, units, CSV export.

## Tests

- `tests/unit/history.utils.test.js` — classification and tier selection.
- `tests/integration/history.routes.test.js` — real SQLite history route: raw numeric telemetry,
  5m/1h/1d rollups, binary relay fallback.
