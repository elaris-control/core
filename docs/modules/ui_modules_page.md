# Modules page layout (Active / Add tabs and category groups)

Step 1 of the Modules page layout refresh: split installed modules from the catalog and group
both views by category so the page is no longer one long vertical list.

## Behaviour

- Top tabs: **Active Modules (N)** and **+ Add Module**, with URL state
  (`?tab=active`, `?tab=add`, optional `?cat=<category>`).
- Default tab: Active when the site has at least one module instance, otherwise Add.
- Active Modules:
  - grouped in collapsible `<details>` sections by module category with counts
  - searchable by instance name, module id/name or category
  - module cards show the shared stale-sensor safe-state banner when the instance's live status
    reports `sensor_stale` (same copy as the dashboard, rendered from the status request already
    made by card enrichment)
  - empty state links straight to the Add tab
- Add Module catalog:
  - desktop sticky left category rail with counts; mobile horizontal scroll chips
  - `All` groups module cards into category sections (title, short description, count)
  - selecting a category shows only that category section
  - search filters modules within the selected scope
  - categories with zero available definitions are hidden from the rail
- Saving a new/edited module returns to the Active tab so the change is visible.
- Wizard opens as a right-side drawer overlay (`#wizard.show` + `body.wizard-open`) with sticky
  Cancel/Save actions, close button, backdrop click and `Escape` to close. Opening/closing keeps
  the current tab, category and scroll position.

## Invariants

1. Client-side presentation only: no API, DB, engine or MQTT changes.
2. Existing module cards, edit/delete actions, setpoint enrichment, logs and wizard save flow
   continue to use the same element ids and endpoints.
3. The wizard overlay stays outside the tab panels so editing from Active works without switching tabs; closing it restores page scroll and leaves the list in place.
4. Category grouping reuses `window._categories` from `/api/modules/definitions` and falls back
   gracefully for unknown categories.
5. Empty categories are hidden from the catalog rail; every definition still appears under `All`.

## Files

- `public/modules.html` - tabs, panels, category rail/grid layout CSS.
- `public/modules.shared.js` - tab/category helpers and grouped catalog rendering, plus
  Basic/Advanced setpoint classification (`docs/modules/ui_advanced_settings.md`).
- `public/js/modules/wizard.js` - grouped Active rendering, search, URL/tab boot, and the shared
  Basic/Advanced setpoint panel renderer.

## Tests

- `tests/unit/ui.modules-catalog.test.js` — rail counts, empty category hiding, grouping and
  search filtering.
