# Floor Plan (interactive per-site map)

A lightweight, no-build per-site floor plan page (`public/floorplan.html` + `public/js/floorplan.js`)
that places approved site IOs on optional per-floor background images, draws decorative shapes
and shows their live state.

## Layout model (version 2)

Layout per site is stored in `app_settings` under `floorplan:<site_id>` via
`GET /api/floorplan/:site_id` and `PUT /api/floorplan/:site_id` (PUT requires engineer access
and site access).

```json
{
  "version": 2,
  "floors": [
    {
      "id": "floor-1",
      "name": "Ground Floor",
      "background": "data:image/jpeg;base64,... or null",
      "bg_fit": "stretch | contain | cover",
      "markers": [{ "io_id": 7, "x": 0.25, "y": 0.75, "label": "Kitchen light" }],
      "scenes": [4, 9],
      "shapes": [
        { "id": "shape-1", "type": "room", "x": 0.1, "y": 0.1, "w": 0.3, "h": 0.25, "label": "Kitchen", "color": "#1d8cff" },
        { "id": "shape-2", "type": "label", "x": 0.5, "y": 0.5, "label": "Hall", "color": "#94a3b8" },
        { "id": "shape-3", "type": "line", "x1": 0.2, "y1": 0.2, "x2": 0.8, "y2": 0.2, "color": "#94a3b8" }
      ]
    }
  ]
}
```

- Limits: max 8 floors, max 200 markers, 80 shapes and 20 scene ids per floor, max 240 KB per
  background data URL, max 900 KB serialized layout (413 `layout_too_large`). Express JSON body
  limit is 1 MB.
- `bg_fit` defaults to `stretch` (legacy behaviour); `contain` keeps proportions, `cover` crops.
- `scenes` are scene ids shown as quick-action chips for that floor; missing/deleted scenes are
  skipped client-side. Activating a scene uses the existing `POST /api/scenes/:id/activate`
  endpoint and its login/site permissions (no new privilege).
- Legacy version 1 layouts (`{ version: 1, title, background, markers }`) are migrated on
  read/sanitisation into a single floor named after `title`.
- All coordinates are normalised `0..1` relative to the floor stage; floor ids and shape ids are
  safe slugs (`[a-z0-9_-]`, max 40 chars) and unique per scope.
- Shape `color` is a `#rrggbb` hex value or `null`; any other text/CSS is dropped.

## Behaviour

- **Floors:** tabs switch between floors. Edit mode can add, rename, duplicate and remove floors
  (at least one floor always remains). Each floor has its own background, fit mode, markers,
  shapes and scene buttons.
- **View mode:** markers show icon, label, live value (relay/DO ON/OFF, cover Open/Closed,
  AO/dimmer %, climate setpoint °C, sensors with inferred units), override/stale badges, and
  refresh every 5s from existing `/api/devices/:id/state`. Tap a marker for the control popover.
- **Live status overlay:** active alarm-like inputs (leak/smoke/gas/alarm/fire/carbon/etc.) pulse
  red with an `ALERT` badge; other active binary inputs get an amber ring; climate markers show
  heating/cooling ring from the sibling mode state. A `STALE` badge appears after 120 s without
  state; `FORCED` shows active engine overrides.
- **Rooms:** room shapes show a live summary of markers spatially inside them (average
  temperature/humidity, lights on/total, alert count). Tap a room in view mode to open a room
  popover listing its devices; tapping a device opens the normal marker popover.
- **Scenes:** per-floor scene chips (configured in edit mode from the site scenes). Clicking
  activates the scene via the existing scenes API; all authenticated users allowed by scenes API
  can use them.
- **History sparkline:** numeric sensor/AO popovers show a small 24h sparkline from
  `/api/io/:id/history?hours=24` (degrades silently if unavailable).
- **Undo/Redo & multi-select:** edit mode keeps up to 40 layout snapshots (Ctrl+Z / Ctrl+Y or
  toolbar buttons). Shift+click selects multiple markers, dragging moves the selection, arrow
  keys nudge selected markers (Shift = larger step), Delete removes selected markers. Duplicate
  floor clones background/markers/shapes/scenes with a new floor id.
- **Site selector & kiosk:** topbar site dropdown switches site (reloads layout/IO/scenes and
  persists the active site). Kiosk button / `?kiosk=1` uses the shared kiosk mode (wake lock,
  fullscreen, hides edit controls); double-click a marker in view mode zooms to it.
