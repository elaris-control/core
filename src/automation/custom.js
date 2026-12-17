// src/automation/custom.js
// ⚡ Custom Logic Builder — Industrial Grade (Merged)
// 
// ✅ Keeps from original:
//   - All condition types: sensor_value, sensor_vs_sensor, io_state, time, day, sun, duration
//   - Off delay per action, cooldown per rule
//   - Scene activation + notify actions
//   - AO scaling (dT → % range)
// 
// ✅ Adds from Toumbanos V2:
//   - Nested logic groups (recursive AND/OR groups)
//   - Hard interlock layer (instant bypass)
//   - Feedback timeout + latching alarms (flow switch / proof of run)
//   - Anti-short cycle (min ON/OFF timers per rule)
//
// Rule schema (stored as JSON in module_settings key "rules"):
// [{
//   id, name, enabled,
//   mode: "stateful" | "trigger" (default "trigger" for legacy, "stateful" recommended for industrial control)
// 
//   // LOGIC (choose one)
//   // A) legacy flat:
//   logic: "AND"|"OR", conditions: [Condition]
//   // B) nested:
//   logic_group: { type:"AND"|"OR", conditions:[Condition], groups:[logic_group] }
//   // (aliases supported: logicGroup, group)
//
//   // Optional hysteresis:
//   hysteresis: { enabled: bool, off_conditions:[Condition], off_logic:"AND"|"OR", off_group?:logic_group }
//
//   // Timing:
//   cooldown: seconds (edge trigger cooldown; applies on OFF→ON transitions / trigger fires)
//   timers: { min_off_s?: number, min_on_s?: number } // anti-short cycle
//
//   // Safety (optional):
//   safety: {
//     enabled?: bool,
//     latch?: bool, // default true
//     interlock_io?: number,               // IO DB id for hard interlock
//     interlock_active_state?: "ON"|"OFF", // default "ON"
//     feedback_io?: number,                // IO DB id for proof/flow switch
//     feedback_expected_state?: "ON"|"OFF",// default "ON"
//     startup_delay_s?: number             // default 10
//   }
//
//   // Actions:
//   actions: [
//     { kind:"DO"|"AO", io_id:number, command?:"ON"|"OFF", min_pct?:number, max_pct?:number, off_delay_s?:number },
//     { kind:"notify", notify_title?, notify_body?, notify_level? },
//     { kind:"scene",  scene_id:number },
//   ]
// }]

'use strict';

const { localMinutes, weekdayKey } = require('./time_utils');

// ─────────────────────────────────────────────────────────────────────────────
// Runtime state (not persisted) — per instance + per rule
// ─────────────────────────────────────────────────────────────────────────────

const ruleRuntime = new Map(); // key: "instId_ruleId" -> state
const analogLast  = new Map(); // "instId_ruleId_ioId" -> last AO percent sent
const offTimers   = new Map(); // "instId_ruleId_ioId" -> timeoutId (OFF delay)
const condDurationStart = new Map(); // "instId_<condKey>" -> startTs
const pidState    = new Map(); // "instId_ruleId_ioId_pid" -> { integral, lastError, lastTs }
const rampState   = new Map(); // "instId_ruleId_ioId_ramp" -> { startPct, targetPct, startTs, durationMs }
const counterState= new Map(); // "instId_cnt_key" -> { count, lastInner, lastTrueTs }

const ANALOG_TYPES = new Set(["dimmer","ao","analog","pwm"]);

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

// Normalize percent to 0..100 with 0.5% resolution
function normPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(clamp(n, 0, 100) * 2) / 2;
}

function getRuleKey(instId, ruleId) { return `${instId}_${ruleId}`; }

function getRuntime(key) {
  if (!ruleRuntime.has(key)) {
    ruleRuntime.set(key, {
      status: "OK",               // OK | ALARM | LOCKED
      alarmReason: null,          // string
      alarmCount: 0,            // consecutive alarms without a verified OK run
      lockedTs: 0,              // when LOCKED
      feedbackVerified: false,  // true after feedback proof passed (resets alarmCount)
      logicState: "OFF",          // OFF | ON  (stateful rules)
      lastSent: null,             // last command string "ON"/"OFF"
      lastOnTs: 0,
      lastOffTs: 0,
      lastTriggerTs: 0,           // cooldown anchor
      feedbackStartTs: null,      // when command became ON (for feedback timeout)
    });
  }
  return ruleRuntime.get(key);
}

function clearOffTimer(timerKey) {
  const t = offTimers.get(timerKey);
  if (t) clearTimeout(t);
  offTimers.delete(timerKey);
}

function scheduleOff(timerKey, delayMs, fn) {
  clearOffTimer(timerKey);
  if (delayMs <= 0) { fn(); return; }
  const t = setTimeout(() => {
    offTimers.delete(timerKey);
    try { fn(); } catch {}
  }, delayMs);
  offTimers.set(timerKey, t);
}

function isAnalogAction(a, ctx) {
  if (!a) return false;
  if (a.kind === "AO") return true;
  const engine = ctx?._engine;
  const io = engine?._getIOById?.get(Number(a.io_id));
  return io ? ANALOG_TYPES.has(io.type) : false;
}

// ─────────────────────────────────────────────────────────────────────────────
// AO scaling helpers (kept from original, improved to work with nested groups)
// ─────────────────────────────────────────────────────────────────────────────

const DT_SPAN_DEFAULT = 20; // °C span above dt_on (offset) to reach max%

function findFirstDtCondFromConditions(conditions) {
  if (!Array.isArray(conditions)) return null;
  return conditions.find(c => c && c.type === "sensor_vs_sensor" && c.io_a && c.io_b) || null;
}

function findFirstDtCondFromGroup(group, visited, depth) {
  if (!group) return null;

  // Safety against accidental cyclic graphs.
  if (!visited) visited = new WeakSet();
  if (typeof group === "object" && group !== null) {
    if (visited.has(group)) return null;
    visited.add(group);
  }
  depth = (depth ?? 0);
  if (depth > 32) return null;

  const c0 = findFirstDtCondFromConditions(group.conditions || []);
  if (c0) return c0;
  for (const g of (group.groups || [])) {
    const c = findFirstDtCondFromGroup(g, visited, depth + 1);
    if (c) return c;
  }
  return null;
}

