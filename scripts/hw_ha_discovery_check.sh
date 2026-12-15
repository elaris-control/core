#!/usr/bin/env bash
# Hardware validation helper for the HA discovery / ESPHome workflow section.
# See docs/HARDWARE_CHECK_HA_DISCOVERY.md for the full checklist.
#
# Usage:
#   ./scripts/hw_ha_discovery_check.sh publish   # publish retained test discovery + standard topics
#   ./scripts/hw_ha_discovery_check.sh watch     # subscribe to hwtest/# and log commands
#   ./scripts/hw_ha_discovery_check.sh verify    # read-only DB checks for the P0-A / facet invariants
#   ./scripts/hw_ha_discovery_check.sh cleanup   # clear retained test topics
#
# Env:
#   MQTT_HOST   broker host (default: localhost)
#   MQTT_PORT   broker port (default: 1883)
#   ELARIS_DB   path to elaris.db (default: <repo>/data/elaris.db)
#   HWCHECK_LOG command log written by `watch` (default: ./hwcheck_commands.log)
#
# Only touches disposable test ids/topics (hwtest/*, *-test-*);
# never approves IO, never sends commands, never writes to the DB.

set -euo pipefail

MQTT_HOST="${MQTT_HOST:-localhost}"
MQTT_PORT="${MQTT_PORT:-1883}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DB_PATH="${ELARIS_DB:-$REPO_DIR/data/elaris.db}"
LOG_FILE="${HWCHECK_LOG:-$PWD/hwcheck_commands.log}"

COVER_TOPIC='homeassistant/cover/elaris_test/blind_test/config'
CLIMATE_TOPIC='homeassistant/climate/elaris_test/hvac_test/config'
COVER_STATE_TOPIC='hwtest/blind/state'
CLIMATE_TEMP_STATE_TOPIC='hwtest/hvac/temp/state'
CLIMATE_MODE_STATE_TOPIC='hwtest/hvac/mode/state'
STANDARD_STATUS_TOPIC='hwtest-esphome/status'
STANDARD_TEMP_TOPIC='hwtest-esphome/sensor/temperature/state'

COVER_PAYLOAD='{"name":"HW Test Blind","unique_id":"hw_test_blind","object_id":"blind_test","device":{"identifiers":["hw-test-blind"],"name":"HW Test Blind"},"command_topic":"hwtest/blind/set","state_topic":"hwtest/blind/state","payload_open":"OPEN","payload_close":"CLOSE","payload_stop":"STOP"}'
CLIMATE_PAYLOAD='{"name":"HW Test HVAC","unique_id":"hw_test_hvac","object_id":"hvac_test","device":{"identifiers":["hw-test-hvac"],"name":"HW Test HVAC"},"current_temperature_topic":"hwtest/hvac/temp","temperature_command_topic":"hwtest/hvac/temp/set","temperature_state_topic":"hwtest/hvac/temp/state","mode_command_topic":"hwtest/hvac/mode/set","mode_state_topic":"hwtest/hvac/mode/state","modes":["off","heat","cool"]}'

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "ERROR: missing required command: $1" >&2; exit 1; }
}

pub() {
  mosquitto_pub -h "$MQTT_HOST" -p "$MQTT_PORT" -r -t "$1" -m "$2"
}

pub_empty() {
  mosquitto_pub -h "$MQTT_HOST" -p "$MQTT_PORT" -r -t "$1" -n
}

