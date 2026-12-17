// src/automation/hydronic_manager.js
// 🌡️ Hydronic Manager — Direct or Mixing Valve Hydronic Control
//
// Topologies:
//   - direct: on/off source + zone pumps (no analog mixing valve required)
//   - mixing: PI-controlled mixing valve with supply temperature regulation
//
// Zones are dynamic by installer mapping: zone_N_thermostat (DI) + zone_N_pump (relay)
// Optional helpers:
//   - buffer sensor / logic
//   - weather compensation
//   - solar differential
//   - cooling dew point / humidity protection
//   - fallback source / electric resistance

'use strict';

const MAX_ZONES = 8;

const hmState = new Map();
const testModeLog = new Map(); // instId -> [{ts, io, value, reason}]

function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }
function isTruthy(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  return s === 'ON' || s === '1' || s === 'TRUE' || s === 'OPEN';
}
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

function saveRuntime(ctx, st, extras = {}) {
  try {
    const payload = {
      instId: Number(ctx.instance.id),
      ts: Date.now(),
      lastMode: st.lastMode || null,
      lastReason: st.lastReason || '',
      lastValvePos: Number.isFinite(st.lastValvePos) ? Math.round(st.lastValvePos) : 0,
      piIntegral: Number.isFinite(st.piIntegral) ? Math.round(st.piIntegral * 1000) / 1000 : 0,
      purgeActive: !!st.purgeActive,
      purgeEndTs: Number(st.purgeEndTs || 0),
      dumpActive: !!st.dumpActive,
      src1Fault: !!st.src1Fault,
      src2Fault: !!st.src2Fault,
      flowFaultLatched: !!st.flowFaultLatched,
      condensationLock: !!st.condensationLock,
      topology: extras.topology || st.topology || null,
      cascadeStartTs: Number(st.cascadeStartTs || 0),
    };
    ctx.setSetting('_runtime_json', JSON.stringify(payload));
  } catch (_) {}
}

function applyRuntime(st, rt) {
  if (!rt) return;
  st.lastMode = rt.lastMode || st.lastMode || null;
  st.lastReason = rt.lastReason || st.lastReason || '';
  st.lastValvePos = clamp(Number(rt.lastValvePos || 0), 0, 100);
  st.piIntegral = clamp(Number(rt.piIntegral || 0), -100, 100);
  st.src1Fault = !!rt.src1Fault;
  st.src2Fault = !!rt.src2Fault;
  st.flowFaultLatched = !!rt.flowFaultLatched;
  st.condensationLock = !!rt.condensationLock;
  st.topology = rt.topology || st.topology || null;
  st.cascadeStartTs = Number(rt.cascadeStartTs || 0);

  const now = Date.now();
  if (rt.purgeActive && Number(rt.purgeEndTs || 0) > now) {
    st.purgeActive = true;
    st.purgeEndTs = Number(rt.purgeEndTs || 0);
  } else {
    st.purgeActive = false;
    st.purgeEndTs = 0;
  }
  st.dumpActive = !!rt.dumpActive;
}

function getState(instId) {
  if (!hmState.has(instId)) {
    hmState.set(instId, {
      runtimeLoaded: false,
      piIntegral: 0,
      lastPiTs: Date.now(),
      lastValvePos: 0,
      purgeActive: false,
      purgeEndTs: 0,
      lastMode: null,
      lastReason: '',
      condensAlertTs: 0,
      dumpActive: false,
      src1Fault: false,
      src2Fault: false,
      flowFaultStartTs: 0,
      flowFaultLatched: false,
      condensationLock: false,
      topology: null,
      cascadeStartTs: 0,
    });
  }
  return hmState.get(instId);
}

function dewPoint(tempC, rhPct) {
  const a = 17.625, b = 243.04;
  const g = Math.log(rhPct / 100) + (a * tempC) / (b + tempC);
  return (b * g) / (a - g);
}

function weatherComp(tempOutdoor, outdoorMin, outdoorMax, supplyMin, supplyMax) {
  const span = Math.max(0.1, outdoorMax - outdoorMin);
  const t = Math.max(outdoorMin, Math.min(outdoorMax, tempOutdoor));
  const ratio = (t - outdoorMin) / span;
  return supplyMax + ratio * (supplyMin - supplyMax);
}

// Piecewise-linear heating curve: points = [{outdoor, supply}, ...] sorted by outdoor asc
function weatherCompCurve(tempOutdoor, points) {
  if (!points || points.length < 2) return null;
  if (tempOutdoor <= points[0].outdoor) return points[0].supply;
  const last = points[points.length - 1];
  if (tempOutdoor >= last.outdoor) return last.supply;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i], p1 = points[i + 1];
    if (tempOutdoor >= p0.outdoor && tempOutdoor <= p1.outdoor) {
      const ratio = (tempOutdoor - p0.outdoor) / (p1.outdoor - p0.outdoor);
      return p0.supply + ratio * (p1.supply - p0.supply);
    }
  }
  return last.supply;
}

