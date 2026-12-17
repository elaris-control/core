// src/automation/pool_spa.js
// 🏊 Pool & Spa Manager
//
// Filtration schedule with temperature compensation,
// solar priority heating, buffer thermal dump to pool,
// heater fallback, anti-freeze, semi-auto backwash,
// chemistry alerts (pH/ORP with pH-first logic),
// Spa boost mode with jets + scene trigger.
//
// Filter pump is automatically turned ON whenever
// solar, heater, or spa needs it — no manual master needed.

'use strict';

function round1(v) { return Number.isFinite(v) ? Math.round(v * 10) / 10 : null; }

function loadRuntime(ctx, instId) {
  try {
    const raw = ctx.settingStr('_runtime_json', '');
    if (!raw) return null;
    const x = JSON.parse(raw);
    if (!x || typeof x !== 'object') return null;
    if (Number(x.instId || instId) !== Number(instId)) return null;
    return x;
  } catch (_) {
    return null;
  }
}

function applyRuntime(state, rt) {
  if (!rt) return;
  state.filtHoursToday = Number.isFinite(Number(rt.filtHoursToday)) ? Number(rt.filtHoursToday) : state.filtHoursToday;
  state.filtLastOnTs = Number(rt.filtLastOnTs || 0);
  state.filtDayKey = rt.filtDayKey || state.filtDayKey || '';
  state.spaEndTs = Number(rt.spaEndTs || 0);
  state.backwashState = rt.backwashState || state.backwashState || 'idle';
  state.backwashEndTs = Number(rt.backwashEndTs || 0);
  state.antiFreezeNextTs = Number(rt.antiFreezeNextTs || 0);
  state.antiFreezeEndTs = Number(rt.antiFreezeEndTs || 0);
  state.lastOrpSuppressed = !!rt.lastOrpSuppressed;
  state.src1Fault = !!rt.src1Fault;
  state.src2Fault = !!rt.src2Fault;
  state.flowFaultStartTs = Number(rt.flowFaultStartTs || 0);
  state.flowFaultLatched = !!rt.flowFaultLatched;
  state.flowFaultReason = rt.flowFaultReason || null;
  state.lastFaultTs = Number(rt.lastFaultTs || 0);
  state.lastReason = rt.lastReason || state.lastReason || '';
  state.phMinusLastTs = Number(rt.phMinusLastTs || 0);
  state.phMinusDoseEndTs = Number(rt.phMinusDoseEndTs || 0);
  state.phPlusLastTs = Number(rt.phPlusLastTs || 0);
  state.phPlusDoseEndTs = Number(rt.phPlusDoseEndTs || 0);
  state.clLastTs = Number(rt.clLastTs || 0);
  state.clDoseEndTs = Number(rt.clDoseEndTs || 0);

  const now = Date.now();
  if (state.backwashEndTs && now >= state.backwashEndTs) {
    state.backwashState = 'idle';
    state.backwashEndTs = 0;
  }
  if (state.antiFreezeEndTs && now >= state.antiFreezeEndTs) state.antiFreezeEndTs = 0;
  if (state.spaEndTs && now >= state.spaEndTs) state.spaEndTs = 0;
  if (state.phMinusDoseEndTs && now >= state.phMinusDoseEndTs) state.phMinusDoseEndTs = 0;
  if (state.phPlusDoseEndTs && now >= state.phPlusDoseEndTs) state.phPlusDoseEndTs = 0;
  if (state.clDoseEndTs && now >= state.clDoseEndTs) state.clDoseEndTs = 0;
  state.spaSchedFiredDate = rt.spaSchedFiredDate || state.spaSchedFiredDate || '';
}

function saveRuntime(ctx, state) {
  try {
    const payload = {
      instId: Number(ctx.instance.id),
      ts: Date.now(),
      filtHoursToday: round1(state.filtHoursToday || 0),
      filtLastOnTs: Number(state.filtLastOnTs || 0),
      filtDayKey: state.filtDayKey || '',
      spaEndTs: Number(state.spaEndTs || 0),
      backwashState: state.backwashState || 'idle',
      backwashEndTs: Number(state.backwashEndTs || 0),
      antiFreezeNextTs: Number(state.antiFreezeNextTs || 0),
      antiFreezeEndTs: Number(state.antiFreezeEndTs || 0),
      lastOrpSuppressed: !!state.lastOrpSuppressed,
      src1Fault: !!state.src1Fault,
      src2Fault: !!state.src2Fault,
      flowFaultStartTs: Number(state.flowFaultStartTs || 0),
      flowFaultLatched: !!state.flowFaultLatched,
      flowFaultReason: state.flowFaultReason || null,
      lastFaultTs: Number(state.lastFaultTs || 0),
      lastReason: state.lastReason || '',
      phMinusLastTs: Number(state.phMinusLastTs || 0),
      phMinusDoseEndTs: Number(state.phMinusDoseEndTs || 0),
      phPlusLastTs: Number(state.phPlusLastTs || 0),
      phPlusDoseEndTs: Number(state.phPlusDoseEndTs || 0),
      clLastTs: Number(state.clLastTs || 0),
      clDoseEndTs: Number(state.clDoseEndTs || 0),
      spaSchedFiredDate: state.spaSchedFiredDate || '',
    };
    ctx.setSetting('_runtime_json', JSON.stringify(payload));
  } catch (_) {}
}

function derivePoolReason(state, extra = {}) {
  if (extra.last_reason) return String(extra.last_reason);
  const tw = extra.temp_water;
  const tc = extra.temp_collector;
  if (state.flowFaultLatched) return 'Flow fault latched — manual reset required';
  if (extra.status === 'fault') return 'Flow fault shutdown';
  if (extra.status === 'backwash') return 'Backwash cycle running';
  if (extra.backwash_needed) return 'Filter pressure high — backwash confirmation pending';
  if (extra.status === 'anti_freeze') return `Anti-freeze active${extra.temp_outdoor != null ? ` at ${round1(extra.temp_outdoor)}°C` : ''}`;
  if (extra.spa_active) return `Spa boost active${extra.spa_remaining_min != null ? ` • ${extra.spa_remaining_min} min left` : ''}`;
  if (extra.heating_active) return `Heating pool${tw != null ? ` at ${round1(tw)}°C` : ''}`;
  if (extra.solar_active && tc != null && tw != null) return `Solar heating • dT ${round1(tc - tw)}°C`;
  if (extra.filtration_active && extra.filt_target_today != null) {
    const hrs = Number(extra.filt_hours_today || 0).toFixed(1);
    return `Filtration ${hrs}h / ${Number(extra.filt_target_today).toFixed(0)}h`;
  }
  if (extra.ph_alert) return 'pH outside target band';
  if (extra.orp_alert) return 'ORP low — chlorine needed';
  return 'Waiting for schedule or demand';
}

const { getSun: getSunTimes } = require('./helpers/sun');

// ── Per-instance state ────────────────────────────────────────────────────
const poolState = new Map();

const filterSpeedSent = new Map(); // instId → last sent speed %

function sendFilterSpeed(ctx, send, instId, pct) {
  if (!ctx.io('filter_speed')) return;
  if (ctx.settingStr('filter_profile', 'basic') !== 'inverter') return;
  const last = filterSpeedSent.get(instId) ?? -1;
  const rounded = Math.round(Math.max(0, Math.min(100, pct)));
  if (Math.abs(rounded - last) <= 1) return;
  send('filter_speed', rounded, rounded > 0 ? `Filter speed: ${rounded}%` : 'Filter stopped');
  filterSpeedSent.set(instId, rounded);
}

// instId → {
//   filtHoursToday:   number   (hours filter ran today)
//   filtLastOnTs:     number   (when filter last turned ON)
//   filtDayKey:       string   (YYYY-MM-DD of last reset)
//   spaEndTs:         number   (spa boost end timestamp, 0=off)
//   backwashState:    string   'idle'|'pending_confirm'|'running'
//   backwashEndTs:    number
//   antiFreezeNextTs: number   (next anti-freeze run)
//   antiFreezeEndTs:  number   (when current AF run ends)
//   lastOrpSuppressed:bool
// }

