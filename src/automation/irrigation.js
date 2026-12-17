// src/automation/irrigation.js
// 🌱 Irrigation Module — Multi-zone sequential watering
//
// Zones run sequentially: zone_1 → zone_2 → zone_3 (each for configured duration)
// Optional master valve opens before first zone, closes after last.
//
// Inputs:
//   master_valve   — main supply relay (optional, opens before any zone)
//   zone_1..3      — zone solenoid relays
//   rain_sensor    — rain DI (ON = raining)
//   soil_moisture  — analog 0-100% (high = wet, skip watering)
//   temp_outdoor   — for frost lockout + ET estimation
//   wind_sensor    — for wind lockout
//   lux_sensor     — for peak-sun lockout + ET estimation
//   flow_sensor    — optional, L/min, for broken pipe detection
//
// Scheduling:
//   schedule_1/2/3 — HH:MM start times (up to 3 per day)
//   zone_N_min     — duration in minutes per zone
//
// Smart logic:
//   - Rain delay:    if rained in last X hours → skip
//   - Soil moisture: if > threshold → skip
//   - Frost:         if temp < 3°C → skip
//   - Wind:          if wind > threshold → skip
//   - Peak sun:      skip between 11:00-16:00 (configurable)
//   - Cycle & Soak:  water X min, pause Y min, repeat Z times per zone
//   - ET estimation: reduce schedule by estimated evapotranspiration
//   - Flow alert:    if flow=0 while zone open → broken pipe

'use strict';

// ── Per-instance state ────────────────────────────────────────────────────
const irgState = new Map();
// instId → {
//   phase: 'idle'|'running'|'soak'
//   currentZone: 0..3
//   cycleCount: number
//   phaseTimer: timeout handle
//   masterOpen: bool
//   lastRainTs: number
//   lastTriggerTs: number
//   lastTriggerKey: string
//   lastCompletedRunTs: number
//   manualMode: bool
//   manualZone: number|null
//   lockoutReason: string|null
//   runStartedTs: number
//   zoneEndsAt: number
// }

function getState(instId) {
  if (!irgState.has(instId)) {
    irgState.set(instId, {
      phase: 'idle',
      currentZone: 0,
      cycleCount: 0,
      phaseTimer: null,
      masterOpen: false,
      lastRainTs: 0,
      lastTriggerTs: 0,
      lastTriggerKey: '',
      lastCompletedRunTs: 0,
      manualMode: false,
      manualZone: null,
      lockoutReason: null,
      runStartedTs: 0,
      zoneEndsAt: 0,
      _flowLowSince: 0,
    });
  }
  return irgState.get(instId);
}

function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }

const { localMinutes, dayKey } = require('./time_utils');
function siteDayKey(siteInfo) { return dayKey(siteInfo); }

