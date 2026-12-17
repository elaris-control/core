# Changelog

All notable changes to ELARIS Core are documented here.

## [0.7.5] - 2026-12-17

### Added

- Kiosk / wall-panel mode for Dashboard and My Pages (topbar Kiosk button or `?kiosk=1`,
  fullscreen/Wake Lock best-effort, Exit button and Escape close).
- SVG thermostat dial and dimmer ring widgets with soft glow and reduced-motion support.
- Energy Monitor: SVG Grid/Solar/Home flow diagram with live kW/W and animated active paths,
  plus a 24h power sparkline from existing history data.
- Modules page: URL-backed Active/Add tabs, collapsible category groups, search, sticky category
  rail with counts, grouped catalog sections and a right-side wizard drawer.
- History: per-chart CSV export (numeric values rounded to max 4 decimals), inferred display
  units and cleaner number formatting.

### Fixed

- History endpoint classified telemetry sensors (`group_name = 'tele'`) as binary, so temperature,
  humidity and lux charts returned flat `0` raw values instead of using 5m/1h/1d rollups.
- Rollup builder now uses the same shared numeric classification helper.
- History source badges and labels now reflect `rollup_5m` / `rollup_1h` / `rollup_1d` correctly.
- Binary history y-axis shows only ON/OFF labels; tooltip uses the same units formatting.

### Changed

- Dashboard layout uses a 12-column bento grid: compact Clock/Weather, wider Sensors card,
  compact empty page cards and full-width Recent Events at the bottom with a Logs link.
- Sensor tiles show larger icons, two-line names, units and type accents.
- Test suite checkpoint: 56 files / 294 passed / 1 skipped.

## [0.7.4] - 2026-12-17

### Added

- HA MQTT discovery with full control for cover and climate entities, plus standard-topic
  discovery for third-party ESPHome devices.
- Canonical ESPHome device identity with aliases and non-destructive display-only rename.
- ESPHome onboarding UX: discovery settings, read-only board detection, stable native API
  encryption keys with explicit rotation, friendly names, bulk approve and mDNS native scan.
- Read-only ESPHome retained-topic helper and safer retained-topic cleanup.
- IO override spec and regression tests.

### Fixed

- Clearing or expiring an IO override now immediately restores the AUTO target: schedule-driven
  outputs return ON/OFF from the current time and unowned outputs fall back to OFF/0.
- Standard ESPHome `binary_sensor` discovery is classified as DI; device availability meta no
  longer creates pending IO rows.
- Generated YAML deduplicates I2C bus definitions and keeps collision-free SHT3x humidity keys.
- Standard switch/number discovery derives real command topics and deduplicates ELARIS channels.
- Module dashboard cards use a unified style; Greek text removed from module/page sources.
- Corrected a syntax error in `public/page-thermo-tune.js` and a duplicate `bus_id` key in the
  peripheral edit route.

### Changed

- All automation modules are now tracked in the repository and covered by the existing tests
  (source-available under BSL-1.1 with the ELARIS Additional Use Grant).
- Added GitHub Actions CI running lint and tests on Node 20.
- Added minimal ESLint correctness configuration.

## [0.7.3] - 2026-04-16

- Version bump only.
