# Dashboard widget glow-up (SVG dials)

Small, dependency-free SVG widgets shared by module renderers through `public/page/widgets.js`.
They only render HTML/SVG; commands continue to use the existing automation endpoints.

## Widgets

- `W.thermoDial({ temp, setpoint, mode, outputOn, min, max, size })`
  - ring position represents setpoint inside `min..max` (default 5..35 °C), clamped to 0..100%
  - colour follows mode: heating `#f5c842`, cooling `#1d8cff`, off muted
  - centre shows current room temperature when available, otherwise ON/OFF; sub-label shows
    `SET <value>°` (or a caller override)
  - active output gets a soft glow animation
- `W.dialRing({ value, color, label, size })`
  - ring represents 0..100% output; invalid/negative/>100 values are clamped
  - centre shows the rounded percentage and optional label (e.g. `OUTPUT` / `OFF`)

## Invariants

1. Widgets are pure render helpers: no network calls, no timers, no global side effects.
2. Values are clamped and escaped; non-numeric input never produces `NaN` in markup.
3. The existing `-` / `+` setpoint buttons, dimmer slider and Down/Up buttons remain the control
   path; widget markup never changes device command semantics or throttling.
4. Animations are CSS-only and disabled under `prefers-reduced-motion`.
5. No external libraries or build step are added; all styles live in `public/styles.css`.

## Files

- `public/page/widgets.js` — `dialSvg`, `thermoDial`, `dialRing` exported on `window.W`.
- `public/page/modules/thermostat.js` — renders `W.thermoDial` on thermostat cards.
- `public/page/modules/dimming_lighting.js` — renders `W.dialRing` beside dimmer controls.
- `public/styles.css` — dial, control-row, hover and reduced-motion styles.

## Tests

- `tests/unit/ui.widgets.test.js` — SVG generation, clamping, mode colours and escaping.