function getRuleDtCond(rule) {
  // Try legacy first, then nested groups, then hysteresis off group as fallback.
  return (
    findFirstDtCondFromConditions(rule?.conditions) ||
    findFirstDtCondFromGroup(rule?.logic_group || rule?.logicGroup || rule?.group) ||
    findFirstDtCondFromGroup(rule?.hysteresis?.off_group) ||
    null
  );
}

function getAoMinMax(a) {
  let minP = Number(a?.min_pct);
  let maxP = Number(a?.max_pct);
  if (!Number.isFinite(minP)) minP = 0;
  if (!Number.isFinite(maxP)) maxP = 100;
  minP = normPct(minP);
  maxP = normPct(maxP);
  if (minP > maxP) { const t = minP; minP = maxP; maxP = t; }
  return { minP, maxP };
}

// Compute AO percent from dT = (sensorA - sensorB), scaled from [dt_on .. dt_on+DT_SPAN_DEFAULT] to [min% .. max%].
// dt_on is taken from the first "Sensor A ▶ Sensor B" condition offset (typical solar pattern: A > B + offset).
function computeAoPct(rule, action, ctx) {
  const { minP, maxP } = getAoMinMax(action);

  // Fixed output if min==max (also backward compatible with legacy "value" rules converted in UI)
  if (Math.abs(minP - maxP) < 0.001) return minP;

  const c = getRuleDtCond(rule);
  if (!c) return maxP; // no dt condition → safest: drive to max within range

  const a = getIOValue(c.io_a, ctx);
  const b = getIOValue(c.io_b, ctx);
  if (a === null || b === null) return minP;

  const dt = a - b;
  const dtOn = Number(c.offset || 0);              // use +offset as baseline
  const span = DT_SPAN_DEFAULT;
  const dtMax = dtOn + span;

  let t;
  if (dtMax === dtOn) {
    t = dt > dtOn ? 1 : 0;
  } else {
    t = (dt - dtOn) / (dtMax - dtOn);
  }
  t = clamp(t, 0, 1);
  const out = minP + t * (maxP - minP);
  return normPct(out);
}

// ─────────────────────────────────────────────────────────────────────────────
// PID controller helper (used by kind:"PID" actions)
// ─────────────────────────────────────────────────────────────────────────────

function pidStep(stateKey, measured, setpoint, kp, ki, kd, now, minP, maxP) {
  if (!pidState.has(stateKey)) {
    pidState.set(stateKey, { integral: 0, lastError: 0, lastTs: now });
  }
  const ps = pidState.get(stateKey);
  const dt = clamp((now - ps.lastTs) / 1000, 0, 60);
  ps.lastTs = now;
  const error = setpoint - measured;
  ps.integral += error * dt;
  const maxInt = 100 / Math.max(Math.abs(ki), 0.001);
  ps.integral = clamp(ps.integral, -maxInt, maxInt);
  const derivative = dt > 0 ? (error - ps.lastError) / dt : 0;
  ps.lastError = error;
  return normPct(clamp(kp * error + ki * ps.integral + kd * derivative, minP, maxP));
}

function resetPid(stateKey) { pidState.delete(stateKey); }

// ─────────────────────────────────────────────────────────────────────────────
// Ramp helpers (for AO actions with ramp_time_s)
// ─────────────────────────────────────────────────────────────────────────────

function rampInit(rampKey, startPct, targetPct, durationMs, now) {
  rampState.set(rampKey, { startPct: normPct(startPct), targetPct: normPct(targetPct), startTs: now, durationMs });
}

function rampCurrentPct(rs, now) {
  if (!rs) return null;
  const elapsed = now - rs.startTs;
  if (elapsed >= rs.durationMs) return rs.targetPct;
  const ratio = elapsed / rs.durationMs;
  return normPct(rs.startPct + ratio * (rs.targetPct - rs.startPct));
}