function piStep(state, setpoint, measured, kp, ki, nowTs) {
  const dt = Math.min(Math.max((nowTs - state.lastPiTs) / 1000, 0), 60);
  state.lastPiTs = nowTs;
  const error = setpoint - measured;
  const maxInt = 100 / Math.max(ki, 0.001);
  const tentativeOutput = kp * error + ki * (state.piIntegral + error * dt);
  // Anti-windup: only accumulate integral when output is not saturated
  const saturated = tentativeOutput >= 100 || tentativeOutput <= 0;
  if (!saturated) {
    state.piIntegral += error * dt;
    state.piIntegral = clamp(state.piIntegral, -maxInt, maxInt);
  }
  const output = kp * error + ki * state.piIntegral;
  return clamp(output, 0, 100);
}

function getZones(ctx) {
  const zones = [];
  for (let i = 1; i <= MAX_ZONES; i++) {
    const tKey = `zone_${i}_thermostat`;
    const pKey = `zone_${i}_pump`;
    if (ctx.io(tKey) || ctx.io(pKey)) zones.push({ n: i, tKey, pKey });
  }
  return zones;
}

function hydronicManagerHandler(ctx, send) {
  const instId = ctx.instance.id;
  const now = Date.now();

  const isTestMode = ctx.settingStr('test_mode', '0') === '1';
  if (isTestMode) {
    const tmLog = testModeLog.get(instId) || [];
    const _realSend = send;
    send = (io, value, reason) => {
      tmLog.push({ ts: now, io, value, reason: reason || '' });
      if (tmLog.length > 200) tmLog.shift();
      console.log(`[TEST MODE] ${io} = ${value}${reason ? ' // ' + reason : ''}`);
    };
    testModeLog.set(instId, tmLog);
  }

  const state = getState(instId);

  if (!state.runtimeLoaded) {
    applyRuntime(state, loadRuntime(ctx, instId));
    state.runtimeLoaded = true;
  }

  const settingTopology = String(ctx.settingStr('topology', 'auto') || 'auto').toLowerCase();
  const hasValve = !!ctx.io('mixing_valve');
  const topology = settingTopology === 'mixing' || settingTopology === 'direct'
    ? settingTopology
    : (hasValve ? 'mixing' : 'direct');
  const useMixing = topology === 'mixing' && hasValve;
  state.topology = topology;

  const mode = ctx.settingStr('mode', 'heating');
  const isHeating = mode === 'heating';
  const isCooling = mode === 'cooling';

  const tempBuffer = ctx.value('temp_buffer');
  const tempBufferTop = ctx.io('temp_buffer_top') ? ctx.value('temp_buffer_top') : null;
  const tempBufferMid = ctx.io('temp_buffer_mid') ? ctx.value('temp_buffer_mid') : null;
  const tempBufferBottom = ctx.io('temp_buffer_bottom') ? ctx.value('temp_buffer_bottom') : null;
  // Derived buffer temps: use stratification sensors when available
  const bufferDemandTemp = tempBufferBottom ?? tempBufferMid ?? tempBuffer;   // coldest point — conservative demand
  const bufferOverheatTemp = tempBufferTop ?? tempBufferMid ?? tempBuffer;    // hottest point — overheat / thermal dump
  const tempSupply = ctx.value('temp_supply');
  const tempOutdoor = ctx.value('temp_outdoor');
  const tempCollect = ctx.value('temp_collector');
  const humidityRoom = ctx.value('humidity_room');
  const humiditySupp = ctx.value('humidity_supply');
  const tempRoom = ctx.io('temp_room') ? ctx.value('temp_room') : null;

  const zones = getZones(ctx);
  const zoneState = zones.map(z => {
    const callRaw = ctx.state(z.tKey);
    const calling = isTruthy(callRaw);
    const pumpOn = !!(ctx.io(z.pKey) && ctx.isOn(z.pKey));
    return {
      n: z.n,
      thermostat_mapped: !!ctx.io(z.tKey),
      pump_mapped: !!ctx.io(z.pKey),
      call: callRaw,
      calling,
      pump_on: pumpOn,
    };
  });
  const callingZones = zoneState.filter(z => z.calling).length;
  const activeZonePumps = zoneState.filter(z => z.pump_on).length;
  const anyZoneCall = callingZones > 0;

  let computedSupplySp = null;

  const emitState = (status, reason, extra = {}) => {
    state.lastReason = String(reason || state.lastReason || '').slice(0, 200);
    const payload = {
      topology,
      status,
      mode,
      configured_zones: zoneState.length,
      calling_zones: callingZones,
      active_zone_pumps: activeZonePumps,
      valve_pct: useMixing ? Math.round(Number(state.lastValvePos || 0)) : null,
      computed_supply_sp: computedSupplySp != null ? round1(computedSupplySp) : null,
      src1_fault: !!state.src1Fault,
      src2_fault: !!state.src2Fault,
      flow_fault: !!state.flowFaultLatched,
      condensation_lock: !!state.condensationLock,
      purge_active: !!state.purgeActive,
      dump_active: !!state.dumpActive,
      last_reason: state.lastReason,
      temp_supply: tempSupply,
      temp_buffer: tempBuffer,
      temp_buffer_top: tempBufferTop,
      temp_buffer_mid: tempBufferMid,
      temp_buffer_bottom: tempBufferBottom,
      temp_outdoor: tempOutdoor,
      humidity_room: humidityRoom,
      humidity_supply: humiditySupp,
      zones: zoneState,
      ...extra,
      test_mode: isTestMode,
      test_log_count: isTestMode ? (testModeLog.get(instId) || []).length : 0,
      test_log_recent: isTestMode ? (testModeLog.get(instId) || []).slice(-20) : [],
    };
    ctx.broadcastState(payload);
    saveRuntime(ctx, state, { topology });
  };

  const shutdownAll = (reason, opts = {}) => {
    const closeValve = opts.closeValve !== false;
    const stopMainPump = opts.stopMainPump !== false;
    zones.forEach(z => {
      if (ctx.io(z.pKey) && ctx.isOn(z.pKey)) send(z.pKey, 'OFF', reason);
    });
    if (stopMainPump && ctx.io('main_pump') && ctx.isOn('main_pump')) send('main_pump', 'OFF', reason);
    if (ctx.io('heat_source_1') && ctx.isOn('heat_source_1')) send('heat_source_1', 'OFF', reason);
    if (ctx.io('heat_source_2') && ctx.isOn('heat_source_2')) send('heat_source_2', 'OFF', reason);
    if (ctx.io('resistance') && ctx.isOn('resistance')) send('resistance', 'OFF', reason);
    if (useMixing && closeValve && state.lastValvePos !== 0) {
      send('mixing_valve', 0, reason);
      state.lastValvePos = 0;
      state.piIntegral = 0;
    }
  };

  const purgeMin = ctx.setting('mode_switch_purge_min', 5);
  if (state.lastMode !== null && state.lastMode !== mode) {
    state.purgeActive = true;
    state.purgeEndTs = now + purgeMin * 60000;
    state.piIntegral = 0;
    state.condensAlertTs = 0;
    state.condensationLock = false;
    state.flowFaultStartTs = 0;
    console.log(`[HYDRONIC] Mode switch ${state.lastMode}→${mode}, purge ${purgeMin} min`);
  }
  state.lastMode = mode;

  if (state.purgeActive) {
    if (now < state.purgeEndTs) {
      shutdownAll(`Mode switch purge (${purgeMin} min)`);
      emitState('purge', `Mode switch purge active (${purgeMin} min)`);
      return;
    }
    state.purgeActive = false;
  }

  const bufferDemandMin = ctx.setting('buffer_demand_min', 45);
  const bufferOverheat = ctx.setting('buffer_overheat', 70);
  const wcEnable = ctx.setting('weather_comp_enable', 1);
  const wcOutMin = ctx.setting('wc_outdoor_min', -5);
  const wcOutMax = ctx.setting('wc_outdoor_max', 15);
  const wcSupMin = isHeating ? ctx.setting('wc_supply_min', 28) : ctx.setting('wc_supply_min_cool', 16);
  const wcSupMax = isHeating ? ctx.setting('wc_supply_max', 45) : ctx.setting('wc_supply_max_cool', 20);
  const kp = ctx.setting('pi_kp', 2.0);
  const ki = ctx.setting('pi_ki', 0.1);
  const solarEnable = ctx.setting('solar_enable', 0);
  const solarDtOn = ctx.setting('solar_dt_on', 8);
  const solarDtOff = ctx.setting('solar_dt_off', 3);
  const solarMinColl = ctx.setting('solar_min_coll', 25);
  const resEnable = ctx.setting('resistance_enable', 0);
  const resBelow = ctx.setting('resistance_below', 40);
  const cascadeEnable = ctx.setting('cascade_enable', 0);
  const cascadeDelayMin = ctx.setting('cascade_delay_min', 15);
  const antiCondEnable = ctx.setting('anti_cond_enable', 0);
  const antiCondRhThreshold = ctx.setting('anti_cond_rh_threshold', 60);
  const dpBuffer = ctx.setting('dewpoint_buffer', 2);
  const humAlert = ctx.setting('humidity_alert', 70);
  const condensTO = ctx.setting('condensation_timeout_s', 30) * 1000;

  if (solarEnable && ctx.io('solar_pump') && tempCollect !== null && bufferDemandTemp !== null) {
    const diff = tempCollect - bufferDemandTemp;
    const solarOn = ctx.isOn('solar_pump');
    if (!solarOn && diff >= solarDtOn && tempCollect >= solarMinColl) {
      send('solar_pump', 'ON', `Solar: dT=${diff.toFixed(1)}°C >= ${solarDtOn}°C — pump ON`);
    } else if (solarOn && (diff <= solarDtOff || tempCollect < solarMinColl)) {
      send('solar_pump', 'OFF', `Solar: dT=${diff.toFixed(1)}°C <= ${solarDtOff}°C — pump OFF`);
    }
  }

  if (isHeating && bufferOverheatTemp !== null && bufferOverheatTemp >= bufferOverheat) {
    state.dumpActive = true;
    zones.forEach(z => {
      if (ctx.io(z.pKey) && !ctx.isOn(z.pKey)) send(z.pKey, 'ON', `Thermal dump: buffer top ${bufferOverheatTemp}°C`);
    });
    if (ctx.io('main_pump') && !ctx.isOn('main_pump')) send('main_pump', 'ON', 'Thermal dump: main pump ON');
    if (ctx.io('heat_source_1') && ctx.isOn('heat_source_1')) send('heat_source_1', 'OFF', 'Thermal dump: source 1 OFF');
    if (ctx.io('heat_source_2') && ctx.isOn('heat_source_2')) send('heat_source_2', 'OFF', 'Thermal dump: source 2 OFF');
    if (ctx.io('resistance') && ctx.isOn('resistance')) send('resistance', 'OFF', 'Thermal dump: resistance OFF');
    if (useMixing && state.lastValvePos < 95) {
      send('mixing_valve', 100, 'Thermal dump: valve fully open');
      state.lastValvePos = 100;
      state.piIntegral = 0;
    }
    emitState('thermal_dump', `Thermal dump active — buffer ${round1(bufferOverheatTemp)}°C`, { thermal_dump: true });
    return;
  } else if (state.dumpActive && (bufferOverheatTemp === null || bufferOverheatTemp < bufferOverheat - 5)) {
    state.dumpActive = false;
  }

  if (isCooling) {
    if (humidityRoom !== null && humidityRoom > humAlert) {
      state.condensationLock = true;
      shutdownAll(`High humidity ${round1(humidityRoom)}% — cooling paused`);
      ctx.notify({ title: '💧 Hydronic Alert', body: `Room humidity ${humidityRoom}% > ${humAlert}% — cooling paused to prevent condensation.`, level: 'warning', tag: `hydronic_hum_${instId}`, cooldown_s: 1800 });
      emitState('blocked', `High humidity ${round1(humidityRoom)}% — cooling paused`);
      return;
    }

    if (humidityRoom !== null && tempSupply !== null) {
      const roomTemp = ctx.value('temp_room');
      const refTemp = roomTemp != null ? roomTemp : tempOutdoor;
      if (refTemp !== null) {
        const dp = dewPoint(refTemp, humidityRoom);
        const minSupply = dp + dpBuffer;
        if (tempSupply < minSupply) {
          if (!state.condensAlertTs) state.condensAlertTs = now;
          state.condensationLock = true;

          if (useMixing) {
            const newPos = Math.min(100, Number(state.lastValvePos || 0) + 20);
            if (newPos !== state.lastValvePos) {
              send('mixing_valve', newPos, `Dew point protection: supply ${tempSupply.toFixed(1)}°C < ${minSupply.toFixed(1)}°C`);
              state.lastValvePos = newPos;
              state.piIntegral = 0;
            }
          }

          if (now - state.condensAlertTs > condensTO) {
            shutdownAll(`Condensation lock — supply ${round1(tempSupply)}°C < ${round1(minSupply)}°C`);
            ctx.notify({ title: '⚠️ Condensation Risk', body: `Supply temp ${tempSupply.toFixed(1)}°C below dew point ${dp.toFixed(1)}°C — cooling shut down.`, level: 'critical', tag: `hydronic_cond_${instId}`, cooldown_s: 3600 });
            emitState('blocked', `Condensation lock — supply ${round1(tempSupply)}°C < ${round1(minSupply)}°C`);
            return;
          }

          emitState('protecting', `Dew point protection — supply ${round1(tempSupply)}°C < ${round1(minSupply)}°C`);
          return;
        }
      }
    }
  }
  state.condensAlertTs = 0;
  state.condensationLock = false;

  if (!anyZoneCall) {
    shutdownAll('No zone demand');
    state.flowFaultStartTs = 0;
    state.flowFaultLatched = false;
    emitState('idle', 'No zone demand');
    return;
  }

  zones.forEach(z => {
    if (!ctx.io(z.pKey)) return;
    const req = isTruthy(ctx.state(z.tKey));
    const on = ctx.isOn(z.pKey);
    if (req && !on) send(z.pKey, 'ON', `Zone ${z.n} thermostat call`);
    if (!req && on) send(z.pKey, 'OFF', `Zone ${z.n} thermostat satisfied`);
  });

  if (ctx.io('main_pump') && !ctx.isOn('main_pump')) send('main_pump', 'ON', 'Zone demand — main pump ON');

  const defrostActive = ctx.io('hp_defrost') && ctx.isOn('hp_defrost');

  if (ctx.io('hp_1_fault') && !defrostActive) {
    const hp1Fault = ctx.isOn('hp_1_fault');
    if (hp1Fault && !state.src1Fault) {
      state.src1Fault = true;
      send('heat_source_1', 'OFF', 'HP1 fault detected — shutting down source 1');
      ctx.notify({ title: '⚠️ HP1 Fault', body: 'Heat pump 1 reported a fault. Source 1 disabled. Manual reset required.', level: 'critical', tag: `hydronic_hp1_${instId}`, cooldown_s: 3600 });
    }
    if (!hp1Fault && ctx.settingStr('_hp1_reset', '0') === '1') {
      state.src1Fault = false;
      ctx.setSetting('_hp1_reset', '0');
    }
  }

  if (ctx.io('hp_2_fault') && !defrostActive) {
    const hp2Fault = ctx.isOn('hp_2_fault');
    if (hp2Fault && !state.src2Fault) {
      state.src2Fault = true;
      send('heat_source_2', 'OFF', 'HP2 fault detected — shutting down source 2');
      ctx.notify({ title: '⚠️ HP2 Fault', body: 'Heat pump 2 reported a fault. Source 2 disabled. Manual reset required.', level: 'critical', tag: `hydronic_hp2_${instId}`, cooldown_s: 3600 });
    }
    if (!hp2Fault && ctx.settingStr('_hp2_reset', '0') === '1') {
      state.src2Fault = false;
      ctx.setSetting('_hp2_reset', '0');
    }
  }

  const flowCheckDelay = 30000;
  if (ctx.io('flow_switch')) {
    const flowOk = ctx.isOn('flow_switch');
    if (!flowOk) {
      if (!state.flowFaultStartTs) state.flowFaultStartTs = now;
      if (now - state.flowFaultStartTs > flowCheckDelay) {
        state.flowFaultLatched = true;
        if (ctx.io('heat_source_1') && ctx.isOn('heat_source_1')) send('heat_source_1', 'OFF', 'Flow fault shutdown');
        if (ctx.io('heat_source_2') && ctx.isOn('heat_source_2')) send('heat_source_2', 'OFF', 'Flow fault shutdown');
        if (ctx.io('resistance') && ctx.isOn('resistance')) send('resistance', 'OFF', 'Flow fault shutdown');
        ctx.notify({ title: '🚨 Hydronic Flow Fault', body: 'Circulation pump running but no flow detected. Heat sources shut down.', level: 'critical', tag: `hydronic_flow_${instId}`, cooldown_s: 1800 });
        emitState('blocked', 'Flow fault — pumps demand but no flow detected');
        return;
      }
    } else {
      state.flowFaultStartTs = 0;
      state.flowFaultLatched = false;
    }
  } else {
    state.flowFaultStartTs = 0;
    state.flowFaultLatched = false;
  }

  const src1Type = ctx.settingStr('heat_source_1_type', 'boiler');
  const src2Type = ctx.settingStr('heat_source_2_type', 'none');
  const hasSrc2 = ctx.io('heat_source_2') && src2Type !== 'none';
  const src1On = ctx.io('heat_source_1') && ctx.isOn('heat_source_1');
  const src2On = hasSrc2 && ctx.isOn('heat_source_2');

  if (bufferDemandTemp !== null) {
    const needHeat = bufferDemandTemp < bufferDemandMin;
    const satisfied = bufferDemandTemp >= bufferDemandMin + 3;
    if (needHeat) {
      if (!state.src1Fault && !src1On) {
        send('heat_source_1', 'ON', `Buffer ${round1(bufferDemandTemp)}°C < ${bufferDemandMin}°C — ${src1Type} ON`);
      }
      // Cascade: track how long source 1 has been running under demand
      if (!state.src1Fault && src1On) {
        if (!state.cascadeStartTs) state.cascadeStartTs = now;
        if (cascadeEnable && hasSrc2 && !state.src2Fault && !src2On
            && (now - state.cascadeStartTs) >= cascadeDelayMin * 60000) {
          send('heat_source_2', 'ON', `Cascade: buffer demand for >${cascadeDelayMin}min — ${src2Type} ON`);
          ctx.notify({ title: 'Hydronic Cascade', body: `Source 2 (${src2Type}) activated — buffer still below ${bufferDemandMin}°C after ${cascadeDelayMin} min.`, level: 'info', tag: `hydronic_cascade_${instId}`, cooldown_s: 3600 });
        }
      }
      // Fault fallback (regardless of cascade setting)
      if (state.src1Fault && hasSrc2 && !state.src2Fault && !src2On) {
        send('heat_source_2', 'ON', `Fallback active — ${src2Type} ON`);
      }
    } else if (satisfied) {
      if (src1On) send('heat_source_1', 'OFF', `Buffer ${round1(bufferDemandTemp)}°C satisfied — source 1 OFF`);
      if (src2On) send('heat_source_2', 'OFF', `Buffer ${round1(bufferDemandTemp)}°C satisfied — source 2 OFF`);
      state.cascadeStartTs = 0;
    }
  } else {
    state.cascadeStartTs = 0;
    if (!state.src1Fault && !src1On) send('heat_source_1', 'ON', `Zone demand — ${src1Type} ON`);
    if (state.src1Fault && hasSrc2 && !state.src2Fault && !src2On) send('heat_source_2', 'ON', `Source 1 fault fallback — ${src2Type} ON`);
    if (!state.src1Fault && src2On) send('heat_source_2', 'OFF', 'Primary source healthy — fallback OFF');
  }

  if (resEnable && isHeating && ctx.io('resistance')) {
    const resOn = ctx.isOn('resistance');
    if (tempBuffer !== null) {
      if (!resOn && tempBuffer < resBelow) send('resistance', 'ON', `Buffer ${tempBuffer}°C < ${resBelow}°C — resistance ON`);
      else if (resOn && tempBuffer >= resBelow + 3) send('resistance', 'OFF', `Buffer ${tempBuffer}°C — resistance OFF`);
    } else {
      const noSourceAvailable = state.src1Fault && (!hasSrc2 || state.src2Fault);
      if (anyZoneCall && noSourceAvailable && !resOn) send('resistance', 'ON', 'Source fault fallback — resistance ON');
      else if ((!anyZoneCall || !noSourceAvailable) && resOn) send('resistance', 'OFF', 'Resistance fallback cleared');
    }
  }

  if (useMixing) {
    if (wcEnable && tempOutdoor !== null) {
      // Read up to 4 custom heating curve breakpoints
      const wcPoints = [];
      for (let i = 1; i <= 4; i++) {
        const o = ctx.setting(`wc_point_${i}_outdoor`, null);
        const s = ctx.setting(`wc_point_${i}_supply`, null);
        const on = Number(o), sn = Number(s);
        if (Number.isFinite(on) && Number.isFinite(sn)) wcPoints.push({ outdoor: on, supply: sn });
      }
      wcPoints.sort((a, b) => a.outdoor - b.outdoor);

      if (isHeating && wcPoints.length >= 2) {
        computedSupplySp = weatherCompCurve(tempOutdoor, wcPoints);
      } else {
        computedSupplySp = weatherComp(tempOutdoor, wcOutMin, wcOutMax, wcSupMin, wcSupMax);
      }
      ctx.setSetting('_computed_supply_sp', String(round1(computedSupplySp)));
    } else {
      computedSupplySp = ctx.setting('supply_setpoint', isHeating ? 38 : 18);
      ctx.setSetting('_computed_supply_sp', String(round1(computedSupplySp)));
    }

    // Anti-condensation: in heating, raise supply SP when humidity creates dew point risk
    if (isHeating && antiCondEnable && humidityRoom !== null && humidityRoom > antiCondRhThreshold) {
      const refTemp = tempRoom ?? 20; // use room sensor or assume 20°C
      const dp = dewPoint(refTemp, humidityRoom);
      const minSupplySp = dp + dpBuffer;
      if (computedSupplySp < minSupplySp) {
        console.log(`[HYDRONIC] Anti-condensation: SP raised ${round1(computedSupplySp)}→${round1(minSupplySp)}°C (DP=${round1(dp)}°C, RH=${round1(humidityRoom)}%)`);
        computedSupplySp = minSupplySp;
        ctx.setSetting('_computed_supply_sp', String(round1(computedSupplySp)));
      }
    }

    if (tempSupply !== null) {
      const newPos = piStep(state, computedSupplySp, tempSupply, kp, ki, now);
      if (Math.abs(newPos - state.lastValvePos) >= 1) {
        send('mixing_valve', Math.round(newPos), `PI: supply=${tempSupply.toFixed(1)}°C, sp=${computedSupplySp.toFixed(1)}°C → valve=${Math.round(newPos)}%`);
        state.lastValvePos = newPos;
      }
    } else if (state.lastValvePos === 0) {
      const manualPos = clamp(ctx.setting('valve_manual_pct', 50), 0, 100);
      send('mixing_valve', manualPos, `No supply sensor — valve at manual ${manualPos}%`);
      state.lastValvePos = manualPos;
    }
  } else {
    state.lastValvePos = 0;
    ctx.setSetting('_computed_supply_sp', '');
  }

  const sourceState = {
    source_1_on: !!(ctx.io('heat_source_1') && ctx.isOn('heat_source_1')),
    source_2_on: !!(ctx.io('heat_source_2') && ctx.isOn('heat_source_2')),
    main_pump_on: !!(ctx.io('main_pump') && ctx.isOn('main_pump')),
    resistance_on: !!(ctx.io('resistance') && ctx.isOn('resistance')),
  };
  const runReason = topology === 'mixing' ? `Hydronic running — ${callingZones} zone(s) calling, valve ${Math.round(Number(state.lastValvePos || 0))}%` : `Hydronic running — ${callingZones} zone(s) calling in direct mode`;
  emitState('running', runReason, sourceState);
}

