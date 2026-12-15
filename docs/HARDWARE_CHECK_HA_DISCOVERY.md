# Hardware check — HA discovery (section 1)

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

- [ ] Approve `blind_test` and `blind_test_open` in the Installer.
- [ ] Leave `blind_test_close` / `blind_test_stop` pending; approve one sibling later if desired.
- [ ] Reload/open the pending list (this is the P0-A regression: canonicalisation must not drop
      `command_topic` / `state_topic`).
- [ ] Run:

```bash
./scripts/hw_ha_discovery_check.sh verify
```

Expected: `cover _open keeps command_topic and stays relay -> hwtest/blind/set|relay` and
`cover state keeps state_topic -> hwtest/blind/state` PASS.

Now start the command watcher in a second terminal:

```bash
./scripts/hw_ha_discovery_check.sh watch
```

- [ ] From the engineer UI, force **ON** on `blind_test_open` → watcher shows
      `hwtest/blind/set OPEN`.
- [ ] Force **OFF** on `blind_test_open` → watcher shows **nothing** (edge command no-op).
- [ ] Optionally approve `blind_test_close` and force ON → `hwtest/blind/set CLOSE`.
- [ ] Publish a state update:

```bash
mosquitto_pub -h localhost -r -t 'hwtest/blind/state' -m 'open'
```

Expected cached state for `state.blind_test` is `ON` (visible in the UI or with
`sqlite3 data/elaris.db "SELECT device_id,key,value FROM device_state WHERE device_id='hw-test-blind';"`).

## 3. Climate — setpoint (ao) + mode commands

- [ ] Approve `hvac_test_setpoint` (installer should preselect/allow **ao**).
- [ ] Approve `hvac_test_mode_heat`.
- [ ] Check with the helper:

```bash
./scripts/hw_ha_discovery_check.sh verify
```

Expected: `climate setpoint keeps command_topic and is ao -> hwtest/hvac/temp/set|ao` and
`climate mode_heat keeps command_topic and stays relay -> hwtest/hvac/mode/set|relay` PASS.

- [ ] With `watch` still running, force value `23.5` on `hvac_test_setpoint` →
      watcher shows `hwtest/hvac/temp/set 23.5`.
- [ ] Force **ON** on `hvac_test_mode_heat` → watcher shows `hwtest/hvac/mode/set heat`.
- [ ] Force **OFF** on `hvac_test_mode_heat` → watcher shows **nothing**.

## 4. Third-party ESPHome YAML auto-discovery

Already triggered by `publish` above:

- [ ] Card `hwtest-esphome` appears automatically in the Installer with pending `temperature`
      and no `mqtt_topic_root` in the DB.
- [ ] `verify` shows `third-party card exists without ELARIS topic root -> NULL|online` and
      `third-party pending temperature exists -> tele|hwtest-esphome` PASS.
- [ ] Optional: set app setting `esphome_autodiscover = 0`, delete the test card, publish
      `mosquitto_pub -h localhost -r -t 'hwtest-ghost/status' -m 'online'`, confirm no new card
      appears; then clear the setting (`esphome_autodiscover = 1` or delete the setting).

## 5. Removal semantics (no IO deletion)

- [ ] Run `./scripts/hw_ha_discovery_check.sh cleanup` (clears the retained test topics).
- [ ] Expected: pending facets for the test discovery topics are removed, approved IO rows stay
      in the DB but their `command_topic` / `state_topic` are cleared.
- [ ] Delete the test cards (`hw-test-blind`, `hw-test-hvac`, `hwtest-esphome`) in the UI, or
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