function getState(instId) {
  if (!poolState.has(instId)) {
    poolState.set(instId, {
      runtimeLoaded:     false,
      filtHoursToday:    0,
      filtLastOnTs:      0,
      filtDayKey:        '',
      spaEndTs:          0,
      backwashState:     'idle',
      backwashEndTs:     0,
      antiFreezeNextTs:  0,
      antiFreezeEndTs:   0,
      lastOrpSuppressed: false,
      // Heat source faults
      src1Fault:         false,
      src2Fault:         false,
      // Flow fault
      flowFaultStartTs:  0,
      flowFaultLatched:  false,
      flowFaultReason:   null,
      lastFaultTs:       0,
      // Lights
      lightsManual:      false,
      // pH- dosing
      phMinusLastTs:     0,
      phMinusDoseEndTs:  0,
      // pH+ dosing
      phPlusLastTs:      0,
      phPlusDoseEndTs:   0,
      // Cl dosing
      clLastTs:          0,
      clDoseEndTs:       0,
      lastReason:        '',
      spaSchedFiredDate: '',
    });
  }
  return poolState.get(instId);
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

function nowMin() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

function parseClock(s, fallback) {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const hh = Math.max(0, Math.min(23, Number(m[1])));
  const mm = Math.max(0, Math.min(59, Number(m[2])));
  return hh * 60 + mm;
}

// ── Temperature compensation for filtration hours ─────────────────────────
function targetFiltHours(tempWater) {
  if (tempWater === null)  return 6;   // default if no sensor
  if (tempWater < 24)      return 4;
  if (tempWater < 28)      return 6;
  if (tempWater < 30)      return 8;
  return 10;
}

// ── Ensure filter pump is ON (helper) ────────────────────────────────────
function ensureFilterOn(ctx, send, state, reason) {
  if (!ctx.isOn('filter_pump')) {
    send('filter_pump', 'ON', reason);
    if (state.filtLastOnTs === 0) state.filtLastOnTs = Date.now();
  }
}

function broadcastPoolStatus(ctx, state, extra = {}) {
  try {
    const status = extra.status || (state.flowFaultLatched ? 'fault' : (extra.backwash_running ? 'backwash' : (extra.anti_freeze_active ? 'anti_freeze' : (extra.spa_active ? 'spa' : (extra.filtration_active ? 'active' : 'idle')))));
    const reason = derivePoolReason(state, { ...extra, status, filt_hours_today: Math.round((state.filtHoursToday || 0) * 100) / 100 });
    state.lastReason = reason;
    ctx.broadcastState?.({
      status,
      last_reason: reason,
      spa_active: !!extra.spa_active,
      spa_remaining_min: extra.spa_remaining_min ?? null,
      filtration_active: !!extra.filtration_active,
      solar_active: !!extra.solar_active,
      heating_active: !!extra.heating_active,
      dosing_active: !!extra.dosing_active,
      heat_source_1_on: !!extra.heat_source_1_on,
      heat_source_2_on: !!extra.heat_source_2_on,
      filter_pump_on: !!extra.filter_pump_on,
      source_1_type: extra.source_1_type || null,
      source_2_type: extra.source_2_type || null,
      temp_water: extra.temp_water ?? null,
      temp_collector: extra.temp_collector ?? null,
      temp_buffer: extra.temp_buffer ?? null,
      temp_outdoor: extra.temp_outdoor ?? null,
      pressure: extra.pressure ?? null,
      ph_value: extra.ph_value ?? null,
      orp_value: extra.orp_value ?? null,
      level_ok: extra.level_ok ?? null,
      flow_switch_ok: extra.flow_switch_ok ?? null,
      pressure_high: !!extra.pressure_high,
      ph_alert: !!extra.ph_alert,
      orp_alert: !!extra.orp_alert,
      filter_window_active: !!extra.filter_window_active,
      filter_window_slot: extra.filter_window_slot || 'off',
      filter_target_met: !!extra.filter_target_met,
      flow_fault: !!state.flowFaultLatched,
      flow_fault_reason: state.flowFaultReason || null,
      hp1_fault: !!state.src1Fault,
      hp2_fault: !!state.src2Fault,
      backwash_state: state.backwashState || 'idle',
      backwash_running: state.backwashState === 'running',
      backwash_needed: state.backwashState === 'pending_confirm',
      anti_freeze_active: !!extra.anti_freeze_active,
      lights_on: !!extra.lights_on,
      lights_mode: extra.lights_mode || null,
      spa_jets_on: !!extra.spa_jets_on,
      dose_ph_minus_active: !!extra.dose_ph_minus_active,
      dose_ph_plus_active: !!extra.dose_ph_plus_active,
      dose_cl_active: !!extra.dose_cl_active,
      target_pool_temp: extra.target_pool_temp ?? null,
      filt_hours_today: Math.round((state.filtHoursToday || 0) * 100) / 100,
      filt_target_today: extra.filt_target_today ?? null,
      configured_solar: !!extra.configured_solar,
      configured_heating: !!extra.configured_heating,
      configured_backwash: !!extra.configured_backwash,
      configured_dosing: !!extra.configured_dosing,
	        configured_spa: !!extra.configured_spa,
      last_fault_ts: state.lastFaultTs || 0
    });
    saveRuntime(ctx, state);
  } catch (e) {}
}


// ── Main handler ──────────────────────────────────────────────────────────
function poolSpaHandler(ctx, send) {
  const instId = ctx.instance.id;
  const now    = Date.now();
  const state  = getState(instId);
  if (!state.runtimeLoaded) {
    applyRuntime(state, loadRuntime(ctx, instId));
    state.runtimeLoaded = true;
  }
  const nowM   = nowMin();

  // ── Read sensors ──────────────────────────────────────────────────────
  const tempWater    = ctx.value('temp_water');
  const tempCollect  = ctx.value('temp_collector');
  const tempBuffer   = ctx.value('temp_buffer');
  const tempOutdoor  = ctx.value('temp_outdoor');
  const pressureFilt = ctx.value('pressure_sensor');
  const levelOk      = ctx.state('level_sensor'); // 'ON' = water ok
  const phVal        = ctx.value('ph_sensor');
  const orpVal       = ctx.value('orp_sensor');

  // ── Read setpoints ────────────────────────────────────────────────────
  const poolTempTarget   = ctx.setting('pool_temp_target',   26);
  const solarDtOn        = ctx.setting('solar_dt_on',         5);
  const solarDtOff       = ctx.setting('solar_dt_off',        2);
  const bufferOverheat   = ctx.setting('buffer_overheat',    70);
  const backwashPressure = ctx.setting('backwash_pressure',   1.5); // bar
  const backwashDurMin   = ctx.setting('backwash_duration_min', 3);
  const spaBoostHours    = ctx.setting('spa_boost_hours',     2);
  const spaJetTimeoutH   = ctx.setting('spa_jet_timeout_h',   1);
  const afTemp           = ctx.setting('anti_freeze_temp',    2);   // °C
  const afRunMin         = ctx.setting('anti_freeze_run_min', 10);
  const afIntervalH      = ctx.setting('anti_freeze_interval_h', 1);
  const phMin            = ctx.setting('ph_min',              7.2);
  const phMax            = ctx.setting('ph_max',              7.8);
  const orpMin           = ctx.setting('orp_min',            650);  // mV
  const filtSched1       = ctx.settingStr('filt_schedule_1', '07:00');
  const filtSched2       = ctx.settingStr('filt_schedule_2', '19:00');
  const filtSched1Dur    = ctx.setting('filt_schedule_1_dur', 180); // minutes
  const filtSched2Dur    = ctx.setting('filt_schedule_2_dur', 180);
  const flowResetReq     = ctx.settingStr('_flow_reset', '0') === '1';
  const filterInverter   = ctx.settingStr('filter_profile', 'basic') === 'inverter';
  const filterSpeedFilt  = ctx.setting('filter_speed_filt_pct', 60);
  const filterSpeedHeat  = ctx.setting('filter_speed_heat_pct', 80);
  const filterSpeedAf    = ctx.setting('filter_speed_af_pct', 30);
  const spaSchedEnable   = ctx.settingStr('spa_schedule_enable', '0') === '1';
  const spaSchedTime     = ctx.settingStr('spa_schedule_time', '');
  const spaSchedDays     = ctx.settingStr('spa_schedule_days', 'daily');
  const spaSchedPreheatH = ctx.setting('spa_preheat_h', 1);

  if (flowResetReq) {
    state.flowFaultLatched = false;
    state.flowFaultReason = null;
    state.flowFaultStartTs = 0;
    ctx.setSetting('_flow_reset', '0');
  }

  // ── Day reset for filtration hour counter ─────────────────────────────
  const todayK = todayKey();
  if (state.filtDayKey !== todayK) {
    // Accumulate any running time before reset
    if (state.filtLastOnTs > 0 && ctx.isOn('filter_pump')) {
      state.filtHoursToday += (now - state.filtLastOnTs) / 3600000;
      state.filtLastOnTs = now;
    }
    state.filtHoursToday = 0;
    state.filtDayKey     = todayK;
  }

  // Track filter running hours
  if (ctx.isOn('filter_pump')) {
    if (state.filtLastOnTs === 0) state.filtLastOnTs = now;
    const delta = (now - state.filtLastOnTs) / 3600000;
    if (delta > 0 && delta < 1) {
      state.filtHoursToday += delta;
    }
    state.filtLastOnTs = now;
  } else {
    state.filtLastOnTs = 0;
  }

  // ── Anti-freeze protection ────────────────────────────────────────────
  if (tempOutdoor !== null && tempOutdoor < afTemp) {
    const afIntervalMs = afIntervalH * 3600000;
    const afRunMs      = afRunMin * 60000;

    if (state.antiFreezeEndTs > 0 && now < state.antiFreezeEndTs) {
      // Currently in anti-freeze run
      ensureFilterOn(ctx, send, state, `Anti-freeze: outdoor ${tempOutdoor}°C`);
      if (ctx.io('solar_pump') && ctx.isOn('solar_pump')) {
        send('solar_pump', 'OFF', 'Anti-freeze: stop solar during AF');
      }
    } else if (state.antiFreezeEndTs > 0 && now >= state.antiFreezeEndTs) {
      // AF run complete
      state.antiFreezeEndTs  = 0;
      state.antiFreezeNextTs = now + afIntervalMs;
    } else if (now >= state.antiFreezeNextTs) {
      // Time for next AF run
      state.antiFreezeEndTs = now + afRunMs;
      ensureFilterOn(ctx, send, state, `Anti-freeze: outdoor ${tempOutdoor}°C — running pump ${afRunMin} min`);
      console.log(`[POOL] Anti-freeze triggered at ${tempOutdoor}°C`);
    }
    // Don't proceed with normal logic during AF
    if (state.antiFreezeEndTs > 0) {
      sendFilterSpeed(ctx, send, instId, filterSpeedAf);
      broadcastPoolStatus(ctx, state, {
        status: 'anti_freeze',
        anti_freeze_active: true,
        filter_pump_on: !!ctx.isOn('filter_pump'),
        solar_active: !!(ctx.io('solar_pump') && ctx.isOn('solar_pump')),
        temp_water: tempWater,
        temp_collector: tempCollect,
        temp_buffer: tempBuffer,
        temp_outdoor: tempOutdoor,
        pressure: pressureFilt,
        target_pool_temp: poolTempTarget,
        filt_target_today: targetFiltHours(tempWater),
        last_reason: `Anti-freeze active${tempOutdoor != null ? ` at ${round1(tempOutdoor)}°C` : ''}`,
      });
      return;
    }
  } else {
    state.antiFreezeNextTs = 0;
    state.antiFreezeEndTs  = 0;
  }

  // ── Backwash logic (semi-automatic) ───────────────────────────────────
  if (ctx.io('backwash_valve')) {

    // Pressure-based detection
    if (pressureFilt !== null && pressureFilt >= backwashPressure && state.backwashState === 'idle') {
      state.backwashState = 'pending_confirm';
      ctx.notify({
        title:      '🔄 Pool: Backwash Needed',
        body:       `Filter pressure ${pressureFilt.toFixed(2)} bar >= ${backwashPressure} bar. Tap to confirm backwash cycle.`,
        level:      'warning',
        tag:        `pool_backwash_${instId}`,
        cooldown_s: 3600,
        action:     { key: '_backwash_confirmed', value: '1' },
      });
      console.log(`[POOL] Backwash needed: pressure ${pressureFilt} bar`);
    }

    // Manual confirm received
    const bwConfirm = ctx.settingStr('_backwash_confirmed', '0');
    if (bwConfirm === '1' && state.backwashState !== 'running') {
      // Safety: check level sensor if available
      const levelSafe = !ctx.io('level_sensor') || levelOk === 'ON' || levelOk === '1';
      if (!levelSafe) {
        ctx.notify({ title: '⚠️ Pool Backwash Blocked', body: 'Water level too low — backwash cancelled for safety.', level: 'critical', tag: `pool_bw_block_${instId}`, cooldown_s: 1800 });
        ctx.setSetting('_backwash_confirmed', '0');
        state.backwashState = 'idle';
      } else {
        // Start backwash
        state.backwashState = 'running';
        state.backwashEndTs = now + backwashDurMin * 60000;
        ctx.setSetting('_backwash_confirmed', '0');
        send('filter_pump',    'ON',  'Backwash: filter pump ON');
        send('backwash_valve', 'ON',  'Backwash: valve open');
        console.log(`[POOL] Backwash started — ${backwashDurMin} min`);
      }
    }

    // Running: wait for duration then stop
    if (state.backwashState === 'running') {
      if (now >= state.backwashEndTs) {
        send('backwash_valve', 'OFF', 'Backwash complete');
        state.backwashState = 'idle';
        ctx.notify({ title: '✅ Pool: Backwash Complete', body: 'Backwash cycle finished. Filter rinsed.', level: 'info', tag: `pool_bw_done_${instId}`, cooldown_s: 60 });
        console.log(`[POOL] Backwash complete`);
      } else {
        ensureFilterOn(ctx, send, state, 'Backwash running');
        sendFilterSpeed(ctx, send, instId, 100);
        broadcastPoolStatus(ctx, state, {
          status: 'backwash',
          filter_pump_on: !!ctx.isOn('filter_pump'),
          temp_water: tempWater,
          temp_collector: tempCollect,
          temp_buffer: tempBuffer,
          temp_outdoor: tempOutdoor,
          pressure: pressureFilt,
          target_pool_temp: poolTempTarget,
          filt_target_today: targetFiltHours(tempWater),
          last_reason: 'Backwash cycle running',
        });
        return; // don't run other logic during backwash
      }
    }
  }

  // ── Spa boost mode ────────────────────────────────────────────────────
  const spaBoostReq = ctx.settingStr('_spa_boost', '0') === '1';
  if (spaBoostReq && state.spaEndTs === 0) {
    state.spaEndTs = now + spaBoostHours * 3600000;
    console.log(`[POOL] Spa boost started — ${spaBoostHours}h`);
    // Trigger scene if configured
    const spaScene = ctx.settingStr('spa_scene_id', '');
    if (spaScene && ctx._engine?.scenesApi) {
      ctx._engine.scenesApi.activate(spaScene).catch(() => {});
    }
  }

  const spaActive = state.spaEndTs > 0 && now < state.spaEndTs;
  if (!spaBoostReq && state.spaEndTs > 0 && now >= state.spaEndTs) {
    // Spa boost ended
    state.spaEndTs = 0;
    if (ctx.io('spa_jets') && ctx.isOn('spa_jets')) {
      send('spa_jets', 'OFF', 'Spa boost ended');
    }
    ctx.setSetting('_spa_boost', '0');
    console.log(`[POOL] Spa boost ended`);
  }

  if (spaActive) {
    ensureFilterOn(ctx, send, state, 'Spa boost active');
    // Jets with timeout
    const jetTimeoutMs = spaJetTimeoutH * 3600000;
    if (ctx.io('spa_jets') && !ctx.isOn('spa_jets')) {
      send('spa_jets', 'ON', `Spa boost: jets ON (timeout ${spaJetTimeoutH}h)`);
    }
    // Lights if mapped
    if (ctx.io('lights') && !ctx.isOn('lights')) {
      send('lights', 'ON', 'Spa boost: lights ON');
    }
  } else if (!spaActive && ctx.io('spa_jets') && ctx.isOn('spa_jets')) {
    send('spa_jets', 'OFF', 'Spa boost off — jets OFF');
  }

  // ── Spa scheduling (auto pre-heat + scheduled boost) ──────────────────
  if (spaSchedEnable && spaSchedTime) {
    const schedMin = parseClock(spaSchedTime, -1);
    if (schedMin >= 0) {
      const todayDay = new Date().getDay(); // 0=Sun, 6=Sat
      const dayMatch =
        spaSchedDays === 'daily' ||
        (spaSchedDays === 'weekdays' && todayDay >= 1 && todayDay <= 5) ||
        (spaSchedDays === 'weekends' && (todayDay === 0 || todayDay === 6));
      if (dayMatch) {
        const preheatMin = Math.round(spaSchedPreheatH * 60);
        // Pre-heat window: keep filter running so heat source can work
        if (nowM >= schedMin - preheatMin && nowM < schedMin) {
          ensureFilterOn(ctx, send, state, `Spa pre-heat: scheduled at ${spaSchedTime}`);
        }
        // Auto-trigger spa boost at schedule time (once per day, 5-min window)
        const firedKey = `${todayK}_${spaSchedTime}`;
        if (nowM >= schedMin && nowM < schedMin + 5 && state.spaEndTs === 0 && state.spaSchedFiredDate !== firedKey) {
          state.spaEndTs = now + spaBoostHours * 3600000;
          state.spaSchedFiredDate = firedKey;
          const spaScene = ctx.settingStr('spa_scene_id', '');
          if (spaScene && ctx._engine?.scenesApi) {
            ctx._engine.scenesApi.activate(spaScene).catch(() => {});
          }
          ctx.notify({
            title: '🛁 Spa: Scheduled Boost Started',
            body:  `Spa boost started as scheduled at ${spaSchedTime}.`,
            level: 'info',
            tag:   `pool_spa_sched_${instId}`,
            cooldown_s: 3600,
          });
          console.log(`[POOL] Spa scheduled boost started at ${spaSchedTime}`);
        }
      }
    }
  }

  // ── Solar: buffer thermal dump → heat pool ────────────────────────────
  if (ctx.io('solar_pump') && tempBuffer !== null && tempBuffer >= bufferOverheat) {
    ensureFilterOn(ctx, send, state, `Solar thermal dump: buffer ${tempBuffer}°C`);
    if (!ctx.isOn('solar_pump')) {
      send('solar_pump', 'ON', `Thermal dump: buffer ${tempBuffer}°C — heating pool`);
    }
    // Stop heater during dump (already have heat)
    if (ctx.io('heater') && ctx.isOn('heater')) {
      send('heater', 'OFF', 'Thermal dump active — heater OFF');
    }
  }
  // ── Solar: standard differential ─────────────────────────────────────
  else if (ctx.io('solar_pump') && tempCollect !== null && tempWater !== null) {
    const diff    = tempCollect - tempWater;
    const solarOn = ctx.isOn('solar_pump');
    const poolFull= tempWater >= poolTempTarget;

    if (!solarOn && diff >= solarDtOn && !poolFull) {
      ensureFilterOn(ctx, send, state, `Solar: dT=${diff.toFixed(1)}°C`);
      send('solar_pump', 'ON', `Solar: dT=${diff.toFixed(1)}°C >= ${solarDtOn}°C — heating pool`);
    } else if (solarOn && (diff <= solarDtOff || poolFull)) {
      send('solar_pump', 'OFF', poolFull
        ? `Pool reached target ${poolTempTarget}°C — solar OFF`
        : `Solar: dT=${diff.toFixed(1)}°C <= ${solarDtOff}°C — pump OFF`);
    }
  }

  // ── HP Fault & Flow checks ───────────────────────────────────────────
  const defrostActive = ctx.io('hp_defrost') && ctx.isOn('hp_defrost');

  if (ctx.io('hp_1_fault') && !defrostActive) {
    const hp1Fault = ctx.isOn('hp_1_fault');
    if (hp1Fault && !state.src1Fault) {
      state.src1Fault = true;
      send('heat_source_1', 'OFF', 'HP1 fault — source 1 shutdown');
      ctx.notify({ title: '⚠️ Pool HP1 Fault', body: 'Heat pump 1 fault. Source 1 disabled. Manual reset required.', level: 'critical', tag: `pool_hp1_${instId}`, cooldown_s: 3600 });
    }
    if (!hp1Fault && ctx.settingStr('_hp1_reset','0') === '1') {
      state.src1Fault = false;
      ctx.setSetting('_hp1_reset','0');
    }
  }

  if (ctx.io('hp_2_fault') && !defrostActive) {
    const hp2Fault = ctx.isOn('hp_2_fault');
    if (hp2Fault && !state.src2Fault) {
      state.src2Fault = true;
      send('heat_source_2', 'OFF', 'HP2 fault — source 2 shutdown');
      ctx.notify({ title: '⚠️ Pool HP2 Fault', body: 'Heat pump 2 fault. Source 2 disabled. Manual reset required.', level: 'critical', tag: `pool_hp2_${instId}`, cooldown_s: 3600 });
    }
    if (!hp2Fault && ctx.settingStr('_hp2_reset','0') === '1') {
      state.src2Fault = false;
      ctx.setSetting('_hp2_reset','0');
    }
  }    

  // Flow switch: filter ON but no flow for > 60s → fault
  if (ctx.io('flow_switch') && ctx.isOn('filter_pump')) {
    const flowOk = ctx.isOn('flow_switch');
    if (!flowOk) {
      if (state.flowFaultStartTs === 0) state.flowFaultStartTs = now;
      if (now - state.flowFaultStartTs > 60000) {
        state.flowFaultLatched = true;
        state.flowFaultReason = 'no_flow';
        state.lastFaultTs = now;
        send('filter_pump', 'OFF', 'Flow fault: no flow detected');
        if (ctx.io('heat_source_1')) send('heat_source_1', 'OFF', 'Flow fault shutdown');
        if (ctx.io('heat_source_2')) send('heat_source_2', 'OFF', 'Flow fault shutdown');
        if (ctx.io('solar_pump')) send('solar_pump', 'OFF', 'Flow fault shutdown');
        if (ctx.io('spa_jets')) send('spa_jets', 'OFF', 'Flow fault shutdown');
        ctx.notify({ title: '🚨 Pool Flow Fault', body: 'Filter pump running but no flow. All sources shut down.', level: 'critical', tag: `pool_flow_${instId}`, cooldown_s: 1800 });
        sendFilterSpeed(ctx, send, instId, 0);
        broadcastPoolStatus(ctx, state, {
          status: 'fault',
          filter_pump_on: false,
          temp_water: tempWater,
          temp_collector: tempCollect,
          temp_buffer: tempBuffer,
          temp_outdoor: tempOutdoor,
          pressure: pressureFilt,
          target_pool_temp: poolTempTarget,
          filt_target_today: targetFiltHours(tempWater),
          last_reason: 'Flow fault shutdown — no flow detected',
        });
        return;
      }
    } else {
      state.flowFaultStartTs = 0;
    }
  }

  if (state.flowFaultLatched) {
    if (ctx.isOn('filter_pump')) send('filter_pump', 'OFF', 'Latched flow fault');
    if (ctx.io('heat_source_1') && ctx.isOn('heat_source_1')) send('heat_source_1', 'OFF', 'Latched flow fault');
    if (ctx.io('heat_source_2') && ctx.isOn('heat_source_2')) send('heat_source_2', 'OFF', 'Latched flow fault');
    if (ctx.io('solar_pump') && ctx.isOn('solar_pump')) send('solar_pump', 'OFF', 'Latched flow fault');
    if (ctx.io('spa_jets') && ctx.isOn('spa_jets')) send('spa_jets', 'OFF', 'Latched flow fault');
    sendFilterSpeed(ctx, send, instId, 0);
    broadcastPoolStatus(ctx, state, {
      status: 'fault',
      filter_pump_on: false,
      temp_water: tempWater,
      temp_collector: tempCollect,
      temp_buffer: tempBuffer,
      temp_outdoor: tempOutdoor,
      pressure: pressureFilt,
      target_pool_temp: poolTempTarget,
      filt_target_today: targetFiltHours(tempWater),
      last_reason: 'Flow fault latched — manual reset required',
    });
    return;
  }

  // ── Heat source: fallback (solar priority) ────────────────────────────
  if (ctx.io('heat_source_1') && tempWater !== null) {
    const src1Type     = ctx.settingStr('heat_source_1_type', 'boiler');
    const src2Type     = ctx.settingStr('heat_source_2_type', 'none');
    const hasSrc2      = ctx.io('heat_source_2') && src2Type !== 'none';
    const solarRunning = ctx.io('solar_pump') && ctx.isOn('solar_pump');
    const needsHeat    = spaActive
      ? tempWater < poolTempTarget + 4
      : tempWater < poolTempTarget - 2;
    const satisfied    = spaActive
      ? tempWater >= poolTempTarget + 4
      : tempWater >= poolTempTarget;

    const src1On = ctx.isOn('heat_source_1');
    const src2On = hasSrc2 && ctx.isOn('heat_source_2');

    if (needsHeat && !solarRunning) {
      if (!state.src1Fault && !src1On) {
        ensureFilterOn(ctx, send, state, `${src1Type}: pool ${tempWater}°C`);
        send('heat_source_1', 'ON', `${src1Type}: pool ${tempWater}°C — solar not available`);
      } else if (state.src1Fault && hasSrc2 && !state.src2Fault && !src2On) {
        ensureFilterOn(ctx, send, state, `${src2Type} fallback: pool ${tempWater}°C`);
        send('heat_source_2', 'ON', `HP1 fault fallback: ${src2Type} ON`);
      }
    } else if (satisfied || solarRunning) {
      if (src1On) send('heat_source_1', 'OFF', solarRunning ? 'Solar running — source 1 OFF' : `Pool ${tempWater}°C satisfied`);
      if (src2On) send('heat_source_2', 'OFF', solarRunning ? 'Solar running — source 2 OFF' : `Pool ${tempWater}°C satisfied`);
    }
  }

  // ── Filtration schedule ───────────────────────────────────────────────
  const targetH   = targetFiltHours(tempWater);
  const metTarget = state.filtHoursToday >= targetH;

  // Check if within schedule windows
  const inSched1 = (() => {
    if (!filtSched1) return false;
    const start = parseClock(filtSched1, 7*60), end = start + filtSched1Dur;
    return nowM >= start && nowM < end;
  })();
  const inSched2 = (() => {
    if (!filtSched2) return false;
    const start = parseClock(filtSched2, 19*60), end = start + filtSched2Dur;
    return nowM >= start && nowM < end;
  })();

  const inSchedWindow = inSched1 || inSched2;
  const filterOn = ctx.isOn('filter_pump');

  if (inSchedWindow && !metTarget && !filterOn) {
    send('filter_pump', 'ON', `Filtration: ${state.filtHoursToday.toFixed(1)}h/${targetH}h`);
  } else if (!inSchedWindow && filterOn && !spaActive) {
    // Only stop if nothing else needs it running
    const solarNeedsIt = ctx.io('solar_pump') && ctx.isOn('solar_pump');
    const heaterNeedsIt= ctx.io('heater') && ctx.isOn('heater');
    if (!solarNeedsIt && !heaterNeedsIt) {
      send('filter_pump', 'OFF', 'Filtration window ended');
    }
  }

  // ── Chemistry alerts ──────────────────────────────────────────────────
  if (phVal !== null) {
    const phOk = phVal >= phMin && phVal <= phMax;

    if (!phOk) {
      ctx.notify({
        title: '🧪 Pool: pH Alert',
        body:  phVal < phMin
          ? `pH ${phVal.toFixed(2)} too low (min ${phMin}). Add pH+ (sodium carbonate).`
          : `pH ${phVal.toFixed(2)} too high (max ${phMax}). Add pH- (hydrochloric acid).`,
        level: 'warning',
        tag:   `pool_ph_${instId}`,
        cooldown_s: 14400,
      });
    }

    // ORP/Chlorine — only alert if pH is OK (otherwise reading is unreliable)
    if (orpVal !== null) {
      if (!phOk) {
        if (!state.lastOrpSuppressed) {
          console.log(`[POOL] ORP alert suppressed: pH ${phVal.toFixed(2)} out of range — fix pH first`);
          state.lastOrpSuppressed = true;
        }
      } else {
        state.lastOrpSuppressed = false;
        if (orpVal < orpMin) {
          ctx.notify({
            title: '🟡 Pool: Low Chlorine',
            body:  `ORP ${orpVal} mV < ${orpMin} mV. pH is OK — pool needs chlorine.`,
            level: 'warning',
            tag:   `pool_orp_${instId}`,
            cooldown_s: 14400,
          });
        }
      }
    }
  }

  // Water temp alert
  if (tempWater !== null && tempWater > 32) {
    ctx.notify({
      title: '🌡️ Pool: High Water Temperature',
      body:  `Pool water is ${tempWater}°C. Bacteria risk increases above 30°C. Increase filtration and check chlorine.`,
      level: 'warning',
      tag:   `pool_temp_${instId}`,
      cooldown_s: 7200,
    });
  }

  // ── Pool Lights ───────────────────────────────────────────────────────
  if (ctx.io('lights')) {
    const lightsMode      = ctx.settingStr('lights_mode', 'schedule');
    const lightsManualOn  = ctx.settingStr('lights_manual', '0') === '1';
    const lightsSchedOn   = ctx.settingStr('lights_schedule_on',  '20:00');
    const lightsSchedOff  = ctx.settingStr('lights_schedule_off', '23:00');
    const lightsSunOffset = ctx.setting('lights_sunset_offset', 0);  // min after sunset
    const lightsLuxThr    = ctx.setting('lights_lux_threshold', 200);
    const luxVal          = ctx.value('lux_sensor');
    const lightsOn        = ctx.isOn('lights');

    let wantLights = false;

    if (lightsMode === 'manual') {
      wantLights = lightsManualOn;

    } else if (lightsMode === 'schedule') {
      const [onH, onM]   = lightsSchedOn.split(':').map(Number);
      const [offH, offM] = lightsSchedOff.split(':').map(Number);
      const onMin  = onH * 60 + onM;
      const offMin = offH * 60 + offM;
      wantLights = offMin > onMin
        ? (nowM >= onMin && nowM < offMin)
        : (nowM >= onMin || nowM < offMin); // overnight schedule

    } else if (lightsMode === 'sunset') {
      // Get site coords for sunset calc
      const site = ctx._engine?.db?.prepare(`
        SELECT s.lat, s.lon FROM sites s
        JOIN device_site ds ON ds.site_id = s.id
        JOIN io io ON io.device_id = ds.device_id
        JOIN module_mappings mm ON mm.io_id = io.id
        WHERE mm.instance_id = ? LIMIT 1
      `)?.get?.(ctx.instance.id);
      if (site) {
        const sun = getSunTimes(Number(site.lat), Number(site.lon));
        if (sun) {
          const sunsetMin = sun.sunset + lightsSunOffset;
          // ON from sunset until schedule_off
          const [offH2, offM2] = lightsSchedOff.split(':').map(Number);
          const offMin2 = offH2 * 60 + offM2;
          wantLights = nowM >= sunsetMin || nowM < offMin2;
        }
      }

    } else if (lightsMode === 'lux') {
      wantLights = luxVal !== null ? luxVal < lightsLuxThr : false;
    }

    // Spa boost always overrides lights ON
    if (spaActive) wantLights = true;

    if (wantLights && !lightsOn) send('lights', 'ON',  `Pool lights ON (mode: ${lightsMode})`);
    if (!wantLights && lightsOn) send('lights', 'OFF', `Pool lights OFF (mode: ${lightsMode})`);
  }

  // ── Dosing Pumps (pH+, pH-, Cl) ──────────────────────────────────────
  // SAFETY: Never dose if filter pump is OFF — chemicals would sit in pipe
  const filterRunning = ctx.isOn('filter_pump');

  const phDoseSec  = ctx.setting('ph_dose_sec',  30);
  const phWaitMin  = ctx.setting('ph_wait_min',   30);
  const clDoseSec  = ctx.setting('cl_dose_sec',   30);
  const clWaitMin  = ctx.setting('cl_wait_min',   60);
  const phWaitMs   = phWaitMin * 60000;
  const clWaitMs   = clWaitMin * 60000;

  // pH- pump (lower pH when too high)
  if (ctx.io('ph_minus_pump') && phVal !== null) {
    const doseRunning = state.phMinusDoseEndTs > 0 && now < state.phMinusDoseEndTs;
    const doseEnded   = state.phMinusDoseEndTs > 0 && now >= state.phMinusDoseEndTs;
    const waitOver    = now - state.phMinusLastTs > phWaitMs;

    if (doseEnded) {
      // Dose just finished — turn off and start wait
      if (ctx.isOn('ph_minus_pump')) send('ph_minus_pump', 'OFF', 'pH- dose complete — waiting');
      state.phMinusLastTs   = now;
      state.phMinusDoseEndTs = 0;
    } else if (doseRunning) {
      // Keep running
      if (!ctx.isOn('ph_minus_pump')) send('ph_minus_pump', 'ON', 'pH- dosing...');
    } else if (phVal > phMax && filterRunning && waitOver) {
      // Start new dose
      state.phMinusDoseEndTs = now + phDoseSec * 1000;
      send('ph_minus_pump', 'ON', `pH ${phVal.toFixed(2)} > ${phMax} — dosing pH- for ${phDoseSec}s`);
      console.log(`[POOL] pH- dose started: pH=${phVal}`);
    } else if (!filterRunning && phVal > phMax) {
      console.log(`[POOL] pH- needed but filter OFF — waiting`);
    }
  }

  // pH+ pump (raise pH when too low)
  if (ctx.io('ph_plus_pump') && phVal !== null) {
    const doseRunning = state.phPlusDoseEndTs > 0 && now < state.phPlusDoseEndTs;
    const doseEnded   = state.phPlusDoseEndTs > 0 && now >= state.phPlusDoseEndTs;
    const waitOver    = now - state.phPlusLastTs > phWaitMs;

    if (doseEnded) {
      if (ctx.isOn('ph_plus_pump')) send('ph_plus_pump', 'OFF', 'pH+ dose complete — waiting');
      state.phPlusLastTs    = now;
      state.phPlusDoseEndTs = 0;
    } else if (doseRunning) {
      if (!ctx.isOn('ph_plus_pump')) send('ph_plus_pump', 'ON', 'pH+ dosing...');
    } else if (phVal < phMin && filterRunning && waitOver) {
      state.phPlusDoseEndTs = now + phDoseSec * 1000;
      send('ph_plus_pump', 'ON', `pH ${phVal.toFixed(2)} < ${phMin} — dosing pH+ for ${phDoseSec}s`);
      console.log(`[POOL] pH+ dose started: pH=${phVal}`);
    } else if (!filterRunning && phVal < phMin) {
      console.log(`[POOL] pH+ needed but filter OFF — waiting`);
    }
  }

  // Cl dosing pump (raise ORP/chlorine)
  // Only dose if pH is in range — otherwise ORP reading is unreliable
    if (ctx.io('cl_pump') && orpVal !== null) {
    const phOkForCl   = phVal === null || (phVal >= phMin && phVal <= phMax);
    const doseRunning = state.clDoseEndTs > 0 && now < state.clDoseEndTs;
    const doseEnded   = state.clDoseEndTs > 0 && now >= state.clDoseEndTs;
    const waitOver    = now - state.clLastTs > clWaitMs;

    if (doseEnded) {
      if (ctx.isOn('cl_pump')) send('cl_pump', 'OFF', 'Cl dose complete — waiting');
      state.clLastTs    = now;
      state.clDoseEndTs = 0;
    } else if (doseRunning) {
      if (!ctx.isOn('cl_pump')) send('cl_pump', 'ON', 'Cl dosing...');
    } else if (orpVal < orpMin && filterRunning && phOkForCl && waitOver) {
      state.clDoseEndTs = now + clDoseSec * 1000;
      send('cl_pump', 'ON', `ORP ${orpVal} mV < ${orpMin} mV — dosing Cl for ${clDoseSec}s`);
      console.log(`[POOL] Cl dose started: ORP=${orpVal}mV`);
    } else if (!filterRunning && orpVal < orpMin) {
      console.log(`[POOL] Cl needed but filter OFF — waiting`);
    } else if (!phOkForCl && orpVal < orpMin) {
      console.log(`[POOL] Cl suppressed: pH ${phVal?.toFixed(2)} out of range — fix pH first`);
    }
  }


  const source1On = !!(ctx.io('heat_source_1') && ctx.isOn('heat_source_1'));
  const source2On = !!(ctx.io('heat_source_2') && ctx.isOn('heat_source_2'));
  const solarOn = !!(ctx.io('solar_pump') && ctx.isOn('solar_pump'));
  const filterRunningNow = !!ctx.isOn('filter_pump');
  const lightsModeFinal = ctx.settingStr('lights_mode', 'schedule');
  const spaRemainingMin = spaActive ? Math.max(0, Math.ceil((state.spaEndTs - now) / 60000)) : 0;
  const levelSafe = !ctx.io('level_sensor') ? null : (levelOk === 'ON' || levelOk === '1' || levelOk === 1 || levelOk === true);
  const flowSwitchOk = !ctx.io('flow_switch') ? null : !!ctx.isOn('flow_switch');
  const heatingActive = source1On || source2On;
  const dosingActive = !!(ctx.io('ph_minus_pump') && ctx.isOn('ph_minus_pump'))
    || !!(ctx.io('ph_plus_pump') && ctx.isOn('ph_plus_pump'))
    || !!(ctx.io('cl_pump') && ctx.isOn('cl_pump'));

  // ── Variable speed filter pump ────────────────────────────────────────
  if (filterInverter) {
    let spd = 0;
    if (filterRunningNow) {
      if (spaActive) spd = 100;
      else if (heatingActive || solarOn) spd = filterSpeedHeat;
      else spd = filterSpeedFilt;
    }
    sendFilterSpeed(ctx, send, instId, spd);
  }

  broadcastPoolStatus(ctx, state, {
    spa_active: spaActive,
    spa_remaining_min: spaRemainingMin,
    filtration_active: filterRunningNow,
    solar_active: solarOn,
    heating_active: heatingActive,
    dosing_active: dosingActive,
    heat_source_1_on: source1On,
    heat_source_2_on: source2On,
    filter_pump_on: filterRunningNow,
    source_1_type: ctx.settingStr('heat_source_1_type', 'boiler'),
    source_2_type: ctx.settingStr('heat_source_2_type', 'none'),
    temp_water: tempWater,
    temp_collector: tempCollect,
    temp_buffer: tempBuffer,
    temp_outdoor: tempOutdoor,
    pressure: pressureFilt,
    ph_value: phVal,
    orp_value: orpVal,
    level_ok: levelSafe,
    flow_switch_ok: flowSwitchOk,
    pressure_high: pressureFilt !== null && pressureFilt >= backwashPressure,
    ph_alert: phVal !== null && (phVal < phMin || phVal > phMax),
    orp_alert: orpVal !== null && (phVal === null || (phVal >= phMin && phVal <= phMax)) && orpVal < orpMin,
    filter_window_active: inSchedWindow,
    filter_window_slot: inSched1 ? 'schedule_1' : (inSched2 ? 'schedule_2' : 'off'),
    filter_target_met: metTarget,
    lights_on: !!(ctx.io('lights') && ctx.isOn('lights')),
    lights_mode: lightsModeFinal,
    spa_jets_on: !!(ctx.io('spa_jets') && ctx.isOn('spa_jets')),
    dose_ph_minus_active: !!(ctx.io('ph_minus_pump') && ctx.isOn('ph_minus_pump')),
    dose_ph_plus_active: !!(ctx.io('ph_plus_pump') && ctx.isOn('ph_plus_pump')),
    dose_cl_active: !!(ctx.io('cl_pump') && ctx.isOn('cl_pump')),
    target_pool_temp: poolTempTarget,
    filt_target_today: targetH,
    configured_solar: !!(ctx.io('solar_pump') || ctx.io('temp_collector') || ctx.io('temp_buffer')),
    configured_heating: !!(ctx.io('heat_source_1') || ctx.io('heat_source_2')),
    configured_backwash: !!(ctx.io('backwash_valve') || ctx.io('pressure_sensor')),
    configured_dosing: !!(ctx.io('ph_sensor') || ctx.io('orp_sensor') || ctx.io('ph_minus_pump') || ctx.io('ph_plus_pump') || ctx.io('cl_pump')),
    configured_spa: !!(ctx.io('spa_jets') || ctx.settingStr('spa_scene_id', '')),
    backwash_needed: state.backwashState === 'pending_confirm',
    last_reason: derivePoolReason(state, {
      spa_active: spaActive,
      spa_remaining_min: spaRemainingMin,
      filtration_active: filterRunningNow,
      solar_active: solarOn,
      heating_active: heatingActive,
      temp_water: tempWater,
      temp_collector: tempCollect,
      ph_alert: phVal !== null && (phVal < phMin || phVal > phMax),
      orp_alert: orpVal !== null && (phVal === null || (phVal >= phMin && phVal <= phMax)) && orpVal < orpMin,
      backwash_needed: state.backwashState === 'pending_confirm',
      filt_target_today: targetH,
      filt_hours_today: state.filtHoursToday,
    }),
  });

  ctx.setSetting('_filt_hours_today', String(Math.round(state.filtHoursToday * 100) / 100));
  ctx.setSetting('_filt_target_today', String(targetH));
  }

// ── Module definition ─────────────────────────────────────────────────────
const POOL_SPA_MODULE = {
  id:          'pool_spa',
  name:        'Pool & Spa',
  icon:        '🏊',
  description: 'Pool filtration with temperature compensation, solar priority heating, buffer thermal dump, anti-freeze, semi-auto backwash, chemistry alerts, automatic pH/ORP/Cl dosing, variable-speed filter pump, and Spa boost mode with scheduling.',
  color:       '#06b6d4',
  category:    'hydraulic',

  inputs: [
    { key: 'filter_pump',     label: 'Filter Pump',              type: 'relay',                required: true,
      description: "Main pool filtration pump relay. Runs on a daily schedule adjusted for temperature. All other functions (heating, dosing) are blocked when the pump is off." },
    { key: 'temp_water',      label: 'Pool Water Temp',          type: 'sensor', unit: '°C',   required: true,
      description: "Pool water temperature sensor. Primary control signal for heating, anti-freeze, and filtration duration calculations." },
    { key: 'solar_pump',      label: 'Solar Pump',               type: 'relay',                required: false,
      description: "Solar heating pump relay. Circulates water through solar collectors when the collector is hotter than the pool. Free heating from the sun." },
    { key: 'temp_collector',  label: 'Solar Collector Temp',     type: 'sensor', unit: '°C',   required: false,
      description: "Temperature sensor at the solar collector outlet. Used to calculate the differential (collector − pool) for solar pump control." },
    { key: 'temp_buffer',     label: 'Solar Buffer Temp',        type: 'sensor', unit: '°C',   required: false,
      description: "Temperature in the solar buffer tank (if present). Used to dump excess solar heat to the pool when the buffer is too hot." },
    { key: 'heat_source_1',   label: 'Heat Source 1 (Heater/HP)',type: 'relay',                required: false,
      description: "Primary auxiliary heater relay (heat pump or electric heater). Activates when the pool temperature drops below the target and solar heating is insufficient." },
    { key: 'heat_source_2',   label: 'Heat Source 2 (Fallback)', type: 'relay',                required: false,
      description: "Fallback heat source. Used when heat source 1 is in fault or requires backup." },
    { key: 'flow_switch',     label: 'Flow Switch (DI)',          type: 'sensor',               required: false,
      description: "Digital flow switch confirming water circulation. Heat sources are locked out if there is no flow, protecting against dry running." },
    { key: 'hp_1_fault',      label: 'HP1 General Fault (DI)',   type: 'sensor',               required: false,
      description: "Heat pump 1 fault signal (ON = fault detected). System switches to heat source 2 and sends an alarm." },
    { key: 'hp_2_fault',      label: 'HP2 General Fault (DI)',   type: 'sensor',               required: false,
      description: "Heat pump 2 fault signal." },
    { key: 'hp_defrost',      label: 'HP Defrost Active (DI)',   type: 'sensor',               required: false,
      description: "Heat pump defrost cycle active signal. Pool heating is paused during defrost." },
    { key: 'backwash_valve',  label: 'Backwash Valve',           type: 'relay',                required: false,
      description: "Valve relay that diverts water flow for filter backwash. Opened during scheduled backwash cycles to clean the sand filter." },
    { key: 'level_sensor',    label: 'Water Level Sensor (DI)',  type: 'sensor',               required: false,
      description: "Digital water level sensor. Triggers an alarm and optionally stops the pump if the pool level is too low." },
    { key: 'pressure_sensor', label: 'Filter Pressure (bar)',    type: 'sensor', unit: 'bar',  required: false,
      description: "Pressure gauge on the filter outlet. High pressure (above threshold) indicates a clogged filter and triggers a backwash alarm." },
    { key: 'ph_sensor',       label: 'pH Sensor',                type: 'sensor', unit: 'pH',   required: false,
      description: "Pool water pH sensor. Ideal range is 7.2–7.6. The system activates the pH+ or pH- dosing pump to maintain this range." },
    { key: 'orp_sensor',      label: 'ORP / Chlorine (mV)',      type: 'sensor', unit: 'mV',   required: false,
      description: "ORP (Oxidation-Reduction Potential) sensor indicating chlorine effectiveness. Typical target: 650–750 mV. Low ORP triggers chlorine dosing." },
    { key: 'spa_jets',        label: 'Spa Jets Relay',           type: 'relay',                required: false,
      description: "Spa jet circulation pump relay. Controlled independently with a timer or scene, separate from the main filtration pump." },
    { key: 'lights',          label: 'Pool / Spa Lights',        type: 'relay',                required: false,
      description: "Pool or spa underwater lights relay. Can be controlled automatically at sunset or via scenes." },
    { key: 'lux_sensor',      label: 'Lux Sensor (for lights)',  type: 'sensor', unit: 'lux',  required: false,
      description: "Ambient light sensor used to automatically activate pool lights when it gets dark." },
    { key: 'ph_minus_pump',   label: 'pH- Dosing Pump',          type: 'relay',                required: false,
      description: "Peristaltic pump that injects pH reducer (muriatic acid). Activated when pH is above the upper limit." },
    { key: 'ph_plus_pump',    label: 'pH+ Dosing Pump',          type: 'relay',                required: false,
      description: "Peristaltic pump that injects pH increaser (sodium carbonate). Activated when pH is below the lower limit." },
    { key: 'cl_pump',         label: 'Chlorine Dosing Pump',     type: 'relay',                required: false,
      description: "Chlorine/ORP dosing pump. Activated when ORP is below the target, indicating insufficient disinfection." },
    { key: 'temp_outdoor',    label: 'Outdoor Temp (anti-freeze)',type: 'sensor', unit: '°C',  required: false,
      description: "Outdoor temperature sensor for anti-freeze protection. When temperature drops near freezing, the system circulates water to prevent pipe damage." },
    { key: 'filter_speed',    label: 'Filter Pump Speed (0–100%)',type: 'ao',     unit: '%',   required: false,
      description: "Analog output for variable-speed filter pump VFD. Sends 0–100% speed reference. Requires filter_profile = inverter." },
  ],

  groups: [
    { id: 'filtration', label: '💧 Filtration',      open: true,  requires: null              },
    { id: 'heating',    label: '🌡️ Heating',          open: true,  requires: null              },
    { id: 'sources',    label: '🔥 Heat Sources',      open: false, requires: null              },
    { id: 'faults',     label: '🚨 Faults & Flow',     open: false, requires: null              },
    { id: 'solar',      label: '☀️ Solar',             open: false, requires: 'temp_collector'  },
    { id: 'antifreeze', label: '🧊 Anti-Freeze',       open: false, requires: 'temp_outdoor'    },
    { id: 'backwash',   label: '🔄 Backwash',          open: false, requires: 'backwash_valve'  },
    { id: 'lights',     label: '💡 Lights',            open: false, requires: 'lights'          },
    { id: 'dosing',     label: '🧪 Dosing Pumps',      open: false, requires: 'ph_sensor'       },
    { id: 'spa',        label: '🛁 Spa Mode',          open: false, requires: null              },
    { id: 'chemistry',  label: '🧪 Chemistry Alerts',  open: false, requires: 'ph_sensor'       },
  ],

  setpoints: [
    // Filtration
    { group: 'filtration', key: 'filt_schedule_1',        label: 'Schedule 1 start',      type: 'text',   default: '07:00' },
    { group: 'filtration', key: 'filt_schedule_1_dur',    label: 'Schedule 1 duration',   type: 'number', unit: 'min', step: 15, default: 180 },
    { group: 'filtration', key: 'filt_schedule_2',        label: 'Schedule 2 start',      type: 'text',   default: '19:00' },
    { group: 'filtration', key: 'filt_schedule_2_dur',    label: 'Schedule 2 duration',   type: 'number', unit: 'min', step: 15, default: 180 },
    { group: 'filtration', key: 'filter_profile',         label: 'Pump mode',             type: 'select', options: ['basic','inverter'], default: 'basic' },
    { group: 'filtration', key: 'filter_speed_filt_pct',  label: 'Speed — filtration',    type: 'number', unit: '%', step: 5, default: 60 },
    { group: 'filtration', key: 'filter_speed_heat_pct',  label: 'Speed — heating',       type: 'number', unit: '%', step: 5, default: 80 },
    { group: 'filtration', key: 'filter_speed_af_pct',    label: 'Speed — anti-freeze',   type: 'number', unit: '%', step: 5, default: 30 },

    // Heating
    { group: 'heating',    key: 'pool_temp_target',    label: 'Pool target temp',      type: 'number', unit: '°C', step: 0.5, default: 26  },

    // Heat sources
    { group: 'sources', key: 'heat_source_1_type', label: 'Source 1 type', type: 'select', options: ['boiler','heatpump'], default: 'boiler' },
    { group: 'sources', key: 'heat_source_2_type', label: 'Source 2 type', type: 'select', options: ['none','boiler','heatpump'], default: 'none' },
    // Fault resets
    { group: 'faults',  key: '_hp1_reset', label: 'Reset HP1 fault', type: 'select', options: ['0','1'], default: '0' },
    { group: 'faults',  key: '_hp2_reset', label: 'Reset HP2 fault', type: 'select', options: ['0','1'], default: '0' },

    // Solar
    { group: 'solar',      key: 'solar_dt_on',         label: 'Solar dT ON',           type: 'number', unit: '°C', step: 0.5, default: 5   },
    { group: 'solar',      key: 'solar_dt_off',        label: 'Solar dT OFF',          type: 'number', unit: '°C', step: 0.5, default: 2   },
    { group: 'solar',      key: 'buffer_overheat',     label: 'Buffer thermal dump >', type: 'number', unit: '°C', step: 1,   default: 70  },

    // Anti-freeze
    { group: 'antifreeze', key: 'anti_freeze_temp',        label: 'Trigger below',     type: 'number', unit: '°C', step: 0.5, default: 2   },
    { group: 'antifreeze', key: 'anti_freeze_run_min',     label: 'Run for',           type: 'number', unit: 'min',step: 1,   default: 10  },
    { group: 'antifreeze', key: 'anti_freeze_interval_h',  label: 'Every',             type: 'number', unit: 'h',  step: 1,   default: 1   },

    // Lights
    { group: 'lights',     key: 'lights_mode',           label: 'Lights mode',           type: 'select', options: ['schedule','sunset','lux','manual'], default: 'schedule' },
    { group: 'lights',     key: 'lights_manual',         label: 'Manual ON',             type: 'select', options: ['0','1'],  default: '0'   },
    { group: 'lights',     key: 'lights_schedule_on',    label: 'Schedule ON time',      type: 'text',   default: '20:00'    },
    { group: 'lights',     key: 'lights_schedule_off',   label: 'Schedule OFF time',     type: 'text',   default: '23:00'    },
    { group: 'lights',     key: 'lights_sunset_offset',  label: 'Sunset offset',         type: 'number', unit: 'min', step: 5,  default: 0    },
    { group: 'lights',     key: 'lights_lux_threshold',  label: 'Lux threshold',         type: 'number', unit: 'lux', step: 50, default: 200  },

    // Dosing
    { group: 'dosing',     key: 'ph_dose_sec',           label: 'pH dose duration',      type: 'number', unit: 's',   step: 5,  default: 30   },
    { group: 'dosing',     key: 'ph_wait_min',           label: 'pH wait between doses', type: 'number', unit: 'min', step: 5,  default: 30   },
    { group: 'dosing',     key: 'cl_dose_sec',           label: 'Cl dose duration',      type: 'number', unit: 's',   step: 5,  default: 30   },
    { group: 'dosing',     key: 'cl_wait_min',           label: 'Cl wait between doses', type: 'number', unit: 'min', step: 5,  default: 60   },


    { group: 'backwash',   key: 'backwash_pressure',   label: 'Pressure alert above',  type: 'number', unit: 'bar',step: 0.1, default: 1.5 },
    { group: 'backwash',   key: 'backwash_duration_min',label: 'Backwash duration',    type: 'number', unit: 'min',step: 1,   default: 3   },

    // Spa
    { group: 'spa',        key: 'spa_boost_hours',       label: 'Spa boost duration',    type: 'number', unit: 'h',  step: 0.5, default: 2   },
    { group: 'spa',        key: 'spa_jet_timeout_h',     label: 'Jets auto-off after',   type: 'number', unit: 'h',  step: 0.5, default: 1   },
    { group: 'spa',        key: 'spa_scene_id',          label: 'Scene on Spa boost',    type: 'text',   default: ''  },
    { group: 'spa',        key: 'spa_schedule_enable',   label: 'Scheduled boost',       type: 'select', options: ['0','1'], default: '0' },
    { group: 'spa',        key: 'spa_schedule_time',     label: 'Schedule time',         type: 'text',   default: '18:00' },
    { group: 'spa',        key: 'spa_schedule_days',     label: 'Schedule days',         type: 'select', options: ['daily','weekdays','weekends'], default: 'daily' },
    { group: 'spa',        key: 'spa_preheat_h',         label: 'Pre-heat before',       type: 'number', unit: 'h',  step: 0.5, default: 1 },

    // Chemistry
    { group: 'chemistry',  key: 'ph_min',              label: 'pH minimum',            type: 'number', unit: '',   step: 0.1, default: 7.2 },
    { group: 'chemistry',  key: 'ph_max',              label: 'pH maximum',            type: 'number', unit: '',   step: 0.1, default: 7.8 },
    { group: 'chemistry',  key: 'orp_min',             label: 'ORP minimum (mV)',      type: 'number', unit: 'mV', step: 10,  default: 650 },
    { key: 'test_mode', label: 'Test mode (dry run)', type: 'select', options: ['0','1'], default: '0',
      description: 'When ON, pool & spa logic runs normally but no real pumps, valves, heaters, jets, lights, or dosing outputs are commanded.' },
  ],
  validateSettings(settings) {
    const errors = [];
    const warnings = [];
    const num = (k, d=0) => {
      const v = settings?.[k];
      const n = Number(v ?? d);
      return Number.isFinite(n) ? n : d;
    };
    const poolTempTarget = num('pool_temp_target', 26);
    const dtOn = num('solar_dt_on', 5);
    const dtOff = num('solar_dt_off', 2);
    const bufferOverheat = num('buffer_overheat', 70);
    const bwPressure = num('backwash_pressure', 1.5);
    const bwDur = num('backwash_duration_min', 3);
    const afTemp = num('anti_freeze_temp', 2);
    const afRun = num('anti_freeze_run_min', 10);
    const afInt = num('anti_freeze_interval_h', 1);
    const phMin = num('ph_min', 7.2);
    const phMax = num('ph_max', 7.8);
    const orpMin = num('orp_min', 650);

    if (poolTempTarget < 10 || poolTempTarget > 42) warnings.push('pool_temp_target looks unusual.');
    if (dtOn <= 0) errors.push('solar_dt_on must be greater than 0.');
    if (dtOff < 0) errors.push('solar_dt_off must be 0 or greater.');
    if (dtOff >= dtOn) errors.push('solar_dt_off must be lower than solar_dt_on.');
    if (bufferOverheat < 30 || bufferOverheat > 95) warnings.push('buffer_overheat looks unusual.');
    if (bwPressure < 0.2 || bwPressure > 4) warnings.push('backwash_pressure looks unusual.');
    if (bwDur < 1 || bwDur > 30) warnings.push('backwash_duration_min looks unusual.');
    if (afRun < 1 || afRun > 120) warnings.push('anti_freeze_run_min looks unusual.');
    if (afInt < 1 || afInt > 24) warnings.push('anti_freeze_interval_h looks unusual.');
    if (phMin >= phMax) errors.push('ph_min must be lower than ph_max.');
    if (orpMin < 300 || orpMin > 900) warnings.push('orp_min looks unusual.');

    const hhmm = v => /^\d{2}:\d{2}$/.test(String(v || ''));
    if (!hhmm(settings?.filt_schedule_1 || '07:00')) warnings.push('filt_schedule_1 should be in HH:MM format.');
    if (!hhmm(settings?.filt_schedule_2 || '19:00')) warnings.push('filt_schedule_2 should be in HH:MM format.');
    if (!hhmm(settings?.lights_schedule_on || '20:00')) warnings.push('lights_schedule_on should be in HH:MM format.');
    if (!hhmm(settings?.lights_schedule_off || '23:00')) warnings.push('lights_schedule_off should be in HH:MM format.');
    if (settings?.spa_schedule_enable === '1' && settings?.spa_schedule_time && !hhmm(settings.spa_schedule_time)) warnings.push('spa_schedule_time should be in HH:MM format.');
    const filtSpeedFilt = num('filter_speed_filt_pct', 60);
    const filtSpeedHeat = num('filter_speed_heat_pct', 80);
    if (settings?.filter_profile === 'inverter' && filtSpeedHeat < filtSpeedFilt) warnings.push('filter_speed_heat_pct should be >= filter_speed_filt_pct.');

    return { errors, warnings };
  },
  commands: {
    start_spa_boost: (ctx) => { ctx.setSetting('_spa_boost', '1'); return { success: true }; },
    stop_spa_boost: (ctx) => { ctx.setSetting('_spa_boost', '0'); return { success: true }; },
    reset_flow_fault: (ctx) => { ctx.setSetting('_flow_reset', '1'); return { success: true }; }
  }
};

module.exports = { poolSpaHandler, POOL_SPA_MODULE };
  
  