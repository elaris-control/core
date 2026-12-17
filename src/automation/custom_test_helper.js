'use strict';

const { localMinutes, weekdayKey, getSiteParts } = require('./time_utils');
const custom = require('./custom');

function normalizeTestValues(testValues = {}) {
  const map = new Map();
  if (!testValues || typeof testValues !== 'object') return map;
  for (const [k, v] of Object.entries(testValues)) {
    const id = Number(k);
    if (!Number.isFinite(id)) continue;
    map.set(id, v && typeof v === 'object' && 'value' in v ? v.value : v);
  }
  return map;
}

function normalizeWeekday(value) {
  const s = String(value || '').trim().slice(0, 3).toLowerCase();
  return ['sun','mon','tue','wed','thu','fri','sat'].includes(s) ? s : '';
}

function normalizeClock(value) {
  const s = String(value || '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return { hour: hh, minute: mm, label: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` };
}

function normalizeTestContext(testContext = {}) {
  const ctx = {
    weekday: normalizeWeekday(testContext.weekday),
    clock: normalizeClock(testContext.time_hhmm || testContext.time || testContext.clock),
  };
  return ctx;
}

function buildSiteInfo(siteInfo = null, testContext = {}) {
  const base = siteInfo && typeof siteInfo === 'object' ? { ...siteInfo } : {};
  const parts = {};
  if (testContext.clock) {
    parts.hour = testContext.clock.hour;
    parts.minute = testContext.clock.minute;
  }
  if (testContext.weekday) parts.weekday = testContext.weekday;
  if (Object.keys(parts).length) base.__test_parts = parts;
  return base;
}

function withTestContext(ctx, testValues = {}, siteInfo = null, testContext = {}) {
  const normalizedTestContext = normalizeTestContext(testContext);
  return {
    ...ctx,
    _siteInfo: buildSiteInfo(siteInfo || ctx._siteInfo || null, normalizedTestContext),
    _testContext: normalizedTestContext,
    _testIOValues: normalizeTestValues(testValues),
  };
}

function ioRow(ioId, ctx) {
  const engine = ctx?._engine;
  if (!engine || !ioId) return null;
  try { return engine._getIOById.get(Number(ioId)) || null; } catch { return null; }
}

function rawValue(ioId, ctx) {
  const io = ioRow(ioId, ctx);
  if (!io) return null;
  const override = ctx?._testIOValues;
  if (override instanceof Map && override.has(Number(ioId))) return override.get(Number(ioId));
  const ov = ctx?._engine?.getActiveIOOverride?.(io.id);
  if (ov && ov.active) return ov.value;
  const row = ctx?._engine?._getLatestState?.get(io.device_id, io.key);
  return row?.value ?? null;
}

function formatClock(mins) {
  const n = Number(mins);
  if (!Number.isFinite(n)) return '?';
  const mm = ((Math.round(n) % 1440) + 1440) % 1440;
  const hh = Math.floor(mm / 60);
  const m = mm % 60;
  return `${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function describeSource(ioId, ctx) {
  const id = Number(ioId);
  if (ctx?._testIOValues instanceof Map && ctx._testIOValues.has(id)) return 'test';
  const ov = ctx?._engine?.getActiveIOOverride?.(id);
  if (ov && ov.active) return 'forced';
  return 'live';
}

function conditionLabel(cond, ctx) {
  if (!cond) return 'unknown condition';
  try {
    if (cond.type === 'sensor_value') {
      if (!cond.io_id) return `Select a sensor first (${cond.operator || '?'} ${cond.value ?? '?'})`;
      const io = ioRow(cond.io_id, ctx);
      if (!io) return `Selected sensor #${cond.io_id} is missing from this site`;
      const val = rawValue(cond.io_id, ctx);
      return `${io?.name || io?.key || 'sensor'} ${cond.operator || '?'} ${cond.value} (now: ${val ?? 'no data'} • ${describeSource(cond.io_id, ctx)})`;
    }
    if (cond.type === 'sensor_vs_sensor') {
      if (!cond.io_a && !cond.io_b) return `Select Sensor A and Sensor B first`;
      if (!cond.io_a) return `Select Sensor A first`;
      if (!cond.io_b) return `Select Sensor B first`;
      const a = ioRow(cond.io_a, ctx);
      const b = ioRow(cond.io_b, ctx);
      if (!a || !b) return `One of the selected sensors is missing from this site`;
      const av = rawValue(cond.io_a, ctx);
      const bv = rawValue(cond.io_b, ctx);
      const off = Number(cond.offset || 0);
      return `${a?.name || 'A'} ${cond.operator || '>'} ${b?.name || 'B'} + ${off} (now: ${av ?? '?'} vs ${bv ?? '?'} • ${describeSource(cond.io_a, ctx)}/${describeSource(cond.io_b, ctx)})`;
    }
    if (cond.type === 'io_state') {
      if (!cond.io_id) return `Select an IO first (= ${String(cond.equals || 'ON').toUpperCase()})`;
      const io = ioRow(cond.io_id, ctx);
      if (!io) return `Selected IO #${cond.io_id} is missing from this site`;
      const val = rawValue(cond.io_id, ctx);
      return `${io?.name || io?.key || 'input'} = ${String(cond.equals || 'ON').toUpperCase()} (now: ${val ?? 'no data'} • ${describeSource(cond.io_id, ctx)})`;
    }
    if (cond.type === 'time') {
      return `time ${cond.after || '00:00'} → ${cond.before || '00:00'} (now: ${formatClock(localMinutes(ctx?._siteInfo || null))})`;
    }
    if (cond.type === 'day') {
      return `day in [${(cond.days || []).join(', ')}] (today: ${weekdayKey(ctx?._siteInfo || null)})`;
    }
    if (cond.type === 'sun') {
      const when = cond.sun_when || 'after';
      const ev = cond.sun_event || 'sunset';
      const off = Number(cond.offset_min || 0);
      return `${when} ${ev}${off ? (off > 0 ? '+' : '') + off + 'm' : ''}`;
    }
    if (cond.type === 'duration') {
      if (!cond.inner_condition?.io_id) return `Duration rule is incomplete — select the inner sensor first`;
      return `duration ${Number(cond.min_minutes || 5)} min`;
    }
    if (cond.logic_group || cond.group || cond.groups) return 'nested logic group';
    if (cond.io_id && cond.op) {
      const io = ioRow(cond.io_id, ctx);
      const val = rawValue(cond.io_id, ctx);
      return `${io?.name || io?.key || 'input'} ${cond.op} ${cond.value} (now: ${val ?? 'no data'} • ${describeSource(cond.io_id, ctx)})`;
    }
  } catch {}
  return cond.type || 'condition';
}

