# Kiosk / wall-panel mode (dashboard and custom pages)

A wall-mounted tablet should feel like a dedicated control panel, not a browser page. Kiosk mode
is a display-only shell mode for `index.html` and `page.html`; it never changes device state,
routes, permissions or automation behaviour.

## Behaviour

- **Enter:** the Kiosk button in the topbar (or opening `/?kiosk=1` / `/page.html?kiosk=1`) adds
  `body.kiosk-mode`. From a user click, the page also requests fullscreen when the browser
  supports it. Wake Lock is requested best-effort and re-requested after the tab becomes visible.
- **Presentation:** sidebar, topbar, mobile bottom navigation, overlays and mobile sheets are
  hidden; content gets roomier cards, larger touch targets and full-width layout.
- **Exit:** a fixed, low-opacity **Exit Kiosk** button (always reachable in kiosk mode) or
  `Escape` exits kiosk mode, removes the `kiosk` query parameter, releases Wake Lock and leaves
  fullscreen when ELARIS requested it.
- If the browser exits fullscreen (e.g. system gesture), kiosk mode also exits so the user is
  never trapped.
- `?kiosk=1` works without fullscreen because browsers only allow fullscreen after a user
  gesture; kiosk styling still applies immediately.

## Invariants

1. Kiosk mode is presentational only: no API calls, no MQTT publishes, no automation changes.
2. Entering or exiting kiosk mode never navigates away or loses the current site/page.
3. The Exit Kiosk control is always visible and reachable while kiosk mode is active.
4. Fullscreen/Wake Lock failures are ignored silently; the UI must remain usable without them.
5. Mobile navigation and sheets are hidden while kiosk mode is active, and restored on exit.
6. Other pages are unchanged: the script is loaded only by `index.html` and `page.html`.

## Files

- `public/kiosk.js` — state class, URL sync, fullscreen/Wake Lock best-effort, injected buttons.
- `public/styles.css` — `body.kiosk-mode` layout overrides and `.kiosk-exit` styles.
- `public/index.html`, `public/page.html` — include `kiosk.js`.

## Tests

- `tests/unit/ui.kiosk.test.js` — enter/exit URL and body class, `?kiosk=1` boot.