cmd_publish() {
  need mosquitto_pub

  if command -v sqlite3 >/dev/null 2>&1 && [ -f "$DB_PATH" ]; then
    local filter
    filter="$(sqlite3 "$DB_PATH" "SELECT COALESCE(value,'') FROM app_settings WHERE key='ha_discovery_filter';" 2>/dev/null || true)"
    if [ -n "$filter" ] && ! printf '%s' "$filter" | tr 'A-Z' 'a-z' | grep -qE 'hwtest|hw-test'; then
      echo "WARNING: ha_discovery_filter='$filter' does not match hwtest/hw-test; test entities will be filtered out."
    fi
  fi

  pub "$COVER_TOPIC" "$COVER_PAYLOAD"
  pub "$CLIMATE_TOPIC" "$CLIMATE_PAYLOAD"
  pub "$STANDARD_STATUS_TOPIC" 'online'
  pub "$STANDARD_TEMP_TOPIC" '21.5'

  cat <<'EOF'

Published retained test payloads:
  - homeassistant/cover/elaris_test/blind_test/config     -> device hw-test-blind (4 pending facets)
  - homeassistant/climate/elaris_test/hvac_test/config    -> device hw-test-hvac (6 pending facets)
  - hwtest-esphome/status + hwtest-esphome/sensor/temperature/state -> auto-discovered card

Next steps:
  1. Open Installer and confirm the pending rows / cards appear.
  2. Approve blind_test + blind_test_open and the climate setpoint + mode_heat.
  3. Run `verify` to check P0-A (command_topic / state_topic kept).
  4. In another terminal run `watch`, then force outputs from the engineer UI.
  5. When done run `cleanup` and delete the test cards in the UI.
EOF
}

cmd_watch() {
  need mosquitto_sub
  echo "Watching $MQTT_HOST:$MQTT_PORT topic hwtest/# (Ctrl+C to stop). Log: $LOG_FILE"
  mosquitto_sub -h "$MQTT_HOST" -p "$MQTT_PORT" -v -t 'hwtest/#' | tee -a "$LOG_FILE"
}

cmd_verify() {
  need sqlite3
  if [ ! -f "$DB_PATH" ]; then
    echo "ERROR: database not found: $DB_PATH (set ELARIS_DB)" >&2
    exit 1
  fi

  local pass=0 fail=0
  db_q() { sqlite3 "$DB_PATH" "$1"; }
  check() {
    local label="$1" got="$2" want="$3"
    if [ "$got" = "$want" ]; then
      echo "PASS  $label -> $got"
      pass=$((pass + 1))
    else
      echo "FAIL  $label -> got '$got', expected '$want'"
      fail=$((fail + 1))
    fi
  }
  check_absent() {
    local label="$1" got="$2"
    if [ -z "$got" ]; then
      echo "PASS  $label -> absent"
      pass=$((pass + 1))
    else
      echo "FAIL  $label -> found '$got'"
      fail=$((fail + 1))
    fi
  }

  echo "Checking database: $DB_PATH"

  # P0-A: approved cover facets keep their discovery routing after the pending list is loaded.
  check "cover _open keeps command_topic and stays relay" \
    "$(db_q "SELECT COALESCE(command_topic,'')||'|'||COALESCE(type,'') FROM io WHERE device_id='hw-test-blind' AND group_name='state' AND key='blind_test_open' LIMIT 1;")" \
    "hwtest/blind/set|relay"

  check "cover state keeps state_topic" \
    "$(db_q "SELECT COALESCE(state_topic,'') FROM io WHERE device_id='hw-test-blind' AND group_name='state' AND key='blind_test' LIMIT 1;")" \
    "hwtest/blind/state"

  # Climate facets: setpoint is approved as ao; mode relay publishes the mode string.
  check "climate setpoint keeps command_topic and is ao" \
    "$(db_q "SELECT COALESCE(command_topic,'')||'|'||COALESCE(type,'') FROM io WHERE device_id='hw-test-hvac' AND group_name='state' AND key='hvac_test_setpoint' LIMIT 1;")" \
    "hwtest/hvac/temp/set|ao"

  check "climate mode_heat keeps command_topic and stays relay" \
    "$(db_q "SELECT COALESCE(command_topic,'')||'|'||COALESCE(type,'') FROM io WHERE device_id='hw-test-hvac' AND group_name='state' AND key='hvac_test_mode_heat' LIMIT 1;")" \
    "hwtest/hvac/mode/set|relay"

  # Third-party ESPHome YAML discovered from standard topics.
  check "third-party card exists without ELARIS topic root" \
    "$(db_q "SELECT COALESCE(mqtt_topic_root,'NULL')||'|'||COALESCE(status,'') FROM esphome_devices WHERE name='hwtest-esphome' AND deleted_at IS NULL LIMIT 1;")" \
    "NULL|online"

  check "third-party pending temperature exists" \
    "$(db_q "SELECT COALESCE(group_name,'')||'|'||COALESCE(device_id,'') FROM pending_io WHERE device_id='hwtest-esphome' AND key='temperature' LIMIT 1;")" \
    "tele|hwtest-esphome"

  # Optional: command log captured by `watch` while forcing outputs.
  if [ -f "$LOG_FILE" ]; then
    echo "Checking command log: $LOG_FILE"
    if grep -q '^hwtest/blind/set OPEN$' "$LOG_FILE"; then
      echo "PASS  cover _open ON published OPEN"
      pass=$((pass + 1))
    else
      echo "FAIL  cover _open ON did not publish OPEN"
      fail=$((fail + 1))
    fi

    check_absent "cover edge OFF published no command" "$(grep '^hwtest/blind/set OFF$' "$LOG_FILE" || true)"

    if grep -q '^hwtest/hvac/temp/set 23.5$' "$LOG_FILE"; then
      echo "PASS  climate setpoint published 23.5"
      pass=$((pass + 1))
    else
      echo "FAIL  climate setpoint 23.5 not found in log"
      fail=$((fail + 1))
    fi

    if grep -q '^hwtest/hvac/mode/set heat$' "$LOG_FILE"; then
      echo "PASS  climate mode_heat ON published heat"
      pass=$((pass + 1))
    else
      echo "FAIL  climate mode_heat ON did not publish heat"
      fail=$((fail + 1))
    fi
  else
    echo "NOTE  command log not found ($LOG_FILE); run 'watch' while forcing outputs to check payloads."
  fi

  echo "Result: $pass passed, $fail failed"
  [ "$fail" -eq 0 ]
}