// Ramp DOWN via timed steps (runs independently of handler ticks)
function scheduleRampDown(startPct, rampMs, ioId, key, ruleName, ctx, send) {
  if (startPct <= 0 || rampMs <= 0) return;
  const steps = Math.max(4, Math.round(rampMs / 500));
  const stepDelay = rampMs / steps;
  for (let s = 1; s <= steps; s++) {
    const p = normPct(startPct * (1 - s / steps));
    const aoKey = `${key}_${ioId}`;
    setTimeout(() => {
      analogLast.set(aoKey, p);
      sendToIO(ioId, p, `Rule "${ruleName}" ramp OFF`, ctx, send);
    }, s * stepDelay);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Condition evaluation (kept + fixes for multi-site sun + instance-scoped duration)
// ─────────────────────────────────────────────────────────────────────────────

function evalConditions(conditions, logic, ctx) {
  if (!conditions?.length) return false;
  const results = conditions.map(c => { try { return evalCond(c, ctx); } catch { return false; } });
  return logic === "OR" ? results.some(Boolean) : results.every(Boolean);
}

// Nested groups evaluator: { type:'AND'|'OR', conditions:[...], groups:[...] }
function evalLogicGroup(ctx, group, visited, depth) {
  if (!group) return false;

  // Safety: prevent accidental cyclic graphs (UI bugs) from locking Node's event loop.
  // Note: pure JSON cannot contain cycles, but this guard keeps the engine safe even if
  // an in-memory graph ends up cyclic.
  if (!visited) visited = new WeakSet();
  if (typeof group === "object" && group !== null) {
    if (visited.has(group)) {
      try { console.warn("[CUSTOM] Cycle detected in logic_group. Cutting recursion."); } catch {}
      return false;
    }
    visited.add(group);
  }
  depth = (depth ?? 0);
  if (depth > 32) {
    try { console.warn("[CUSTOM] logic_group max depth exceeded. Cutting recursion."); } catch {}
    return false;
  }

  const condResults = (group.conditions || []).map(c => {
    try { return evalCondAny(c, ctx); } catch { return false; }
  });
  const groupResults = (group.groups || []).map(g => {
    try { return evalLogicGroup(ctx, g, visited, depth + 1); } catch { return false; }
  });
  const all = [...condResults, ...groupResults];
  if (all.length === 0) return false;
  return String(group.type || "AND").toUpperCase() === "OR"
    ? all.some(Boolean)
    : all.every(Boolean);
}

// Accept both "old" condition schema (type/...) and "simple" schema (io_id/op/value)
function evalCondAny(cond, ctx) {
  if (!cond) return false;
  if (cond.type) return evalCond(cond, ctx);

  // Simple fallback: { io_id, op, value }
  const op = cond.op || cond.operator || "==";
  const raw = getIOState(cond.io_id, ctx);
  if (raw == null) return false;

  // If comparing against ON/OFF or strings
  const rhs = cond.value;
  if (typeof rhs === "string") {
    const a = String(raw).toUpperCase();
    const b = String(rhs).toUpperCase();
    if (op === "==" || op === "===") return a === b;
    if (op === "!=" || op === "!==") return a !== b;
  }

  const aN = parseFloat(raw);
  const bN = Number(rhs);
  if (!Number.isFinite(aN) || !Number.isFinite(bN)) return false;
  switch (op) {
    case ">":  return aN >  bN;
    case ">=": return aN >= bN;
    case "<":  return aN <  bN;
    case "<=": return aN <= bN;
    case "==": return Math.abs(aN - bN) < 0.05;
    case "!=": return Math.abs(aN - bN) >= 0.05;
    default:   return false;
  }
}

function getTestOverride(ioId, ctx) {
  const src = ctx?._testIOValues;
  if (!src || !ioId) return undefined;
  const idNum = Number(ioId);
  if (src instanceof Map) {
    if (src.has(idNum)) return src.get(idNum);
    if (src.has(String(idNum))) return src.get(String(idNum));
    return undefined;
  }
  if (Object.prototype.hasOwnProperty.call(src, idNum)) return src[idNum];
  if (Object.prototype.hasOwnProperty.call(src, String(idNum))) return src[String(idNum)];
  return undefined;
}

// Get numeric value for any IO by its raw DB id
function getIOValue(ioId, ctx) {
  if (!ioId) return null;
  const testValue = getTestOverride(ioId, ctx);
  if (testValue !== undefined) {
    const v = parseFloat(testValue?.value ?? testValue);
    return isNaN(v) ? null : v;
  }
  const engine = ctx._engine;
  if (!engine) return null;
  const io  = engine._getIOById.get(Number(ioId));
  if (!io) return null;

  // respect IO overrides if active
  const ov = engine.getActiveIOOverride?.(io.id);
  if (ov && ov.active) {
    const v = parseFloat(ov.value);
    return isNaN(v) ? null : v;
  }

  const row = engine._getLatestState.get(io.device_id, io.key);
  if (!row) return null;
  const v = parseFloat(row.value);
  return isNaN(v) ? null : v;
}

function getIOState(ioId, ctx) {
  if (!ioId) return null;
  const testValue = getTestOverride(ioId, ctx);
  if (testValue !== undefined) return String(testValue?.value ?? testValue);
  const engine = ctx._engine;
  if (!engine) return null;
  const io  = engine._getIOById.get(Number(ioId));
  if (!io) return null;

  // respect IO overrides if active
  const ov = engine.getActiveIOOverride?.(io.id);
  if (ov && ov.active) return String(ov.value);

  const row = engine._getLatestState.get(io.device_id, io.key);
  return row?.value ?? null;
}

// Main condition evaluator (original types)
function evalCond(cond, ctx) {
  const compare = (a, op, b) => {
    switch(op) {
      case ">":  return a >  b;
      case ">=": return a >= b;
      case "<":  return a <  b;
      case "<=": return a <= b;
      case "==": return Math.abs(a - b) < 0.05;
      case "!=": return Math.abs(a - b) >= 0.05;
      default:   return false;
    }
  };

  if (cond.type === "sensor_value") {
    const v = getIOValue(cond.io_id, ctx);
    if (v === null) return false;
    return compare(v, cond.operator, Number(cond.value));
  }

  if (cond.type === "sensor_vs_sensor") {
    const a = getIOValue(cond.io_a, ctx);
    const b = getIOValue(cond.io_b, ctx);
    if (a === null || b === null) return false;
    return compare(a, cond.operator, b + Number(cond.offset || 0));
  }

  if (cond.type === "io_state") {
    const s = getIOState(cond.io_id, ctx);
    if (s === null) return false;
    const expected = String(cond.equals || "ON").toUpperCase();
    return String(s).toUpperCase() === expected;
  }

  if (cond.type === "time") {
    const hhmm   = t => { const [h,m] = (t||"00:00").split(":").map(Number); return h*60+m; };
    const d = new Date();
    const nowMin = localMinutes(ctx?._siteInfo || null);
    const after  = hhmm(cond.after);
    const before = hhmm(cond.before);
    return after < before
      ? nowMin >= after && nowMin < before
      : nowMin >= after || nowMin < before;
  }

  if (cond.type === "day") {
    const days  = ["sun","mon","tue","wed","thu","fri","sat"];
    const today = weekdayKey(ctx?._siteInfo || null);
    return (cond.days || []).includes(today);
  }

  // sunrise / sunset condition (multi-site safe)
  if (cond.type === "sun") {
    const engine = ctx?._engine;
    let lat = null, lon = null;

    // preferred: engine passes siteInfo into handler → ctx._siteInfo
    if (ctx?._siteInfo?.lat != null && ctx?._siteInfo?.lon != null) {
      lat = Number(ctx._siteInfo.lat);
      lon = Number(ctx._siteInfo.lon);
    } else if (engine?.db && ctx?.instance?.site_id) {
      try {
        const row = engine.db.prepare("SELECT lat,lon FROM sites WHERE id = ?").get(Number(ctx.instance.site_id));
        if (row?.lat != null && row?.lon != null) { lat = Number(row.lat); lon = Number(row.lon); }
      } catch {}
    }

    const sun = (lat && lon) ? getSunMinutes(lat, lon) : null;
    if (!sun) return false;
    const base   = cond.sun_event === "sunset" ? sun.sunset : sun.sunrise;
    if (base == null) return false;
    const offset = Number(cond.offset_min || 0);
    const target = base + offset;
    const nowMin = localMinutes(ctx?._siteInfo || null);
    if (cond.sun_when === "after")  return nowMin >= target;
    if (cond.sun_when === "before") return nowMin < target;
    if (cond.sun_when === "daytime")  return nowMin >= sun.sunrise && nowMin < sun.sunset;
    if (cond.sun_when === "nighttime") return nowMin < sun.sunrise || nowMin >= sun.sunset;
    return false;
  }

  // duration condition: inner_condition must have been true for >= min_minutes
  if (cond.type === "duration") {
    const inner = cond.inner_condition;
    if (!inner) return false;

    let innerMet = false;
    try { innerMet = evalCondAny(inner, ctx); } catch {}

    const instKey = String(ctx?.instance?.id ?? "0");
    const dKey = `${instKey}_${String(cond._dur_key || JSON.stringify(inner))}`;

    if (innerMet) {
      if (!condDurationStart.has(dKey)) condDurationStart.set(dKey, Date.now());
      const elapsed = (Date.now() - condDurationStart.get(dKey)) / 60000; // minutes
      return elapsed >= Number(cond.min_minutes || 5);
    } else {
      condDurationStart.delete(dKey);
      return false;
    }
  }

  // counter condition: fires after inner_condition has rising-edged N times
  if (cond.type === "counter") {
    const inner = cond.inner_condition;
    if (!inner) return false;
    const instKey = String(ctx?.instance?.id ?? "0");
    const cKey = `${instKey}_cnt_${cond._cnt_key || JSON.stringify(inner)}`;
    if (!counterState.has(cKey)) counterState.set(cKey, { count: 0, lastInner: false, lastTrueTs: 0 });
    const cs = counterState.get(cKey);

    // Reset if quiet for reset_after_s
    const resetAfterMs = Number(cond.reset_after_s || 0) * 1000;
    if (resetAfterMs > 0 && cs.lastTrueTs > 0 && (Date.now() - cs.lastTrueTs) > resetAfterMs) {
      cs.count = 0;
    }

    // Rising edge: inner transitions false→true
    const innerNow = (() => { try { return evalCondAny(inner, ctx); } catch { return false; } })();
    if (innerNow && !cs.lastInner) {
      cs.count++;
      cs.lastTrueTs = Date.now();
    }
    cs.lastInner = innerNow;

    const target = Number(cond.target_count || 1);
    const met = cs.count >= target;
    if (met && cond.reset_on_meet !== false) cs.count = 0;
    return met;
  }

  // instance_status condition: use broadcast state of another module instance
  if (cond.type === "instance_status") {
    const engine = ctx?._engine;
    const targetId = Number(cond.instance_id);
    if (!engine || !targetId) return false;
    const state =
      engine.getInstanceBroadcastState?.(targetId) ||
      engine._instanceBroadcastCache?.get?.(targetId) ||
      engine._broadcastCache?.get?.(targetId) ||
      engine.instanceStates?.get?.(targetId) ||
      null;
    if (!state || typeof state !== 'object') return false;

    // Navigate dot-separated field path (e.g. "zones.0.calling")
    let val = state;
    for (const f of String(cond.field || 'status').split('.')) {
      if (val == null || typeof val !== 'object') { val = null; break; }
      val = val[f];
    }
    if (val == null) return false;

    const op  = cond.operator || '==';
    const tgt = cond.value;
    const valStr = String(val).toLowerCase();
    const tgtStr = String(tgt ?? '').toLowerCase();
    if (op === '==' || op === '===') return valStr === tgtStr;
    if (op === '!=' || op === '!==') return valStr !== tgtStr;
    const aN = parseFloat(val), bN = Number(tgt);
    if (!Number.isFinite(aN)) return false;
    switch (op) {
      case '>':  return aN > bN;
      case '>=': return aN >= bN;
      case '<':  return aN < bN;
      case '<=': return aN <= bN;
      default:   return false;
    }
  }

  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Safety helpers (interlock + feedback proof)
// ─────────────────────────────────────────────────────────────────────────────

function isInterlockActive(rule, ctx) {
  const ioId = rule?.safety?.interlock_io;
  if (!ioId) return false;
  const expected = String(rule?.safety?.interlock_active_state || "ON").toUpperCase();
  const s = getIOState(ioId, ctx);
  if (s == null) return false;
  return String(s).toUpperCase() === expected;
}

function isFeedbackOk(rule, ctx) {
  const ioId = rule?.safety?.feedback_io;
  if (!ioId) return true; // no feedback configured => don't block
  const expected = String(rule?.safety?.feedback_expected_state || "ON").toUpperCase();
  const s = getIOState(ioId, ctx);
  if (s == null) return false;
  return String(s).toUpperCase() === expected;
}

function registerAlarm(st, reason) {
  st.alarmCount = (st.alarmCount || 0) + 1;
  st.alarmReason = reason;
  if (st.alarmCount >= 3) {
    st.status = "LOCKED";
    st.lockedTs = Date.now();
  } else {
    st.status = "ALARM";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Actions (outputs / notify / scene)
// ─────────────────────────────────────────────────────────────────────────────

function doNotify(action, ruleName, ctx) {
  try {
    const notify = ctx._engine?.notify;
    if (!notify) return;
    notify({
      title: action?.notify_title || ruleName || "Rule triggered",
      body:  action?.notify_body  || "",
      level: action?.notify_level || "info",
    });
  } catch(e) { console.error("[CUSTOM] notify error:", e.message); }
}

function doScene(action, ctx) {
  try {
    const engine = ctx._engine;
    if (!engine?.scenesApi) return;
    engine.scenesApi.activate(Number(action.scene_id), {
      engine,
      mqttApi:     engine.mqttApi,
      notify:      engine.notify,
      triggeredBy: "custom_rule",
    }).catch(e => console.error("[SCENES] activate from rule:", e.message));
  } catch(e) { console.error("[CUSTOM] scene action error:", e.message); }
}

function sendToIO(ioId, command, reason, ctx, send) {
  // Find matching input_key from mappings by io_id
  const engine   = ctx._engine;
  const mappings = ctx.mappings || [];
  const m        = mappings.find(x => x.io_id === Number(ioId));
  const inputKey = m?.input_key;

  if (inputKey) {
    send(inputKey, command, reason);
    return;
  }

  // Direct publish via engine if mapping not present (rare)
  if (engine && ioId) {
    const io = engine._getIOById.get(Number(ioId));
    if (io && engine.mqttApi) {
      const isAnalog = ANALOG_TYPES.has(io.type);
      let out = command;
      if (isAnalog) out = normPct(command);
      const sent = engine.sendIOCommand ? engine.sendIOCommand(io, out, { instanceId: ctx.instance.id, moduleId: ctx.instance.module_id, reason }) : null;
      if (sent && sent.ok) {
        try { engine._logAction.run({ instance_id: ctx.instance.id, action: `${io.key}_${sent.value}`, reason, ts: Date.now() }); } catch {}
      }
    }
  }
}

function forceAllOutputsOff(rule, ctx, send, reason) {
  for (const a of (rule.actions || [])) {
    if (a.kind === "notify") continue;
    if (a.kind === "scene") continue;
    const ioId    = a.io_id;
    const baseKey = `${ctx.instance.id}_${rule.id}_${ioId}`;
    const timerKey = baseKey;
    clearOffTimer(timerKey);
    // Clean up PID and ramp state for this action
    pidState.delete(`${baseKey}_pid`);
    rampState.delete(`${baseKey}_ramp`);

    if (a.kind === "PID" || isAnalogAction(a, ctx)) {
      analogLast.set(baseKey, 0);
      sendToIO(ioId, 0, reason, ctx, send);
    } else {
      sendToIO(ioId, "OFF", reason, ctx, send);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Main handler
// ─────────────────────────────────────────────────────────────────────────────

// Test mode log per instance: instId → [{ts, ruleId, ruleName, action, reason}]
const testModeLog = new Map();

function customHandler(ctx, send, siteInfo = null) {
  // Make site info available to sun conditions
  ctx._siteInfo = siteInfo;

  const rulesJson = ctx.settingStr("rules", "[]");
  let rules;
  try { rules = JSON.parse(rulesJson); } catch { return; }
  if (!Array.isArray(rules)) return;

  const now    = Date.now();
  const instId = ctx.instance.id;

  // ── Test mode: intercept send() and log what would be sent ───────────────
  const testMode = ctx.settingStr('test_mode', '0') === '1';
  if (!testModeLog.has(instId)) testModeLog.set(instId, []);
  const tmLog = testModeLog.get(instId);

  if (testMode) {
    const realSend = send;
    send = (key, value, reason) => {
      const entry = { ts: Date.now(), key, value: String(value), reason: reason || '' };
      tmLog.push(entry);
      if (tmLog.length > 200) tmLog.shift();
      console.log(`[CUSTOM TEST] DRY-RUN: ${key} → ${value}  (${reason || ''})`);
      // Do NOT call real send — dry run only
    };
  }

  // Garbage collect removed rules for this instance
  const activeKeys = new Set();
  for (const r of rules) if (r?.id != null) activeKeys.add(getRuleKey(instId, r.id));
  for (const k of Array.from(ruleRuntime.keys())) {
    if (k.startsWith(`${instId}_`) && !activeKeys.has(k)) ruleRuntime.delete(k);
  }

  for (const rule of rules) {
    if (!rule?.enabled || !Array.isArray(rule.actions) || rule.actions.length === 0) continue;

    const key = getRuleKey(instId, rule.id);
    const st  = getRuntime(key);

    // 1) HARD INTERLOCK (instant bypass)
    if (isInterlockActive(rule, ctx)) {
      const latch = (rule?.safety?.latch !== false);
      if (latch) registerAlarm(st, "INTERLOCK");
      st.logicState = "OFF";
      st.lastOffTs = now;
      if (st.lastSent !== "OFF") {
        forceAllOutputsOff(rule, ctx, send, 'CRITICAL: Hard Interlock Active');
        st.lastSent = "OFF";
      }
      continue;
    }

    // 2) If latched ALARM -> force OFF until reset_alarm. If LOCKED -> always force OFF.
    const latchEnabled = (rule?.safety?.latch !== false);
    if ((st.status === "ALARM" && latchEnabled) || st.status === "LOCKED") {
      st.logicState = "OFF";
      st.lastOffTs = now;
      if (st.lastSent !== "OFF") {
        const tag = (st.status === "LOCKED") ? "LOCKED" : "ALARM latched";
        const reason = `${tag} (${st.alarmReason || "UNKNOWN"})`;
        forceAllOutputsOff(rule, ctx, send, reason);
        st.lastSent = "OFF";
      }
      continue;
    } else if (st.status === "ALARM" && !latchEnabled) {
      // auto-clear if latch disabled
      st.status = "OK";
      st.alarmReason = null;
    }


    // 3) LOGIC EVALUATION
    const group = rule.logic_group || rule.logicGroup || rule.group || (rule.logic && typeof rule.logic === "object" ? rule.logic : null);
    const isLogicTrue = group
      ? evalLogicGroup(ctx, group)
      : evalConditions(rule.conditions, rule.logic || "AND", ctx);

    // hysteresis off evaluation (optional)
    const hysteresisEnabled = !!rule?.hysteresis?.enabled;
    const offGroup = rule?.hysteresis?.off_group;
    const offMet = hysteresisEnabled
      ? (offGroup
          ? evalLogicGroup(ctx, offGroup)
          : evalConditions(rule?.hysteresis?.off_conditions, rule?.hysteresis?.off_logic || "AND", ctx))
      : false;

    // Desired state for stateful rules:
    // - With hysteresis: OFF→ON uses isLogicTrue. ON→OFF uses offMet.
    // - Without hysteresis: ON while isLogicTrue.
    const mode = rule.mode || "trigger"; // legacy default
    let desired = "OFF";

    if (mode === "stateful") {
      if (hysteresisEnabled) {
        if (st.logicState === "OFF" && isLogicTrue) desired = "ON";
        else if (st.logicState === "ON" && offMet) desired = "OFF";
        else desired = st.logicState;
      } else {
        desired = isLogicTrue ? "ON" : "OFF";
      }

      // 4) Cooldown on OFF→ON transitions
      const cooldownMs = Math.max(0, Number(rule.cooldown ?? 60)) * 1000;
      if (desired === "ON" && st.logicState === "OFF" && st.lastTriggerTs && (now - st.lastTriggerTs < cooldownMs)) {
        desired = "OFF";
      }

      // 5) Anti-short cycle (min ON/OFF)
      const minOffMs = Math.max(0, Number(rule?.timers?.min_off_s || 0)) * 1000;
      const minOnMs  = Math.max(0, Number(rule?.timers?.min_on_s  || 0)) * 1000;

      if (desired === "ON" && st.lastOffTs && (now - st.lastOffTs < minOffMs)) {
        desired = "OFF";
      }
      if (desired === "OFF" && st.lastOnTs && (now - st.lastOnTs < minOnMs)) {
        desired = "ON";
      }

      // 6) Feedback timeout (proof-of-run)
      if (rule?.safety?.enabled) {
        if (desired === "ON") {
          if (!st.feedbackStartTs) st.feedbackStartTs = now;
          const elapsedS = (now - st.feedbackStartTs) / 1000;
          const delayS   = Number(rule?.safety?.startup_delay_s ?? 10);
          if (elapsedS > delayS) {
            const ok = isFeedbackOk(rule, ctx);
            if (ok && !st.feedbackVerified) {
              // Feedback proof passed: clear consecutive alarm streak
              st.feedbackVerified = true;
              st.alarmCount = 0;
            }
            if (!ok) {
              registerAlarm(st, "FEEDBACK_TIMEOUT");
              st.logicState = "OFF";
              st.lastOffTs = now;
              st.feedbackStartTs = null;
              st.feedbackVerified = false;

              forceAllOutputsOff(rule, ctx, send, "ALARM: No Flow/Feedback detected");

              // optional notify
              doNotify({ notify_title: `ALARM: ${rule.name || "Rule"}`, notify_body: "No flow/feedback detected", notify_level: "error" }, rule.name, ctx);
              continue;
            }
          }
        } else {
          st.feedbackStartTs = null;
          st.feedbackVerified = false;
        }
      }

      // 7) EXECUTION
      if (desired !== st.logicState) {
        st.logicState = desired;
        if (desired === "ON") { st.lastOnTs = now; st.lastTriggerTs = now; }
        else { st.lastOffTs = now; }

        for (const a of rule.actions) {
          if (a.kind === "notify") { if (desired === "ON") doNotify(a, rule.name, ctx); continue; }
          if (a.kind === "scene")  { if (desired === "ON") doScene(a, ctx); continue; }

          const timerKey = `${key}_${a.io_id}`;
          clearOffTimer(timerKey);

          if (desired === "ON") {
            if (a.kind === "PID") {
              // PID runs continuously in the AO update loop — skip on transition
            } else if (isAnalogAction(a, ctx)) {
              const pct = computeAoPct(rule, a, ctx);
              const rampMs = Number(a.ramp_time_s || 0) * 1000;
              if (rampMs > 0) {
                rampInit(`${key}_${a.io_id}_ramp`, analogLast.get(`${key}_${a.io_id}`) || 0, pct, rampMs, now);
              } else {
                analogLast.set(`${key}_${a.io_id}`, pct);
                sendToIO(a.io_id, pct, `Rule "${rule.name}" ON`, ctx, send);
              }
            } else {
              sendToIO(a.io_id, a.command || "ON", `Rule "${rule.name}" ON`, ctx, send);
            }
          } else {
            const delayMs = Math.max(0, Number(a.off_delay_s || 0)) * 1000;
            if (a.kind === "PID") {
              resetPid(`${key}_${a.io_id}_pid`);
              scheduleOff(timerKey, delayMs, () => {
                analogLast.set(`${key}_${a.io_id}`, 0);
                sendToIO(a.io_id, 0, `Rule "${rule.name}" OFF`, ctx, send);
              });
            } else {
              scheduleOff(timerKey, delayMs, () => {
                if (isAnalogAction(a, ctx)) {
                  const rampMs = Number(a.ramp_time_s || 0) * 1000;
                  const currentPct = analogLast.get(`${key}_${a.io_id}`) || 0;
                  rampState.delete(`${key}_${a.io_id}_ramp`);
                  if (rampMs > 0 && currentPct > 0) {
                    scheduleRampDown(currentPct, rampMs, a.io_id, key, rule.name, ctx, send);
                  } else {
                    analogLast.set(`${key}_${a.io_id}`, 0);
                    sendToIO(a.io_id, 0, `Rule "${rule.name}" OFF`, ctx, send);
                  }
                } else {
                  sendToIO(a.io_id, "OFF", `Rule "${rule.name}" OFF`, ctx, send);
                }
              });
            }
          }
        }

        st.lastSent = desired;
      }

      // While ON, keep AO/PID/ramp outputs updated each tick.
      if (st.logicState === "ON") {
        for (const a of rule.actions) {
          if (!a.io_id) continue;
          const aoKey = `${key}_${a.io_id}`;

          // PID action — continuous closed-loop control
          if (a.kind === "PID") {
            const measured = getIOValue(a.pid_sensor_io_id, ctx);
            if (measured !== null) {
              const sp  = Number(a.pid_setpoint ?? 0);
              const kp  = Number(a.pid_kp ?? 1.0);
              const ki  = Number(a.pid_ki ?? 0.1);
              const kd  = Number(a.pid_kd ?? 0.0);
              const { minP, maxP } = getAoMinMax(a);
              const inv = !!a.pid_inverse;
              const pct = pidStep(`${aoKey}_pid`, inv ? -measured : measured, inv ? -sp : sp, kp, ki, kd, now, minP, maxP);
              const last = analogLast.get(aoKey);
              if (last === undefined || Math.abs(last - pct) >= 0.25) {
                analogLast.set(aoKey, pct);
                sendToIO(a.io_id, pct, `Rule "${rule.name}" PID`, ctx, send);
              }
            }
            continue;
          }

          if (!isAnalogAction(a, ctx)) continue;

          // Ramp UP — interpolate toward target
          const rampKey = `${aoKey}_ramp`;
          const rs = rampState.get(rampKey);
          if (rs) {
            const rampedPct = rampCurrentPct(rs, now);
            analogLast.set(aoKey, rampedPct);
            sendToIO(a.io_id, rampedPct, `Rule "${rule.name}" ramp`, ctx, send);
            if (rampedPct === rs.targetPct) rampState.delete(rampKey); // ramp complete
            continue;
          }

          // Standard dT AO update
          const pct = computeAoPct(rule, a, ctx);
          const last = analogLast.get(aoKey);
          if (last === undefined || Math.abs(last - pct) >= 0.25) {
            analogLast.set(aoKey, pct);
            sendToIO(a.io_id, pct, `Rule "${rule.name}" (AO update)`, ctx, send);
          }
        }
      }
    } else {
      // TRIGGER MODE (legacy): condition met → execute actions (no auto OFF)
      const cooldownMs = Math.max(0, Number(rule.cooldown ?? 60)) * 1000;
      if (st.lastTriggerTs && (now - st.lastTriggerTs < cooldownMs)) continue;

      if (isLogicTrue) {
        st.lastTriggerTs = now;
        for (const a of rule.actions) {
          if (a.kind === "notify") { doNotify(a, rule.name, ctx); continue; }
          if (a.kind === "scene")  { doScene(a, ctx); continue; }

          if (a.kind === "PID") {
            const measured = getIOValue(a.pid_sensor_io_id, ctx);
            if (measured !== null) {
              const sp = Number(a.pid_setpoint ?? 0);
              const { minP, maxP } = getAoMinMax(a);
              const inv = !!a.pid_inverse;
              const pct = pidStep(`${key}_${a.io_id}_pid`, inv ? -measured : measured, inv ? -sp : sp, Number(a.pid_kp ?? 1), Number(a.pid_ki ?? 0.1), Number(a.pid_kd ?? 0), now, minP, maxP);
              analogLast.set(`${key}_${a.io_id}`, pct);
              sendToIO(a.io_id, pct, `Rule "${rule.name}" PID`, ctx, send);
            }
          } else if (isAnalogAction(a, ctx)) {
            const pct = computeAoPct(rule, a, ctx);
            analogLast.set(`${key}_${a.io_id}`, pct);
            sendToIO(a.io_id, pct, `Rule "${rule.name}"`, ctx, send);
          } else {
            sendToIO(a.io_id, a.command || "ON", `Rule "${rule.name}"`, ctx, send);
          }
        }
      }
    }
  }

  // Broadcast test mode status + recent log tail so UI can show dry-run activity
  if (testMode) {
    const recentLog = tmLog.slice(-20);
    if (ctx.broadcastState) {
      ctx.broadcastState({ test_mode: true, test_log_count: tmLog.length, test_log_recent: recentLog });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Sunrise/sunset helper (same algorithm as original)
// ─────────────────────────────────────────────────────────────────────────────

function getSunMinutes(lat, lon) {
  if (!lat || !lon) return null;
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;

  // approximate sunrise/sunset: NOAA simplified
  const date = new Date();
  const dayOfYear = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
                               Date.UTC(date.getFullYear(), 0, 0)) / 86400000);
  const lngHour = lon / 15;

  function calc(isSunrise) {
    const t = dayOfYear + ((isSunrise ? 6 : 18) - lngHour) / 24;
    const M = (0.9856 * t) - 3.289;
    let L = M + (1.916 * Math.sin(D2R*M)) + (0.020 * Math.sin(2*D2R*M)) + 282.634;
    L = (L + 360) % 360;

    let RA = R2D * Math.atan(0.91764 * Math.tan(D2R*L));
    RA = (RA + 360) % 360;

    const Lquadrant  = Math.floor(L/90) * 90;
    const RAquadrant = Math.floor(RA/90) * 90;
    RA = (RA + (Lquadrant - RAquadrant)) / 15;

    const sinDec = 0.39782 * Math.sin(D2R*L);
    const cosDec = Math.cos(Math.asin(sinDec));
    const cosH = (Math.cos(D2R*90.833) - (sinDec * Math.sin(D2R*lat))) / (cosDec * Math.cos(D2R*lat));
    if (cosH > 1 || cosH < -1) return null;

    let H = isSunrise ? (360 - R2D*Math.acos(cosH)) : (R2D*Math.acos(cosH));
    H /= 15;

    const T = H + RA - (0.06571*t) - 6.622;
    let UT = (T - lngHour) % 24;
    if (UT < 0) UT += 24;

    // convert UT to local minutes (assume system timezone)
    const local = new Date(date.toISOString().slice(0,10) + "T00:00:00Z");
    local.setUTCHours(Math.floor(UT), Math.round((UT%1)*60), 0, 0);
    return local.getHours()*60 + local.getMinutes();
  }

  const sunrise = calc(true);
  const sunset  = calc(false);
  if (sunrise == null || sunset == null) return null;
  return { sunrise, sunset };
}

// ─────────────────────────────────────────────────────────────────────────────
// Module descriptor + optional virtual commands
// ─────────────────────────────────────────────────────────────────────────────

const CUSTOM_MODULE = {
  id:          "custom",
  name:        "Industrial Logic",
  icon:        "⚙️",
  description: "Industrial-grade nested logic rules with interlocks, feedback proof, anti-short-cycle, schedules, AO scaling, scenes & notifications.",
  color:       "#a855f7",
  category:    "custom",
  dynamic: true,
  max_inputs:  20,
  input_templates: [
    { prefix: "in_ai",  label: "Sensor / AI Input",       type: "sensor", group: "inputs"  },
    { prefix: "in_di",  label: "Digital Input (DI/relay)",type: "sensor", group: "inputs"  },
    { prefix: "out_do", label: "Relay Output (DO)",       type: "relay",  group: "outputs" },
    { prefix: "out_ao", label: "Analog Output (AO)",      type: "analog", group: "outputs" },
  ],
  inputs: [],
  setpoints: [
    { key: 'test_mode', label: 'Test mode (dry run)', type: 'select', options: ['0','1'], default: '0',
      description: 'When enabled, all output commands are intercepted and logged but NOT sent to devices. Inspect results with the get_test_log command.' },
  ],

  // Optional: can be wired by your API to reset a latched alarm per rule.
  commands: {
    // Reset latched ALARM(s). If ruleId omitted, resets all ALARM rules for this instance.
    // Note: LOCKED rules (3 alarms in a row) require reset_lock.
    reset_alarm: (ctx, { ruleId } = {}) => {
      const instId = ctx.instance.id;
      let changed = 0;
      if (ruleId != null) {
        const key = getRuleKey(instId, ruleId);
        const st = getRuntime(key);
        if (st.status === "LOCKED") return { success: false, locked: true, alarmReason: st.alarmReason, alarmCount: st.alarmCount };
        if (st.status === "ALARM") {
          st.status = "OK";
          st.alarmReason = null;
          st.feedbackStartTs = null;
          st.feedbackVerified = false;
          changed = 1;
        }
        return { success: true, changed };
      }
      for (const [k, st] of ruleRuntime.entries()) {
        if (!k.startsWith(`${instId}_`)) continue;
        if (st.status === "ALARM") {
          st.status = "OK";
          st.alarmReason = null;
          st.feedbackStartTs = null;
          st.feedbackVerified = false;
          changed++;
        }
      }
      return { success: true, changed };
    },

    // Reset LOCK (after 3 consecutive alarms). If ruleId omitted, unlocks all locked rules for this instance.
    reset_lock: (ctx, { ruleId } = {}) => {
      const instId = ctx.instance.id;
      let changed = 0;
      const unlock = (st) => {
        st.status = "OK";
        st.alarmReason = null;
        st.alarmCount = 0;
        st.lockedTs = 0;
        st.feedbackStartTs = null;
        st.feedbackVerified = false;
        changed++;
      };
      if (ruleId != null) {
        const st = getRuntime(getRuleKey(instId, ruleId));
        if (st.status === "LOCKED") unlock(st);
        return { success: true, changed };
      }
      for (const [k, st] of ruleRuntime.entries()) {
        if (!k.startsWith(`${instId}_`)) continue;
        if (st.status === "LOCKED") unlock(st);
      }
      return { success: true, changed };
    },

    // ── Test Mode ────────────────────────────────────────────────────────────
    // Returns the last N intercepted dry-run commands.
    get_test_log: (ctx, { limit = 50 } = {}) => {
      const n = Math.min(Math.max(1, Number(limit) || 50), 200);
      if (ctx._engine?.getDryRunLogSummary) {
        const summary = ctx._engine.getDryRunLogSummary(ctx.instance.id, n) || { count: 0, recent: [] };
        return { success: true, test_mode: ctx.settingStr('test_mode', '0') === '1', entries: Array.isArray(summary.recent) ? summary.recent : [], total: Number(summary.count || 0) };
      }
      const log = testModeLog.get(ctx.instance.id) || [];
      return { success: true, test_mode: ctx.settingStr('test_mode', '0') === '1', entries: log.slice(-n), total: log.length };
    },

    // Clear the test log for this instance.
    clear_test_log: (ctx) => {
      if (ctx._engine?.clearDryRunLog) {
        ctx._engine.clearDryRunLog(ctx.instance.id);
        return { success: true };
      }
      testModeLog.set(ctx.instance.id, []);
      return { success: true };
    },

    // ── Rule Templates ────────────────────────────────────────────────────────
    // Save current rules (or provided rules) as a named template.
    save_template: (ctx, { name, rules } = {}) => {
      if (!name || typeof name !== 'string') return { success: false, error: 'name required' };
      try {
        const raw = ctx.settingStr('_templates_json', '{}');
        const templates = JSON.parse(raw) || {};
        const rulesJson = ctx.settingStr('rules', '[]');
        const rulesSrc  = rules || JSON.parse(rulesJson) || [];
        templates[name] = { name, rules: rulesSrc, savedAt: new Date().toISOString() };
        ctx.setSetting('_templates_json', JSON.stringify(templates));
        return { success: true, name, rule_count: rulesSrc.length };
      } catch (e) { return { success: false, error: e.message }; }
    },

    // Load a template's rules (returns rules array; caller must apply to 'rules' setting).
    load_template: (ctx, { name } = {}) => {
      if (!name) return { success: false, error: 'name required' };
      try {
        const templates = JSON.parse(ctx.settingStr('_templates_json', '{}')) || {};
        if (!templates[name]) return { success: false, error: `Template "${name}" not found` };
        return { success: true, template: templates[name] };
      } catch (e) { return { success: false, error: e.message }; }
    },

    // Apply a template: writes its rules into the 'rules' setting of this instance.
    apply_template: (ctx, { name } = {}) => {
      if (!name) return { success: false, error: 'name required' };
      try {
        const templates = JSON.parse(ctx.settingStr('_templates_json', '{}')) || {};
        if (!templates[name]) return { success: false, error: `Template "${name}" not found` };
        ctx.setSetting('rules', JSON.stringify(templates[name].rules));
        return { success: true, name, rule_count: templates[name].rules.length };
      } catch (e) { return { success: false, error: e.message }; }
    },

    // List saved templates.
    list_templates: (ctx) => {
      try {
        const templates = JSON.parse(ctx.settingStr('_templates_json', '{}')) || {};
        return { success: true, templates: Object.values(templates).map(t => ({ name: t.name, rule_count: (t.rules || []).length, savedAt: t.savedAt })) };
      } catch (e) { return { success: false, error: e.message }; }
    },

    // Delete a saved template.
    delete_template: (ctx, { name } = {}) => {
      if (!name) return { success: false, error: 'name required' };
      try {
        const templates = JSON.parse(ctx.settingStr('_templates_json', '{}')) || {};
        if (!templates[name]) return { success: false, error: `Template "${name}" not found` };
        delete templates[name];
        ctx.setSetting('_templates_json', JSON.stringify(templates));
        return { success: true };
      } catch (e) { return { success: false, error: e.message }; }
    },
  }
};

module.exports = { customHandler, CUSTOM_MODULE, evalConditions, evalLogicGroup, evalCondAny, evalCond };