const HYDRONIC_MANAGER_MODULE = {
  id: 'hydronic_manager',
  name: 'Hydronic Manager',
  icon: '🌡️',
  description: 'Hydronic heating & cooling for direct or mixing-valve systems: dynamic zones, optional weather compensation, solar differential, thermal dump protection, and dew point safety.',
  color: '#ff6b35',
  category: 'hydraulic',
  inputs: [
    { key: 'heat_source_1', label: 'Heat Source 1 (Boiler/HP)', type: 'relay', required: true, description: 'Primary heat source relay — boiler or heat pump enable.' },
    { key: 'heat_source_2', label: 'Heat Source 2 (Fallback)', type: 'relay', required: false, description: 'Secondary or fallback source used when source 1 is faulted or unavailable.' },
    { key: 'flow_switch', label: 'Flow Switch (DI)', type: 'sensor', required: false, description: 'Digital flow switch that confirms circulation before sources are allowed to continue.' },
    { key: 'hp_1_fault', label: 'HP1 General Fault (DI)', type: 'sensor', required: false, description: 'Fault signal from heat pump 1 (ON = fault).' },
    { key: 'hp_2_fault', label: 'HP2 General Fault (DI)', type: 'sensor', required: false, description: 'Fault signal from heat pump 2 (ON = fault).' },
    { key: 'hp_defrost', label: 'HP Defrost Active (DI)', type: 'sensor', required: false, description: 'Heat pump defrost active (ON = defrost).' },
    { key: 'mixing_valve', label: 'Mixing Valve (AO 0-100%)', type: 'analog', required: false, description: 'Optional analog output for motorized mixing valve. If mapped, the module can run in mixing topology.' },
    { key: 'temp_supply', label: 'Supply Temp (after valve)', type: 'sensor', unit: '°C', required: false, description: 'Optional supply temperature sensor. Recommended for mixing topology and cooling protection.' },
    { key: 'temp_buffer', label: 'Buffer Tank Temp (single)', type: 'sensor', unit: '°C', required: false, description: 'Optional single buffer sensor. Falls back if stratification sensors are not mapped.' },
    { key: 'temp_buffer_top', label: 'Buffer Temp — Top', type: 'sensor', unit: '°C', required: false, description: 'Hottest buffer layer. Used for overheat / thermal dump detection.' },
    { key: 'temp_buffer_mid', label: 'Buffer Temp — Middle', type: 'sensor', unit: '°C', required: false, description: 'Mid-height buffer layer. Intermediate reference.' },
    { key: 'temp_buffer_bottom', label: 'Buffer Temp — Bottom', type: 'sensor', unit: '°C', required: false, description: 'Coldest buffer layer. Used for source demand logic (conservative).' },
    { key: 'zone_1_thermostat', label: 'Zone 1 Thermostat (DI)', type: 'sensor', required: true, description: 'Digital call input for zone 1.' },
    { key: 'zone_1_pump', label: 'Zone 1 Pump', type: 'relay', required: true, description: 'Circulation pump relay for zone 1.' },
    { key: 'zone_2_thermostat', label: 'Zone 2 Thermostat (DI)', type: 'sensor', required: false, description: 'Digital call input for zone 2.' },
    { key: 'zone_2_pump', label: 'Zone 2 Pump', type: 'relay', required: false, description: 'Circulation pump relay for zone 2.' },
    { key: 'zone_3_thermostat', label: 'Zone 3 Thermostat (DI)', type: 'sensor', required: false, description: 'Digital call input for zone 3.' },
    { key: 'zone_3_pump', label: 'Zone 3 Pump', type: 'relay', required: false, description: 'Circulation pump relay for zone 3.' },
    { key: 'zone_4_thermostat', label: 'Zone 4 Thermostat (DI)', type: 'sensor', required: false, description: 'Digital call input for zone 4.' },
    { key: 'zone_4_pump', label: 'Zone 4 Pump', type: 'relay', required: false, description: 'Circulation pump relay for zone 4.' },
    { key: 'zone_5_thermostat', label: 'Zone 5 Thermostat (DI)', type: 'sensor', required: false, description: 'Digital call input for zone 5.' },
    { key: 'zone_5_pump', label: 'Zone 5 Pump', type: 'relay', required: false, description: 'Circulation pump relay for zone 5.' },
    { key: 'zone_6_thermostat', label: 'Zone 6 Thermostat (DI)', type: 'sensor', required: false, description: 'Digital call input for zone 6.' },
    { key: 'zone_6_pump', label: 'Zone 6 Pump', type: 'relay', required: false, description: 'Circulation pump relay for zone 6.' },
    { key: 'main_pump', label: 'Central Pump (optional)', type: 'relay', required: false, description: 'Optional main / primary circulation pump relay.' },
    { key: 'resistance', label: 'Electric Resistance', type: 'relay', required: false, description: 'Optional electric resistance backup heat source.' },
    { key: 'temp_outdoor', label: 'Outdoor Temp (weather comp)', type: 'sensor', unit: '°C', required: false, description: 'Optional outdoor temperature for weather compensation / anti-freeze logic.' },
    { key: 'temp_collector', label: 'Solar Collector Temp', type: 'sensor', unit: '°C', required: false },
    { key: 'solar_pump', label: 'Solar Pump', type: 'relay', required: false },
    { key: 'humidity_room', label: 'Room Humidity', type: 'sensor', unit: '%', required: false, description: 'Room relative humidity. Used for dew point protection (cooling) and anti-condensation mode (heating).' },
    { key: 'humidity_supply', label: 'Supply Humidity (cooling)', type: 'sensor', unit: '%', required: false },
    { key: 'temp_room', label: 'Room Temp (anti-condensation)', type: 'sensor', unit: '°C', required: false, description: 'Room air temperature used in heating anti-condensation dew point calculation. Falls back to 20°C if not mapped.' },
  ],
  groups: [
    { id: 'basic', label: '⚙️ Basic', open: true, requires: null },
    { id: 'sources', label: '🔥 Heat Sources', open: true, requires: null },
    { id: 'cascade', label: '🔀 Cascade Control', open: false, requires: null },
    { id: 'faults', label: '🚨 Faults & Flow', open: false, requires: null },
    { id: 'pi', label: '🎛️ Mixing Valve / PI Control', open: false, requires: 'mixing_valve' },
    { id: 'wc', label: '🌤️ Weather Compensation', open: false, requires: 'temp_outdoor' },
    { id: 'wc_curve', label: '📈 Heating Curve (Custom Points)', open: false, requires: 'temp_outdoor' },
    { id: 'solar', label: '☀️ Solar', open: false, requires: 'temp_collector' },
    { id: 'cooling', label: '❄️ Cooling / Dew Point', open: false, requires: null },
    { id: 'anti_cond', label: '💧 Anti-Condensation (Heating)', open: false, requires: null },
    { id: 'backup', label: '🔌 Backup Heat', open: false, requires: null },
  ],
  setpoints: [
    { group: 'basic', key: 'topology', label: 'Hydraulic topology', type: 'select', options: ['auto','direct','mixing'], default: 'auto' },
    { group: 'basic', key: 'mode', label: 'Mode', type: 'select', options: ['heating','cooling'], default: 'heating' },
    { group: 'basic', key: 'buffer_demand_min', label: 'Boiler ON: buffer below', type: 'number', unit: '°C', step: 1, default: 45 },
    { group: 'basic', key: 'buffer_overheat', label: 'Thermal dump above', type: 'number', unit: '°C', step: 1, default: 70 },
    { group: 'basic', key: 'mode_switch_purge_min', label: 'Mode switch purge', type: 'number', unit: 'min', step: 1, default: 5 },
    { group: 'basic', key: 'supply_setpoint', label: 'Supply setpoint (manual)', type: 'number', unit: '°C', step: 0.5, default: 38 },
    { group: 'basic', key: 'valve_manual_pct', label: 'Valve % (no sensor)', type: 'number', unit: '%', step: 5, default: 50 },
    { group: 'sources', key: 'heat_source_1_type', label: 'Source 1 type', type: 'select', options: ['boiler','heatpump'], default: 'boiler' },
    { group: 'sources', key: 'heat_source_2_type', label: 'Source 2 type', type: 'select', options: ['none','boiler','heatpump'], default: 'none' },
    { group: 'cascade', key: 'cascade_enable', label: 'Enable cascade control', type: 'select', options: ['0','1'], default: '0' },
    { group: 'cascade', key: 'cascade_delay_min', label: 'Cascade delay', type: 'number', unit: 'min', step: 1, default: 15, description: 'Minutes source 1 must run under demand before source 2 activates.' },
    { group: 'faults', key: '_hp1_reset', label: 'Reset HP1 fault', type: 'select', options: ['0','1'], default: '0' },
    { group: 'faults', key: '_hp2_reset', label: 'Reset HP2 fault', type: 'select', options: ['0','1'], default: '0' },
    { group: 'pi', key: 'pi_kp', label: 'Proportional (Kp)', type: 'number', unit: '', step: 0.1, default: 2.0 },
    { group: 'pi', key: 'pi_ki', label: 'Integral (Ki)', type: 'number', unit: '', step: 0.01, default: 0.1 },
    { group: 'wc', key: 'weather_comp_enable', label: 'Enable weather comp', type: 'select', options: ['1','0'], default: '1' },
    { group: 'wc', key: 'wc_outdoor_min', label: 'Outdoor min (cold)', type: 'number', unit: '°C', step: 1, default: -5 },
    { group: 'wc', key: 'wc_outdoor_max', label: 'Outdoor max (mild)', type: 'number', unit: '°C', step: 1, default: 15 },
    { group: 'wc', key: 'wc_supply_max', label: 'Supply max (heating)', type: 'number', unit: '°C', step: 1, default: 45 },
    { group: 'wc', key: 'wc_supply_min', label: 'Supply min (heating)', type: 'number', unit: '°C', step: 1, default: 28 },
    { group: 'cooling', key: 'wc_supply_max_cool', label: 'Supply max (cooling)', type: 'number', unit: '°C', step: 0.5, default: 20 },
    { group: 'cooling', key: 'wc_supply_min_cool', label: 'Supply min (cooling)', type: 'number', unit: '°C', step: 0.5, default: 16 },
    { group: 'solar', key: 'solar_enable', label: 'Enable solar', type: 'select', options: ['1','0'], default: '0' },
    { group: 'solar', key: 'solar_dt_on', label: 'dT collector ON', type: 'number', unit: '°C', step: 0.5, default: 8 },
    { group: 'solar', key: 'solar_dt_off', label: 'dT collector OFF', type: 'number', unit: '°C', step: 0.5, default: 3 },
    { group: 'solar', key: 'solar_min_coll', label: 'Min collector temp', type: 'number', unit: '°C', step: 1, default: 25 },
    { group: 'wc_curve', key: 'wc_point_1_outdoor', label: 'Point 1 — outdoor temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'wc_curve', key: 'wc_point_1_supply', label: 'Point 1 — supply temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'wc_curve', key: 'wc_point_2_outdoor', label: 'Point 2 — outdoor temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'wc_curve', key: 'wc_point_2_supply', label: 'Point 2 — supply temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'wc_curve', key: 'wc_point_3_outdoor', label: 'Point 3 — outdoor temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'wc_curve', key: 'wc_point_3_supply', label: 'Point 3 — supply temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'wc_curve', key: 'wc_point_4_outdoor', label: 'Point 4 — outdoor temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'wc_curve', key: 'wc_point_4_supply', label: 'Point 4 — supply temp', type: 'number', unit: '°C', step: 1, default: null },
    { group: 'cooling', key: 'dewpoint_buffer', label: 'Dew point buffer', type: 'number', unit: '°C', step: 0.5, default: 2 },
    { group: 'cooling', key: 'humidity_alert', label: 'Pause cooling above RH', type: 'number', unit: '%', step: 1, default: 70 },
    { group: 'cooling', key: 'condensation_timeout_s', label: 'Condensation timeout', type: 'number', unit: 's', step: 5, default: 30 },
    { group: 'anti_cond', key: 'anti_cond_enable', label: 'Enable anti-condensation', type: 'select', options: ['0','1'], default: '0' },
    { group: 'anti_cond', key: 'anti_cond_rh_threshold', label: 'Trigger above RH', type: 'number', unit: '%', step: 1, default: 60, description: 'When room humidity exceeds this, supply setpoint is raised above dew point.' },
    { group: 'backup', key: 'resistance_enable', label: 'Enable resistance', type: 'select', options: ['0','1'], default: '0' },
    { group: 'backup', key: 'resistance_below', label: 'Resistance ON: buffer <', type: 'number', unit: '°C', step: 1, default: 40 },
    { key: 'test_mode', label: 'Test mode (dry run)', type: 'select', options: ['0','1'], default: '0',
      description: 'When ON, no commands are sent to IOs. All actions are logged only.' },
  ],
};

module.exports = { hydronicManagerHandler, HYDRONIC_MANAGER_MODULE };