cmd_cleanup() {
  need mosquitto_pub

  pub_empty "$COVER_TOPIC"
  pub_empty "$CLIMATE_TOPIC"
  pub_empty "$COVER_STATE_TOPIC"
  pub_empty "$CLIMATE_TEMP_STATE_TOPIC"
  pub_empty "$CLIMATE_MODE_STATE_TOPIC"
  pub_empty "$STANDARD_STATUS_TOPIC"
  pub_empty "$STANDARD_TEMP_TOPIC"

  cat <<'EOF'

Cleared retained test topics.
Approved IO rows are kept by design when a HA discovery entity is removed.
Delete the test cards (hw-test-blind, hw-test-hvac, hwtest-esphome) in the UI
or restore your DB backup to remove the test rows completely.
EOF
}

cmd_help() {
  cat <<'EOF'
Hardware validation helper for HA discovery.

Commands:
  publish   Publish retained cover/climate discovery + standard ESPHome topics
  watch     Subscribe to hwtest/# and log commands to HWCHECK_LOG
  verify    Read-only SQLite checks for the hardware invariants
  cleanup   Clear the retained test topics
  help      Show this message

Env: MQTT_HOST (localhost), MQTT_PORT (1883), ELARIS_DB (<repo>/data/elaris.db),
     HWCHECK_LOG (<cwd>/hwcheck_commands.log)
EOF
}

case "${1:-help}" in
  publish) cmd_publish ;;
  watch) cmd_watch ;;
  verify) cmd_verify ;;
  cleanup) cmd_cleanup ;;
  help|-h|--help) cmd_help ;;
  *)
    echo "Unknown command: $1" >&2
    cmd_help >&2
    exit 2
    ;;
esac
