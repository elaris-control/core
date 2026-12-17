# Changelog

All notable changes to ELARIS Core are documented here.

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
