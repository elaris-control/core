# Energy Flow & live sparklines

Phase 2 UI polish for the Energy Monitor card, built on existing telemetry only.

## Behaviour

- **Energy Flow SVG** (`W.energyFlow`):
  - Grid node shows live import `watts` (`power_w`), Solar node shows live export `export_w`
    when an `export_w` mapping exists, Home node shows `import + export` (tracked load).
  - Missing or non-numeric readings render `--` with muted nodes; negative values are clamped
    to 0; values >= 1000 W display as kW.
  - Active paths animate with a CSS dash offset only when their power is > 0.
- **24h power sparkline** (`W.sparkline`):
  - Fetches `/api/io/:power_w_io_id/history?hours=24` (existing tiered history endpoint).
  - Uses timestamps when present for true spacing, otherwise index spacing; ignores invalid
    values; shows min–max in W/kW in the header.
- Energy module renderer is loaded from `public/page/modules/energy.js` via
  `page.html`; `page.js` falls back to the legacy renderer if the new module script is absent.

## Invariants

1. Presentation only: no new endpoints, no writes, no device commands, no MQTT publishes.
2. Flow values are derived solely from existing `power_w` / `export_w` / phase telemetry.
3. Missing sensors or history never throw or render `NaN`; card still shows the existing
   statistics and chips.
4. Negative power readings are clamped to 0 for display; raw state is not modified.
5. History endpoint failures degrade silently to "no sparkline".
6. Animations respect `prefers-reduced-motion`.

## Files

- `public/page/widgets.js` — `energyFlow`, `sparkline` helpers exported on `window.W`.
- `public/page/modules/energy.js` — Energy Monitor card renderer.
- `public/page.js`, `public/page.html` — select and load the renderer.
- `public/styles.css` — flow nodes/paths, sparkline card, flow animation.

## Tests

- `tests/unit/ui.widgets.test.js` — clamp/format/flow/svg and sparkline behaviour.
- `tests/unit/ui.energy.test.js` — renderer wiring, history request and graceful degradation.
