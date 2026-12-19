# Modules page Advanced settings sections

The module settings panel (Modules page, `modules.html`) shows the everyday settings first and
puts secondary/tuning settings into one shared collapsible **Advanced** section per module card.

## Behaviour

- Every module card's `Setpoints` panel renders two areas:
  - **Basic settings** — flat rows, grouped with small section titles when a module has more than
    one basic group (for example `Basic` + `Heat Sources` on the hydronic manager).
  - **Advanced** — a single collapsed `<details class="sp-advanced">` with a caret, an
    `Advanced` label and a pill with the number of hidden settings. Opening it shows the
    remaining rows, separated by their original group titles.
- The Advanced section is closed by default. Its open/closed state is remembered per module
  instance for the current page session (`window._spAdvOpen`), so saving a setting or a card
  re-render does not collapse it again.
- When every visible setting is basic (or a module has only a couple of fields), no Advanced
  toggle is rendered.
- If a module's settings are all advanced (for example only `test_mode` exists), they fall back
  into the basic area so the panel is never empty.
- `smart_lighting` uses the same shared renderer inside its custom card panel (feature toggles
  stay basic; thresholds, durations and routine outputs go to Advanced).

## Classification rules

The split is metadata-driven and shared in `public/modules.shared.js`:

1. `sp.advanced === true` forces a setpoint into Advanced; `sp.advanced === false` forces Basic.
2. Otherwise, when the module declares `groups`, the group controls the level:
   - `open: true` → Basic;
   - `open: false` → Advanced.
3. Setpoints in a basic/general group (or ungrouped) are Basic unless flagged `advanced: true`.
4. `TEST_MODE_SETPOINT` in `src/modules/common.js` is always `advanced: true`, so test mode is
   hidden under Advanced for every module and is no longer dropped on grouped modules.
5. Equipment-protection settings stay visible: `min_run_time` and `min_off_time` are Basic on
   every thermostat family module (explicit `advanced: false` on `zoned_thermostat` timers so
   they render alongside Basic even though its `Timers` group is closed).
6. Existing visibility filters still apply before the split: `requires`, `requiresAny`,
   `requires_absent`, and thermostat zone mapping checks. Zone filters only apply to modules
   that declare `zone_N_*` thermostat inputs (irrigation zone names/durations stay visible).

## Basic vs Advanced summary

| Module | Basic | Advanced |
|---|---|---|
| `basic_thermostat`, `call_thermostat` | mode, setpoint, hysteresis, min run/off timers | test mode |
| `thermostat`, `advanced_thermostat`, `zoned_thermostat` | mode, setpoint, hysteresis, min run/off timers (+ zoning/pumps on thermostat) | per-zone overrides, window, pre-heat, holiday, humidity, test mode |
| `lighting` | mode | motion, lux, dimmer, schedule, switch, lux dimming, test mode |
| `smart_lighting` | adaptive brightness, follow-me, sunrise, sleep toggles | thresholds, levels, timeouts, routine times/outputs, test mode |
| `awning` | wind/rain/lux thresholds, travel time, deploy position | gust protection, night retract, test mode |
| `dimming_lighting` | step | double-tap levels, test mode |
| `basic_light`, motion/daylight/scheduled light families | switch type, thresholds, schedules, timeouts | test mode |
| `interlocked_switches` | input type, debounce | test mode |
| `staircase` | OFF timer | test mode |
| `energy` | flat tariff, reset hour | TOU tariff, export, budget, alerts, test mode |
| `load_shifter` | shed/restore thresholds, global min shed | per-load options, soft shedding, grid signal, test mode |
| `presence_simulator` | armed | timing, evening/TV, radio, awning, smart arming, vacation, test mode |
| `water_manager` | alert cooldown | sensor labels, ghost flow, pressure, re-arm, meter, gradual leak, safety resets, test mode |
| `irrigation` | schedules, zones, lockouts | cycle & soak, ET estimation, flow monitoring, test mode |
| `hydronic_manager` | topology, mode, buffer/supply, source types | cascade, faults, PI, weather curve, solar, cooling, anti-condensation, backup, test mode |
| `pool_spa` | filtration schedules/speeds, pool target | sources, faults, solar, antifreeze, backwash, lights, dosing, spa, chemistry, test mode |
| `maintenance` | equipment 1 | equipment 2-4, test mode |
| `solar` | basic DT thresholds, inverter/speed group | pump timers (when no speed output), heater, backup, test mode |

## Invariants

1. No setpoint is hidden or dropped by the Basic/Advanced split; every visible setpoint renders
   in exactly one area.
2. Existing `sp_<instId>_<key>` input ids and `saveSP()` calls are unchanged.
3. No API, DB, engine or MQTT changes are required; this is a presentation-only change plus
   metadata flags on module definitions.
4. `test_mode` remains available on every module (Advanced section) and writes through the same
   settings PATCH endpoint.
5. Closed Advanced sections must not run when refreshing a card; state is stored client-side
   only.

## Files

- `public/modules.shared.js` — `isSetpointAdvanced`, `buildSetpointSections` and visibility
  helpers.
- `public/js/modules/wizard.js` — `renderSetpointSectionsHtml`, open-state helper and the
  generic card `enrichCard` integration.
- `public/js/modules/mod_smart_lighting.js` — uses the shared renderer in its custom panel.
- `public/modules.html` — `.sp-advanced`, `.sp-adv-*`, `.sp-basic-group-title` styles and cache
  busting.
- `src/modules/common.js` — `TEST_MODE_SETPOINT.advanced = true`.
- `src/automation/*.js` — `advanced: true` flags on secondary setpoints for modules without
  `groups`, and `zoned_thermostat` zone groups fixed to `zone_N`.

## Tests

- `tests/unit/ui.modules-advanced.test.js` — classification across modules, zone/conditional
  filters, Basic/Advanced markup, open-state memory and full setpoint partition checks.