function parseClock(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const hh = Number(m[1]), mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

// Simple Hargreaves ET estimation (needs temp + lux)
// Returns mm/day
function estimateET(tempC, luxVal) {
  if (tempC === null || luxVal === null) return 0;
  const Rs = (luxVal / 1000) * 12; // W/m² rough
  const Ra = Rs * 8 * 3600 / 1e6;  // MJ/m²/day rough
  const et = 0.0135 * (tempC + 17.8) * Ra;
  return Math.max(0, Math.round(et * 10) / 10);
}

function emitState(ctx, state, extra = {}) {
  const now = Date.now();
  const remainingSec = state.zoneEndsAt && state.phase !== 'idle'
    ? Math.max(0, Math.ceil((state.zoneEndsAt - now) / 1000))
    : 0;
  ctx.broadcastState?.({
    status: state.phase === 'idle' ? (state.lockoutReason ? 'blocked' : 'idle') : state.phase,
    phase: state.phase,
    current_zone: state.currentZone || null,
    cycle_count: state.cycleCount || 0,
    master_open: !!state.masterOpen,
    last_run_ts: state.lastCompletedRunTs || 0,
    last_trigger_ts: state.lastTriggerTs || 0,
    last_rain_ts: state.lastRainTs || 0,
    manual_mode: !!state.manualMode,
    manual_zone: state.manualZone || null,
    lockout_reason: state.lockoutReason || null,
    remaining_sec: remainingSec,
    ...extra,
  });
}

// ── Zone runner ───────────────────────────────────────────────────────────
function startZone(instId, ctx, send, zoneKeys, zoneNumber) {
  const state    = getState(instId);
  const csEnable = ctx.setting('cycle_soak_enable', 0) >= 1;
  const csOn     = ctx.setting('cycle_soak_on_min', 5);
  const csCycles = Math.max(1, ctx.setting('cycle_soak_cycles', 2));

  // Close previous zone
  if (state.currentZone > 0 && state.currentZone !== zoneNumber && ctx.io(zoneKeys[state.currentZone - 1])) {
    send(zoneKeys[state.currentZone - 1], 'OFF', `Zone ${state.currentZone} done`);
  }

  state.currentZone = zoneNumber;
  if (state.cycleCount <= 0) state.cycleCount = 1;
  state.phase = 'running';
  if (!state.runStartedTs) state.runStartedTs = Date.now();

  const zoneMin  = ctx.setting(`zone_${zoneNumber}_min`, 10);
  const onMs     = (csEnable ? csOn : zoneMin) * 60000;
  const zoneKey  = zoneKeys[zoneNumber - 1];
  const zoneName = ctx.settingStr(`zone_${zoneNumber}_name`, `Zone ${zoneNumber}`);

  state.zoneEndsAt = Date.now() + onMs;
  send(zoneKey, 'ON', `Irrigation: ${zoneName} — ${csEnable ? `C&S cycle ${state.cycleCount}/${csCycles}` : `${zoneMin} min`}`);
  console.log(`[IRRIGATION] Started zone ${zoneNumber} (${zoneName}) on instance ${instId}`);
  emitState(ctx, state, { current_zone_name: zoneName });

  state.phaseTimer = setTimeout(() => {
    const csOff = ctx.setting('cycle_soak_off_min', 15);
    if (csEnable && state.cycleCount < csCycles) {
      send(zoneKey, 'OFF', `Soak pause (${csOff} min)`);
      state.phase = 'soak';
      state.zoneEndsAt = Date.now() + csOff * 60000;
      emitState(ctx, state, { current_zone_name: zoneName });
      state.phaseTimer = setTimeout(() => {
        state.cycleCount++;
        startZone(instId, ctx, send, zoneKeys, zoneNumber);
      }, csOff * 60000);
    } else {
      runNextZone(instId, ctx, send, zoneKeys);
    }
  }, onMs);
}

function runNextZone(instId, ctx, send, zoneKeys) {
  const state = getState(instId);
  const soilThresh = ctx.setting('soil_skip_above', 70);
  const nextZone = (() => {
    for (let i = state.currentZone + 1; i <= 3; i++) {
      if (!ctx.io(zoneKeys[i - 1]) || ctx.setting(`zone_${i}_min`, 0) <= 0) continue;
      // Per-zone soil check: use zone-specific sensor if mapped, else fall back to global
      const zSoilKey = `soil_moisture_${i}`;
      const moisture = ctx.io(zSoilKey) ? ctx.value(zSoilKey)
                     : (ctx.io('soil_moisture') ? ctx.value('soil_moisture') : null);
      if (moisture !== null && moisture > soilThresh) {
        const zoneName = ctx.settingStr(`zone_${i}_name`, `Zone ${i}`);
        console.log(`[IRRIGATION] Zone ${i} (${zoneName}) skipped: soil ${moisture}% > ${soilThresh}%`);
        continue;
      }
      return i;
    }
    return null;
  })();

  if (!nextZone) {
    finishRun(instId, ctx, send, zoneKeys);
    return;
  }

  state.cycleCount = 1;
  startZone(instId, ctx, send, zoneKeys, nextZone);
}

function finishRun(instId, ctx, send, zoneKeys) {
  const state = getState(instId);
  if (state.phaseTimer) clearTimeout(state.phaseTimer);
  state.phaseTimer = null;

  zoneKeys.forEach(k => { if (ctx.io(k)) send(k, 'OFF', 'Irrigation complete'); });

  if (state.masterOpen && ctx.io('master_valve')) {
    send('master_valve', 'OFF', 'Irrigation complete — closing master valve');
    state.masterOpen = false;
  }

  state.phase = 'idle';
  state.currentZone = 0;
  state.cycleCount = 0;
  state.zoneEndsAt = 0;
  state._flowLowSince = 0;
  state.lockoutReason = null;
  state.lastCompletedRunTs = Date.now();
  state.runStartedTs = 0;
  state.manualMode = false;
  state.manualZone = null;
  console.log(`[IRRIGATION] Run complete on instance ${instId}`);
  emitState(ctx, state);
}

function abortRun(instId, ctx, send, zoneKeys, reason) {
  const state = getState(instId);
  if (state.phaseTimer) clearTimeout(state.phaseTimer);
  state.phaseTimer = null;
  zoneKeys.forEach(k => { if (ctx.io(k)) send(k, 'OFF', `Aborted: ${reason}`); });
  if (state.masterOpen && ctx.io('master_valve')) {
    send('master_valve', 'OFF', `Aborted: ${reason}`);
    state.masterOpen = false;
  }
  state.phase = 'idle';
  state.currentZone = 0;
  state.cycleCount = 0;
  state.zoneEndsAt = 0;
  state._flowLowSince = 0;
  state.lockoutReason = reason || null;
  state.runStartedTs = 0;
  state.manualMode = false;
  state.manualZone = null;
  console.log(`[IRRIGATION] ABORTED: ${reason}`);
  emitState(ctx, state);
}

function startRun(instId, ctx, send, zoneKeys, { manual = false, zone = null } = {}) {
  const state = getState(instId);
  state.lockoutReason = null;
  state.manualMode = !!manual;
  state.manualZone = zone || null;
  state.currentZone = 0;
  state.cycleCount = 1;
  state.runStartedTs = Date.now();

  const begin = () => {
    if (zone && zone >= 1 && zone <= 3) {
      startZone(instId, ctx, send, zoneKeys, zone);
    } else {
      runNextZone(instId, ctx, send, zoneKeys);
    }
  };

  if (ctx.io('master_valve')) {
    send('master_valve', 'ON', manual ? 'Manual irrigation: opening master valve' : 'Irrigation: opening master valve');
    state.masterOpen = true;
    setTimeout(begin, 2000);
  } else {
    begin();
  }
  emitState(ctx, state);
}

// ── Main handler ──────────────────────────────────────────────────────────
function irrigationHandler(ctx, send, siteInfo) {
  const instId = ctx.instance.id;
  const now = Date.now();
  const state = getState(instId);

  const nowM = localMinutes(siteInfo);
  const dayKey = siteDayKey(siteInfo);

  const zoneKeys = ['zone_1', 'zone_2', 'zone_3'];

  // ── Restart recovery: close all valves if process was killed mid-cycle ──
  if (state.phase !== 'idle' && state.zoneEndsAt && now > state.zoneEndsAt + 60000) {
    console.log(`[IRRIGATION] Restart recovery: closing all valves on instance ${instId} (stale ${state.phase} state)`);
    zoneKeys.forEach(k => { if (ctx.io(k)) send(k, 'OFF', 'Restart recovery: stale timer'); });
    if (state.masterOpen && ctx.io('master_valve')) {
      send('master_valve', 'OFF', 'Restart recovery: stale timer');
      state.masterOpen = false;
    }
    state.phase = 'idle';
    state.currentZone = 0;
    state.cycleCount = 0;
    state.zoneEndsAt = 0;
    state.phaseTimer = null;
    state.lockoutReason = 'Restart recovery: closed stale valves';
    emitState(ctx, state);
    return;
  }

  // ── Manual commands via setpoints / dashboard commands ─────────────────
  const manualAction = ctx.settingStr('_manual_action', '');
  const manualZone = Number(ctx.setting('_manual_zone', 0) || 0);
  if (manualAction) {
    // Clear immediately to prevent re-triggers on the next tick
    ctx.setSetting('_manual_action', '');
    if (manualAction !== 'run_zone') ctx.setSetting('_manual_zone', '0');
    if (manualAction === 'stop') {
      abortRun(instId, ctx, send, zoneKeys, 'Manual stop');
    } else if (manualAction === 'skip' && state.phase !== 'idle') {
      if (state.phaseTimer) clearTimeout(state.phaseTimer);
      const prev = state.currentZone;
      if (prev > 0 && ctx.io(zoneKeys[prev - 1])) send(zoneKeys[prev - 1], 'OFF', 'Manual skip zone');
      state.phase = 'idle';
      state.zoneEndsAt = 0;
      runNextZone(instId, ctx, send, zoneKeys);
    } else if (manualAction === 'start' && state.phase === 'idle') {
      startRun(instId, ctx, send, zoneKeys, { manual: true });
      state.lastTriggerTs = now;
      state.lastTriggerKey = `${dayKey}|manual|start`;
    } else if (manualAction === 'run_zone' && state.phase === 'idle' && manualZone >= 1 && manualZone <= 3) {
      startRun(instId, ctx, send, zoneKeys, { manual: true, zone: manualZone });
      state.lastTriggerTs = now;
      state.lastTriggerKey = `${dayKey}|manual|zone_${manualZone}`;
    }
    if (state.phase !== 'idle') return;
  }

  // ── Safety: abort if rain starts during a run ──────────────────────────
  const rain = ctx.state('rain_sensor');
  const raining = rain === 'ON' || rain === '1' || rain === 'true';
  if (raining) {
    state.lastRainTs = now;
    if (state.phase !== 'idle') {
      abortRun(instId, ctx, send, zoneKeys, 'Rain started during irrigation');
      return;
    }
  }

  // ── Flow sensor: broken pipe / stuck valve detection ───────────────────
  if (state.phase === 'running' && ctx.io('flow_sensor')) {
    const flow = ctx.value('flow_sensor');
    const flowMin = ctx.setting('flow_min_l_min', 0.5);
    if (flow !== null && flow < flowMin) {
      const flowAlertMs = ctx.setting('flow_alert_delay_s', 30) * 1000;
      if (!state._flowLowSince) state._flowLowSince = now;
      if (now - state._flowLowSince > flowAlertMs) {
        abortRun(instId, ctx, send, zoneKeys, `No flow detected (${flow} L/min) — possible broken pipe or stuck valve`);
        if (ctx._engine?.notify) {
          ctx._engine.notify({
            title: '💧 Irrigation Alert',
            body: `No flow detected on zone ${state.currentZone} — check for broken pipe.`,
            level: 'critical',
            tag: `irg_flow_${instId}`,
            cooldown_s: 3600
          });
        }
        return;
      }
    } else {
      // Flow is OK (or no reading) — always reset the low-flow timer
      state._flowLowSince = 0;
    }
  }

  if (state.phase !== 'idle') {
    emitState(ctx, state);
    return;
  }

  // ── Check schedules ────────────────────────────────────────────────────
  const schedules = [
    ctx.settingStr('schedule_1', ''),
    ctx.settingStr('schedule_2', ''),
    ctx.settingStr('schedule_3', ''),
  ].filter(Boolean);

  const matchedSchedule = schedules.find(s => parseClock(s) === nowM);
  if (!matchedSchedule) {
    emitState(ctx, state);
    return;
  }

  const triggerKey = `${dayKey}|${matchedSchedule}`;
  if (state.lastTriggerKey === triggerKey) {
    emitState(ctx, state);
    return;
  }

  // ── Lockout checks ─────────────────────────────────────────────────────
  const reasons = [];

  const rainDelayH = ctx.setting('rain_delay_h', 24);
  if (state.lastRainTs && (now - state.lastRainTs) < rainDelayH * 3600000) {
    reasons.push(`Rain delay: rained ${Math.round((now - state.lastRainTs) / 3600000)}h ago (delay: ${rainDelayH}h)`);
  }

  // Global soil check: only when no per-zone sensors are mapped.
  // If per-zone sensors exist, individual zones are skipped in runNextZone.
  const hasPerZoneSoil = zoneKeys.some((_, i) => !!ctx.io(`soil_moisture_${i + 1}`));
  if (!hasPerZoneSoil) {
    const soil = ctx.value('soil_moisture');
    const soilThresh = ctx.setting('soil_skip_above', 70);
    if (soil !== null && soil > soilThresh) {
      reasons.push(`Soil moisture ${soil}% > ${soilThresh}% — skip`);
    }
  }

  const temp = ctx.value('temp_outdoor');
  const frostTemp = ctx.setting('frost_temp', 3);
  if (temp !== null && temp < frostTemp) {
    reasons.push(`Frost protection: ${temp}°C < ${frostTemp}°C`);
  }

  const wind = ctx.value('wind_sensor');
  const windThresh = ctx.setting('wind_skip_above', 30);
  if (wind !== null && wind > windThresh) {
    reasons.push(`Wind: ${wind} km/h > ${windThresh} km/h — ineffective`);
  }

  const peakEnable = ctx.setting('peak_sun_lockout', 1);
  const peakStart = ctx.setting('peak_start_h', 11) * 60;
  const peakEnd = ctx.setting('peak_end_h', 16) * 60;
  if (peakEnable && nowM >= peakStart && nowM < peakEnd) {
    reasons.push(`Peak sun lockout (${ctx.setting('peak_start_h', 11)}:00-${ctx.setting('peak_end_h', 16)}:00)`);
  }

  const etEnable = ctx.setting('et_enable', 0);
  if (etEnable && temp !== null) {
    const lux = ctx.value('lux_sensor');
    const etMm = estimateET(temp, lux);
    const etMin = ctx.setting('et_skip_below_mm', 2);
    if (etMm < etMin) {
      reasons.push(`ET too low (${etMm} mm/day < ${etMin} — plants do not need water)`);
    }
  }

  state.lastTriggerTs = now;
  state.lastTriggerKey = triggerKey;

  if (reasons.length > 0) {
    const reason = reasons.join('; ');
    state.lockoutReason = reason;
    console.log(`[IRRIGATION] Skipped: ${reason}`);
    emitState(ctx, state);
    if (ctx._engine?.notify) {
      ctx._engine.notify({
        title: '🌱 Irrigation Skipped',
        body: reason,
        level: 'info',
        tag: `irg_skip_${instId}`,
        cooldown_s: 3600
      });
    }
    return;
  }

  console.log(`[IRRIGATION] Starting run on instance ${instId}`);
  startRun(instId, ctx, send, zoneKeys);
}

// ── Module definition ─────────────────────────────────────────────────────
const IRRIGATION_MODULE = {
  id: 'irrigation',
  name: 'Irrigation',
  icon: '🌱',
  description: 'Multi-zone sequential watering with rain delay, soil moisture, frost & wind lockouts, cycle & soak, and ET estimation.',
  color: '#22d97a',
  category: 'water',

  inputs: [
    { key: 'master_valve',  label: 'Master Valve (main supply)',  type: 'relay',                required: false,
      description: "Main supply valve that opens before any zone starts and closes after the last zone finishes. Prevents dripping from zone solenoids when idle." },
    { key: 'zone_1',        label: 'Zone 1 Solenoid',             type: 'relay',                required: true,
      description: "Solenoid valve relay for zone 1 (e.g. garden beds). Zones run sequentially: zone 1 first, then zone 2, then zone 3." },
    { key: 'zone_2',        label: 'Zone 2 Solenoid',             type: 'relay',                required: false,
      description: "Solenoid valve relay for zone 2 (e.g. lawn). Runs after zone 1 completes." },
    { key: 'zone_3',        label: 'Zone 3 Solenoid',             type: 'relay',                required: false,
      description: "Solenoid valve relay for zone 3 (e.g. pots). Runs last in the sequence." },
    { key: 'rain_sensor',   label: 'Rain Sensor',                 type: 'sensor',               required: false,
      description: "Rain or moisture sensor. When triggered, watering is skipped and a rain delay countdown starts." },
    { key: 'soil_moisture', label: 'Soil Moisture — Global (%)',   type: 'sensor', unit: '%',    required: false,
      description: "Global soil moisture sensor (0–100%). Skips the entire run if soil is wet. Ignored when per-zone sensors are mapped." },
    { key: 'soil_moisture_1', label: 'Soil Moisture — Zone 1 (%)', type: 'sensor', unit: '%',  required: false,
      description: "Per-zone soil moisture for zone 1. When mapped, overrides the global sensor for this zone only." },
    { key: 'soil_moisture_2', label: 'Soil Moisture — Zone 2 (%)', type: 'sensor', unit: '%',  required: false,
      description: "Per-zone soil moisture for zone 2. When mapped, overrides the global sensor for this zone only." },
    { key: 'soil_moisture_3', label: 'Soil Moisture — Zone 3 (%)', type: 'sensor', unit: '%',  required: false,
      description: "Per-zone soil moisture for zone 3. When mapped, overrides the global sensor for this zone only." },
    { key: 'temp_outdoor',  label: 'Outdoor Temperature',         type: 'sensor', unit: '°C',   required: false,
      description: "Outdoor temperature. Used for frost lockout (watering blocked below 3 °C) and ET-based schedule adjustments." },
    { key: 'wind_sensor',   label: 'Wind Speed',                  type: 'sensor', unit: 'km/h', required: false,
      description: "Wind speed sensor. Watering is skipped above the configured threshold to prevent water drift and waste." },
    { key: 'lux_sensor',    label: 'Lux / Solar (for ET)',        type: 'sensor', unit: 'lux',  required: false,
      description: "Solar radiation sensor used for ET estimation. Higher radiation means more water evaporates from soil during the day." },
    { key: 'flow_sensor',   label: 'Flow Meter (L/min)',          type: 'sensor', unit: 'L/min', required: false,
      description: "Inline flow meter. If flow is near zero while a zone valve is open, a broken pipe or clogged nozzle alarm is triggered." },
  ],

  groups: [
    { id: 'schedule', label: '📅 Schedule',         open: true,  requires: null },
    { id: 'zones',    label: '🚿 Zones',            open: true,  requires: null },
    { id: 'lockouts', label: '🔒 Lockouts',         open: true,  requires: null },
    { id: 'cs',       label: '🔄 Cycle & Soak',     open: false, requires: null },
    { id: 'et',       label: '🌤️ ET Estimation',   open: false, requires: 'temp_outdoor' },
    { id: 'flow',     label: '💧 Flow Monitoring',  open: false, requires: 'flow_sensor' },
  ],

  setpoints: [
    { group: 'schedule', key: 'schedule_1', label: 'Start time 1',   type: 'text',   default: '06:00',
      help: "Daily start time for the full irrigation cycle (HH:MM). All zones run sequentially starting here. Leave empty to disable." },
    { group: 'schedule', key: 'schedule_2', label: 'Start time 2',   type: 'text',   default: '',
      help: "Optional second daily start time (HH:MM). Useful for hot climates requiring two waterings per day. Leave empty to disable." },
    { group: 'schedule', key: 'schedule_3', label: 'Start time 3',   type: 'text',   default: '',
      help: "Optional third daily start time (HH:MM). Leave empty to disable." },

    { group: 'zones', key: 'zone_1_name', label: 'Zone 1 name',      type: 'text',   default: 'Garden',
      help: "Friendly name for zone 1, shown in logs and notifications (e.g. 'Front Garden', 'Vegetable Bed')." },
    { group: 'zones', key: 'zone_1_min',  label: 'Zone 1 duration',  type: 'number', unit: 'min', step: 1, default: 10,
      help: "Minutes to water zone 1 per cycle. Adjust based on plant type, nozzle flow rate, and soil absorption." },
    { group: 'zones', key: 'zone_2_name', label: 'Zone 2 name',      type: 'text',   default: 'Lawn',
      help: "Friendly name for zone 2." },
    { group: 'zones', key: 'zone_2_min',  label: 'Zone 2 duration',  type: 'number', unit: 'min', step: 1, default: 15,
      help: "Minutes to water zone 2 per cycle." },
    { group: 'zones', key: 'zone_3_name', label: 'Zone 3 name',      type: 'text',   default: 'Pots',
      help: "Friendly name for zone 3." },
    { group: 'zones', key: 'zone_3_min',  label: 'Zone 3 duration',  type: 'number', unit: 'min', step: 1, default: 5,
      help: "Minutes to water zone 3 per cycle." },

    { group: 'lockouts', key: 'rain_delay_h',     label: 'Rain delay',         type: 'number', unit: 'h',    step: 1,   default: 24,
      help: "After the rain sensor triggers, watering is skipped for this many hours. Prevents overwatering after rainfall." },
    { group: 'lockouts', key: 'soil_skip_above',  label: 'Skip if soil >',     type: 'number', unit: '%',    step: 5,   default: 70,
      help: "If soil moisture exceeds this percentage the watering cycle is skipped — soil is already wet enough. Typical: 60–70%." },
    { group: 'lockouts', key: 'frost_temp',       label: 'Frost lockout <',    type: 'number', unit: '°C',   step: 0.5, default: 3,
      help: "Watering is blocked when outdoor temperature is below this value, protecting pipes and plants from ice damage." },
    { group: 'lockouts', key: 'wind_skip_above',  label: 'Wind lockout >',     type: 'number', unit: 'km/h', step: 5,   default: 30,
      help: "Watering is skipped above this wind speed to prevent water drift and uneven coverage." },
    { group: 'lockouts', key: 'peak_sun_lockout', label: 'Peak sun lockout',   type: 'select', options: ['1','0'], default: '1',
      help: "Blocks watering during the hottest midday hours. Water drops on leaves under intense sun can cause burn spots." },
    { group: 'lockouts', key: 'peak_start_h',     label: 'Peak sun start',     type: 'number', unit: 'h',    step: 1,   default: 11,
      help: "Start of the no-water midday window (hour 0–23). Default 11:00." },
    { group: 'lockouts', key: 'peak_end_h',       label: 'Peak sun end',       type: 'number', unit: 'h',    step: 1,   default: 16,
      help: "End of the no-water midday window (hour 0–23). Default 16:00." },

    { group: 'cs', key: 'cycle_soak_enable',   label: 'Enable Cycle & Soak', type: 'select', options: ['0','1'], default: '0',
      help: "Splits each zone into multiple short water bursts with soak pauses. Improves absorption in clay or compacted soils that run off if watered too fast at once." },
    { group: 'cs', key: 'cycle_soak_on_min',   label: 'Water for',           type: 'number', unit: 'min',  step: 1,   default: 5,
      help: "Duration of each water burst in a Cycle & Soak sequence. Water runs for this long, then stops to let the soil absorb." },
    { group: 'cs', key: 'cycle_soak_off_min',  label: 'Soak for',            type: 'number', unit: 'min',  step: 1,   default: 15,
      help: "Pause duration between water bursts. Allow 10–20 minutes for water to soak before the next burst." },
    { group: 'cs', key: 'cycle_soak_cycles',   label: 'Cycles per zone',     type: 'number', unit: '',     step: 1,   default: 2,
      help: "Number of water+soak repetitions per zone. Total water time per zone = cycles × 'Water for' minutes." },

    { group: 'et', key: 'et_enable',           label: 'ET-based skip',       type: 'select', options: ['0','1'], default: '0',
      help: "Uses estimated evapotranspiration (ET) to skip watering on low-demand days (cool, cloudy). Requires outdoor temperature sensor." },
    { group: 'et', key: 'et_skip_below_mm',    label: 'Skip if ET <',        type: 'number', unit: 'mm/d', step: 0.5, default: 2,
      help: "If estimated daily evapotranspiration is below this value (mm/day), the watering cycle is skipped. Typical threshold: 1.5–2.5 mm/day." },

    { group: 'flow', key: 'flow_min_l_min',    label: 'Min expected flow',   type: 'number', unit: 'L/min', step: 0.5, default: 0.5,
      help: "Minimum expected flow rate while a zone is open. If actual flow stays below this, a broken pipe or blocked nozzle alarm is triggered." },
    { group: 'flow', key: 'flow_alert_delay_s',label: 'Alert after',         type: 'number', unit: 's',     step: 5,   default: 30,
      help: "Seconds to wait after a zone opens before checking flow. Allows time for the pipe to pressurize before raising a false alarm." },
    { key: 'test_mode', label: 'Test mode (dry run)', type: 'select', options: ['0','1'], default: '0',
      help: 'When ON, schedules and safety logic still run but no real zone or master valve commands are sent.' },
  ],

  commands: {
    start_cycle: (ctx) => {
      ctx.setSetting('_manual_action', 'start');
      return { success: true };
    },
    stop_cycle: (ctx) => {
      ctx.setSetting('_manual_action', 'stop');
      return { success: true };
    },
    skip_zone: (ctx) => {
      ctx.setSetting('_manual_action', 'skip');
      return { success: true };
    },
    run_zone: (ctx, { zone }) => {
      const z = Number(zone);
      if (![1,2,3].includes(z)) return { success: false, error: 'Invalid zone' };
      ctx.setSetting('_manual_zone', String(z));
      ctx.setSetting('_manual_action', 'run_zone');
      return { success: true, zone: z };
    },
  },
};

module.exports = { irrigationHandler, IRRIGATION_MODULE };