function actionPreview(action, rule, ctx) {
  const engine = ctx?._engine;
  const io = action?.io_id ? ioRow(action.io_id, ctx) : null;
  const ov = io ? engine?.getActiveIOOverride?.(io.id) : null;
  const isBlocked = !!(io && ov && ov.active && engine?.isOutputIO?.(io));
  const target = io?.name || io?.key || (action?.io_id ? `IO ${action.io_id}` : 'target');

  if (action?.kind === 'notify') {
    return {
      kind: 'notify',
      label: `Would notify: ${action.notify_title || rule?.name || 'Rule triggered'}`,
      target,
      blocked: false,
    };
  }

  if (action?.kind === 'scene') {
    if (!action?.scene_id) {
      return {
        kind: 'scene',
        label: 'Select a scene first',
        target: 'scene',
        blocked: false,
        incomplete: true,
      };
    }
    return {
      kind: 'scene',
      label: `Would activate scene #${action.scene_id}`,
      target: `scene ${action.scene_id}`,
      blocked: false,
    };
  }

  if (String(action?.kind).toUpperCase() === 'AO') {
    if (!action?.io_id) {
      return {
        kind: 'AO',
        label: 'Select an analog output target first',
        target: 'unassigned AO',
        blocked: false,
        incomplete: true,
      };
    }
    return {
      kind: 'AO',
      label: `Would set ${target} using auto AO range ${Number(action.min_pct ?? 0)}% → ${Number(action.max_pct ?? 100)}%`,
      target,
      blocked: isBlocked,
      forced_value: isBlocked ? ov?.value ?? null : null,
    };
  }
  if (String(action?.kind).toUpperCase() === 'DO' && !action?.io_id) {
    return {
      kind: 'DO',
      label: 'Select a relay output target first',
      target: 'unassigned relay',
      blocked: false,
      incomplete: true,
    };
  }

  return {
    kind: 'DO',
    label: `Would set ${target} ${String(action?.command || 'ON').toUpperCase()}`,
    target,
    blocked: isBlocked,
    forced_value: isBlocked ? ov?.value ?? null : null,
  };
}

function evaluateConditionSet(conditions = [], logic = 'AND', ctx) {
  const condResults = (Array.isArray(conditions) ? conditions : []).map(c => ({
    met: !!custom.evalCondAny(c, ctx),
    label: conditionLabel(c, ctx),
  }));
  return {
    condResults,
    allMet: !!custom.evalConditions(conditions || [], logic || 'AND', ctx),
  };
}