- **Popup controls** (engineer only; commands use existing `POST /api/devices/:id/command`):
  relay/DO toggle; AO/dimmer 0–100% slider; cover Open/Stop/Close (HA cover command facets);
  climate setpoint slider (7–35 °C, 0.5 step, or `min_temp`/`max_temp` from discovery) and mode
  buttons when present; sensors are read-only. Popover shows last update time and active
  override state, plus a link to `/history.html?io=<io_id>`.
- **Zoom/pan:** mouse wheel, +/−/reset buttons, drag on empty stage to pan, two-finger pinch on
  touch. Zoom is clamped (1×–4×) and is client-side only (not saved in the layout).
- **Edit mode** (engineer/admin): rename floor, upload/remove background image (compressed
  locally client-side), search and add site IOs, drag markers (with optional grid snap), edit
  marker labels, remove markers. Add/move/resize rooms, move text labels, move line endpoints,
  edit shape label/colour, remove shapes. Save or cancel with confirmation when dirty.
- **Touch drag fix:** dragging a marker must not re-render/destroy the captured pointer element
  during pointerdown; selection is applied in place.
- **Orphan markers:** markers whose `io_id` no longer exists in the site IO list are marked
  orphaned in edit mode (shown in the placed list so they can be removed) and are not rendered
  in view mode.
- **Bulk action:** engineer "Lights off" button turns off all light-like output markers
  (relay/DO/switch/AO/dimmer) on the current floor after a confirmation; it reports failures
  (e.g. forced overrides) without aborting silently. No automation state is mutated.
- **Keyboard:** in edit mode (not while typing in an input): Ctrl/Cmd+Z undo, Ctrl+Y / Ctrl+Shift+Z
  redo, arrow keys nudge selected markers, Delete/Backspace removes selected markers; Escape
  closes the popover. In view mode double-click a marker to zoom on it.
- **Deep link:** `/floorplan.html?io=<io_id>` switches to the floor containing that marker and
  opens its popover (graceful no-op when not found).
- **Export/Import/Copy:** engineer can export the layout as JSON, import a v1/v2 JSON layout
  (sanitised client-side for preview and server-side on save), and copy the current layout to
  another accessible site.
- Site IOs are loaded from existing `GET /api/history/site/:site_id` (extended with
  `ha_config` so HA cover/climate facets can be recognised).

## Invariants

1. Views are presentation only until an explicit output command is sent; no automation/engine
   state is mutated by layout editing, shapes, floors, import or copy.
2. Layout writes require engineer access AND site access; reads require login + site access.
3. Background must be a `data:image/(png|jpeg|webp);base64,...` URL and layout size is capped
   server-side (413 `layout_too_large`); limits drop or clamp invalid data instead of throwing.
4. Marker coordinates are clamped to 0..1; duplicate/invalid `io_id`s are dropped. Shape
   coordinates are clamped and room width/height kept inside the stage.
5. Existing device command permissions and safety guards apply unchanged (e.g. DI read-only,
   non-engineer commands, override blocks still reject). Scene chips only call the existing
   scenes activation endpoint.
6. Missing site IOs/state/history/scenes degrade gracefully without breaking the page.
7. Old v1 layouts must still load correctly as a single floor.
8. Undo/redo restores only layout state; it never changes automation/device state. Unknown shape
   types, invalid colours/scene ids and non-finite coordinates are dropped/clamped server-side.

## Files

- `src/floorplan_utils.js` — pure v2 layout sanitisation/migration/clamping.
- `src/api/floorplan_routes.js` — `/api/floorplan/:site_id` GET/PUT.
- `src/bootstrap/routes.js` — route mount.
- `src/api/io_routes.js` — site IO list includes `ha_config`.
- `public/js/floorplan_helpers.js` — pure UI helpers (layout normalise, IO classification,
  value formatting, snap/zoom, cover/climate facet resolution, light collection).
- `public/js/floorplan.js` — page logic (floors, markers, shapes, zoom/pan, popover, import/export).
- `public/floorplan.html` — page markup/styles.
- Sidebar links in `index.html`, `page.html`, `history.html`.

## Tests

- `tests/unit/floorplan-utils.test.js` — v2/migration/marker/shape/colour/background/limits.
- `tests/unit/floorplan-helpers.test.js` — frontend helpers (layout parity, room summaries,
  alerts/climate mode, sparkline, zoom/snap) + script syntax checks.
- `tests/integration/floorplan.routes.test.js` — default layout, multi-floor save/reload, v1
  migration, access/size errors.
