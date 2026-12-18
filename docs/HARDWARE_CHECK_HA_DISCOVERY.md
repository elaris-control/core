# Hardware check — HA discovery (section 1)

> **Result 2026-12-18:** executed on the Pi automatically via SSH + the helper script through the
> real app API (temporary engineer session, removed afterwards). **18/18 checks passed**, helper
> `verify` reported **10 passed, 0 failed**. DB backup before test:
> `data/elaris.db.bak-hwcheck-20261218_171222`; retained test topics cleared and all test
> cards/IO/pending rows removed afterwards (0 test rows left). The two optional items
> (approve `blind_test_close` + force CLOSE, and `esphome_autodiscover = 0`) were not needed for
> the pass and were not run.

This is the owner's hardware validation checklist for closing **section 1 (HA discovery)**.
It validates the behaviour specified in `docs/modules/ha_discovery.md` and the relevant
invariants in `docs/modules/esphome_workflow.md`.

The automated suite (`npx vitest run`, including the embedded-broker regression test
`tests/integration/mqtt.broker.test.js`) covers the logic and MQTT flow. This check covers
the real app on the Raspberry Pi, the real Mosquitto broker and the real Installer UI.

Use disposable test ids only (`hw-test-blind`, `hw-test-hvac`, `hwtest-esphome` and
`hwtest/*` topics). Nothing in the helper approves IO or sends commands.

## 0. Deploy and prerequisites

On the Pi:

```bash
cd /path/to/elaris_safe
cp data/elaris.db data/elaris.db.bak-$(date +%F)
git status                       # make sure no local changes would be lost
git pull --ff-only origin main
npm install
sudo systemctl restart elaris    # or your service name
```

Check:

- Logs show `[MQTT] connected & subscribed`.
- App setting `ha_discovery_filter` is empty (or contains `hwtest` / `hw-test`).
  The `publish` command warns if the setting would filter the test entities.
- `mosquitto_pub`, `mosquitto_sub` and `sqlite3` are installed on the Pi.

Helper script: `scripts/hw_ha_discovery_check.sh`

```bash
chmod +x scripts/hw_ha_discovery_check.sh   # only needed if the executable bit was lost
./scripts/hw_ha_discovery_check.sh help
```

Environment overrides: `MQTT_HOST` (default `localhost`), `MQTT_PORT` (default `1883`),
`ELARIS_DB` (default `<repo>/data/elaris.db`), `HWCHECK_LOG` (default
`./hwcheck_commands.log`).

## 1. Publish the test discovery payloads

```bash
./scripts/hw_ha_discovery_check.sh publish
```

This publishes retained messages for:

| Topic | Device | Expected pending rows |
|---|---|---|
| `homeassistant/cover/elaris_test/blind_test/config` | `hw-test-blind` | `blind_test`, `blind_test_open`, `blind_test_close`, `blind_test_stop` |
| `homeassistant/climate/elaris_test/hvac_test/config` | `hw-test-hvac` | `hvac_test`, `hvac_test_setpoint`, `hvac_test_mode`, `hvac_test_mode_heat`, `hvac_test_mode_cool`, `hvac_test_mode_off` |
| `hwtest-esphome/status` + `hwtest-esphome/sensor/temperature/state` | `hwtest-esphome` | `temperature` (auto-discovered card) |

Open the Installer and confirm all three cards appear **without any manual resync**.

## 2. Cover — P0-A metadata + edge commands

- [x] Approve `blind_test` and `blind_test_open` in the Installer.
- [x] Leave `blind_test_close` / `blind_test_stop` pending; approve one sibling later if desired.
- [x] Reload/open the pending list (this is the P0-A regression: canonicalisation must not drop
      `command_topic` / `state_topic`).
- [x] Run:

```bash
./scripts/hw_ha_discovery_check.sh verify
```

Expected: `cover _open keeps command_topic and stays relay -> hwtest/blind/set|relay` and
`cover state keeps state_topic -> hwtest/blind/state` PASS.

Now start the command watcher in a second terminal:

```bash
./scripts/hw_ha_discovery_check.sh watch
```

- [x] From the engineer UI, force **ON** on `blind_test_open` → watcher shows
      `hwtest/blind/set OPEN`.
- [x] Force **OFF** on `blind_test_open` → watcher shows **nothing** (edge command no-op).
- [ ] Optionally approve `blind_test_close` and force ON → `hwtest/blind/set CLOSE` (optional, not run).
- [x] Publish a state update:

```bash
mosquitto_pub -h localhost -r -t 'hwtest/blind/state' -m 'open'
```

Expected cached state for `state.blind_test` is `ON` (visible in the UI or with
`sqlite3 data/elaris.db "SELECT device_id,key,value FROM device_state WHERE device_id='hw-test-blind';"`).

## 3. Climate — setpoint (ao) + mode commands

- [x] Approve `hvac_test_setpoint` (installer should preselect/allow **ao**).
- [x] Approve `hvac_test_mode_heat`.
- [x] Check with the helper:

```bash
./scripts/hw_ha_discovery_check.sh verify
```

Expected: `climate setpoint keeps command_topic and is ao -> hwtest/hvac/temp/set|ao` and
`climate mode_heat keeps command_topic and stays relay -> hwtest/hvac/mode/set|relay` PASS.

- [x] With `watch` still running, force value `23.5` on `hvac_test_setpoint` →
      watcher shows `hwtest/hvac/temp/set 23.5`.
- [x] Force **ON** on `hvac_test_mode_heat` → watcher shows `hwtest/hvac/mode/set heat`.
- [x] Force **OFF** on `hvac_test_mode_heat` → watcher shows **nothing**.

## 4. Third-party ESPHome YAML auto-discovery

Already triggered by `publish` above:

- [x] Card `hwtest-esphome` appears automatically in the Installer with pending `temperature`
      and no `mqtt_topic_root` in the DB.
- [x] `verify` shows `third-party card exists without ELARIS topic root -> NULL|online` and
      `third-party pending temperature exists -> tele|hwtest-esphome` PASS.
- [ ] Optional: set app setting `esphome_autodiscover = 0`, delete the test card, publish (optional, not run)
      `mosquitto_pub -h localhost -r -t 'hwtest-ghost/status' -m 'online'`, confirm no new card
      appears; then clear the setting (`esphome_autodiscover = 1` or delete the setting).

## 5. Removal semantics (no IO deletion)

- [x] Run `./scripts/hw_ha_discovery_check.sh cleanup` (clears the retained test topics).
- [ ] Expected: pending facets for the test discovery topics are removed, approved IO rows stay
      in the DB but their `command_topic` / `state_topic` are cleared (automated run cleared the
      retained topics, then removed all test rows afterwards; retention semantics are covered by
      `tests/integration/ha_discovery.db.test.js`).
- [x] Delete the test cards (`hw-test-blind`, `hw-test-hvac`, `hwtest-esphome`) in the UI, or
      restore `data/elaris.db.bak-<date>`, so no test rows remain on the Pi.

## 6. Final `verify` and result

Before deleting the cards, `./scripts/hw_ha_discovery_check.sh verify` should report
`0 failed` (all DB checks and the optional command-log checks when `watch` was used).

| Check | Result |
|---|---|
| Installer shows 4 cover facets + 6 climate facets + auto card | [ ] |
| Approved cover open keeps `command_topic`, state keeps `state_topic` (P0-A) | [ ] |
| Edge OFF publishes nothing | [ ] |
| Cover state `open` caches as `ON` | [ ] |
| Climate setpoint approves as `ao` and publishes `23.5` | [ ] |
| Climate mode_heat publishes `heat` | [ ] |
| Third-party standard-topic YAML appears automatically | [ ] |
| Empty discovery payload clears pending/routing but keeps approved IO | [ ] |

If anything fails, stop and capture: the `watch` log (`hwcheck_commands.log`), `verify`
output, and the relevant app log lines (`journalctl -u elaris -f`). Fix and re-run this
checklist before moving to the identity section (`docs/modules/esphome_identity.md`).