function evaluateRule(rule, ctx) {
  const group = rule?.logic_group || rule?.logicGroup || rule?.group || null;
  const enabled = rule?.enabled !== false;
  let condResults = [];
  let allMet = false;

  if (group) {
    const items = [
      ...((group.conditions || []).map(c => ({ kind: 'condition', ref: c }))),
      ...((group.groups || []).map(g => ({ kind: 'group', ref: g }))),
    ];
    condResults = items.map((item, idx) => {
      const met = item.kind === 'group'
        ? !!custom.evalLogicGroup(ctx, item.ref)
        : !!custom.evalCondAny(item.ref, ctx);
      return {
        met,
        label: item.kind === 'group'
          ? `group ${idx + 1} (${String(item.ref?.type || item.ref?.logic || item.ref?.operator || item.ref?.group?.type || 'nested').toLowerCase()})`
          : conditionLabel(item.ref, ctx),
      };
    });
    allMet = !!custom.evalLogicGroup(ctx, group);
  } else {
    const r = evaluateConditionSet(rule?.conditions || [], rule?.logic || 'AND', ctx);
    condResults = r.condResults;
    allMet = r.allMet;
  }

  let offResults = [];
  let offAllMet = false;
  if (rule?.hysteresis?.enabled) {
    const offGroup = rule?.hysteresis?.off_group || rule?.hysteresis?.offGroup || null;
    if (offGroup) {
      const items = [
        ...((offGroup.conditions || []).map(c => ({ kind: 'condition', ref: c }))),
        ...((offGroup.groups || []).map(g => ({ kind: 'group', ref: g }))),
      ];
      offResults = items.map((item, idx) => {
        const met = item.kind === 'group'
          ? !!custom.evalLogicGroup(ctx, item.ref)
          : !!custom.evalCondAny(item.ref, ctx);
        return {
          met,
          label: item.kind === 'group'
            ? `off group ${idx + 1} (${String(item.ref?.type || item.ref?.logic || item.ref?.operator || 'nested').toLowerCase()})`
            : conditionLabel(item.ref, ctx),
        };
      });
      offAllMet = !!custom.evalLogicGroup(ctx, offGroup);
    } else {
      const off = evaluateConditionSet(rule?.hysteresis?.off_conditions || [], rule?.hysteresis?.off_logic || 'AND', ctx);
      offResults = off.condResults;
      offAllMet = off.allMet;
    }
  }

  const configuredActions = (rule?.actions || []).map(a => actionPreview(a, rule, ctx));
  const wouldExecute = enabled && allMet;

  return {
    id: rule?.id ?? null,
    name: rule?.name || '(unnamed)',
    enabled,
    mode: rule?.mode || 'stateful',
    allMet,
    wouldExecute,
    condResults,
    offResults,
    offAllMet,
    actionsPreview: wouldExecute ? configuredActions : [],
    configuredActions,
  };
}

function evaluateRules({ ctx, rules = [], testValues = {}, siteInfo = null, testContext = {} }) {
  const testCtx = withTestContext(ctx, testValues, siteInfo, testContext);
  return (Array.isArray(rules) ? rules : []).map(rule => evaluateRule(rule, testCtx));
}

function collectAllIOValues(engine, { testValues = {} } = {}) {
  const rows = engine.db.prepare('SELECT * FROM io WHERE enabled = 1').all();
  const testMap = normalizeTestValues(testValues);
  const out = {};
  for (const io of rows) {
    const state = engine._getLatestState.get(io.device_id, io.key);
    const forced = engine.getActiveIOOverride?.(io.id);
    const liveValue = state?.value ?? null;
    const hasTest = testMap.has(io.id);
    const effective = hasTest ? testMap.get(io.id) : (forced?.active ? forced.value : liveValue);
    out[io.id] = {
      name: io.name,
      value: liveValue,
      live_value: liveValue,
      effective_value: effective,
      key: `${io.device_id}/${io.key}`,
      type: io.type,
      unit: io.unit || null,
      forced: !!(forced && forced.active),
      forced_value: forced?.active ? forced.value : null,
      source: hasTest ? 'test' : (forced?.active ? 'forced' : 'live'),
      test_value: hasTest ? testMap.get(io.id) : null,
    };
  }
  return out;
}

function summarizeTestContext(siteInfo = null) {
  const parts = getSiteParts(siteInfo || null);
  return {
    clock: `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`,
    weekday: parts.weekday,
  };
}

module.exports = {
  withTestContext,
  evaluateRules,
  collectAllIOValues,
  summarizeTestContext,
  evalConditions: custom.evalConditions,
  evalLogicGroup: custom.evalLogicGroup,
  evalCondAny: custom.evalCondAny,
};
