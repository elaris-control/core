// src/automation/load_shifter.js
// ⚡ Load Shifter — Peak demand management
//
// Monitors total power from a power meter.
// When total exceeds threshold, sheds non-critical loads in priority order.
// Supports: per-load min shed time, scheduled load protection,
//           soft shedding (grace delay before cut), grid signal integration,
//           smart restoration (per-load restore delay to avoid inrush).

'use strict';

// instId → { shed, loadShedTs, prevState, softPending, restorePending, lastReason }
const shedState = new Map();
const testModeLog = new Map(); // instId -> [{ts, io, value, reason}]

function boolishOn(v) {
  return v === 'ON' || v === '1' || v === 'true' || v === 1 || v === true;
}

function getState(instId) {
  if (!shedState.has(instId)) {
    shedState.set(instId, {
      shed:             new Set(),
      loadShedTs:       new Map(),   // key → ts of last shed
      prevState:        new Map(),
      softPending:      new Map(),   // key → ts entered soft-pending
      restorePending:   new Map(),   // key → ts restore was triggered
      lastReason:       null,
    });
  }
  return shedState.get(instId);
}

function loadRow(ctx, key, state) {
  const io = ctx.io(key);
  return {
    key,
    mapped:      !!io,
    label:       key.replace(/_/g, ' ').toUpperCase(),
    on:          !!(io && boolishOn(ctx.state(key))),
    shed:        state.shed.has(key),
    soft_pending: state.softPending.has(key),
    restore_pending: state.restorePending.has(key),
  };
}

function isProtected(ctx, idx, now, tz) {
  const start = parseInt(ctx.setting(`load_${idx}_protect_start_h`, -1));
  const end   = parseInt(ctx.setting(`load_${idx}_protect_end_h`,   -1));
  if (start < 0 || end < 0 || start === end) return false;
  const h = tz
    ? parseInt(new Date(now).toLocaleString('en-US', { timeZone: tz, hour: 'numeric', hour12: false }))
    : new Date(now).getHours();
  return start <= end ? (h >= start && h < end) : (h >= start || h < end); // handles midnight wrap
}

function loadShifterHandler(ctx, send, siteInfo) {
  const instId = ctx.instance.id;
  const now    = Date.now();
  const tz = siteInfo?.timezone || null;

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

  const state  = getState(instId);

  const threshold     = Number(ctx.setting('power_threshold',  8000));
  const restoreBelow  = Number(ctx.setting('restore_below',    6000));
  const minShedMs     = Number(ctx.setting('min_shed_time_s',    60)) * 1000;
  const softDelayMs   = Number(ctx.setting('soft_shed_delay_s',  10)) * 1000;
  const gridEnable    = ctx.setting('grid_signal_enable',     0);
  const gridThreshold = Number(ctx.setting('grid_signal_shed_above', 0));
  const loadKeys      = ['load_1', 'load_2', 'load_3', 'load_4'];

  const power = ctx.value('power_w');

  if (power === null) {
    ctx.broadcastState({
      status: 'no_data',
      power: null,
      threshold,
      restore_below: restoreBelow,
      shed_count: state.shed.size,
      load_states: loadKeys.map(k => loadRow(ctx, k, state)),
      last_reason: 'No power reading',
      test_mode: isTestMode,
      test_log_count: isTestMode ? (testModeLog.get(instId) || []).length : 0,
      test_log_recent: isTestMode ? (testModeLog.get(instId) || []).slice(-20) : [],
    });
    return;
  }

  // Grid signal — optional override trigger
  const gridSignal = gridEnable && ctx.io('grid_signal') ? ctx.value('grid_signal') : null;
  const gridTriggered = gridEnable && gridSignal !== null && Number(gridSignal) > gridThreshold;

  const overThreshold = power >= threshold || gridTriggered;

  // ── Smart restoration — check pending restores first ─────────────────────
  for (const [key, restoreTs] of [...state.restorePending.entries()]) {
    const idx = parseInt(key.split('_')[1]);
    const restoreDelayMs = Number(ctx.setting(`restore_delay_s_${idx}`, 0)) * 1000;
    if (now - restoreTs >= restoreDelayMs) {
      state.restorePending.delete(key);
      if (ctx.io(key)) {
        send(key, 'ON', `Smart restore: ${key} ON after ${Math.round(restoreDelayMs / 1000)}s delay`);
        state.lastReason = `Restored ${key} (delayed)`;
      }
    }
  }

  // ── Soft-pending grace: check if soft delay elapsed → cut now ────────────
  if (overThreshold) {
    for (const [key, softTs] of [...state.softPending.entries()]) {
      if (!state.shed.has(key) && now - softTs >= softDelayMs) {
        state.shed.add(key);
        state.loadShedTs.set(key, now);
        state.softPending.delete(key);
        send(key, 'OFF', `Soft shed: grace expired — cutting ${key}`);
        state.lastReason = `Soft shed: ${key} cut after ${Math.round(softDelayMs / 1000)}s grace`;
        break;
      }
    }
  } else {
    // Power dropped — reprieve any soft-pending loads
    if (state.softPending.size > 0) {
      state.softPending.clear();
      state.lastReason = 'Power recovered — soft shed cancelled';
    }
  }

  // ── Over threshold: shed next available load ──────────────────────────────
  if (overThreshold) {
    const mappedLoads = loadKeys.filter(k => ctx.io(k)).reverse(); // low priority first
    for (const key of mappedLoads) {
      if (state.shed.has(key) || state.softPending.has(key)) continue;
      if (!ctx.isOn(key)) continue;

      const idx = parseInt(key.split('_')[1]);

      // Skip protected loads
      if (isProtected(ctx, idx, now, tz)) {
        state.lastReason = `${key} is schedule-protected — skipping`;
        continue;
      }

      const isSoft = ctx.setting(`load_${idx}_soft`, 0) == 1;

      if (isSoft) {
        // Grace period — mark as soft-pending, don't cut yet
        state.softPending.set(key, now);
        state.prevState.set(key, 'ON');
        state.lastReason = `Power ${Math.round(power)}W — soft shed warning on ${key} (${Math.round(softDelayMs / 1000)}s grace)`;
        ctx.notify({
          title: '⚡ Load Shed Warning',
          body: `${key} will be cut in ${Math.round(softDelayMs / 1000)}s — power ${Math.round(power)}W >= ${threshold}W`,
          level: 'warning',
          tag: `ls_soft_${instId}_${key}`,
          cooldown_s: 120,
        });
      } else {
        // Hard shed immediately
        state.prevState.set(key, 'ON');
        state.shed.add(key);
        state.loadShedTs.set(key, now);
        send(key, 'OFF', `Load shed: power ${Math.round(power)}W >= ${threshold}W — ${key} OFF`);
        state.lastReason = `Power ${Math.round(power)}W — shed ${key}`;
        ctx.notify({
          title: '⚡ Load Shed',
          body: `${key} shed — power ${Math.round(power)}W exceeded ${threshold}W threshold.`,
          level: 'info',
          tag: `ls_shed_${instId}_${key}`,
          cooldown_s: 300,
        });
      }
      break; // one load per tick
    }

    if (!state.lastReason) {
      state.lastReason = state.shed.size
        ? `Above threshold — loads shed`
        : `Above threshold but no loads available to shed`;
    }
  }

  // ── Below restore threshold: restore loads in priority order ─────────────
  if (power < restoreBelow && state.shed.size > 0) {
    const toRestore = loadKeys.find(k => state.shed.has(k));
    if (toRestore) {
      const idx      = parseInt(toRestore.split('_')[1]);
      const shedTs   = state.loadShedTs.get(toRestore) || 0;
      const perLoadMinMs = Number(ctx.setting(`min_shed_time_s_${idx}`, -1));
      const effectiveMinMs = perLoadMinMs >= 0 ? perLoadMinMs * 1000 : minShedMs;

      if (now - shedTs >= effectiveMinMs) {
        const wasOn = state.prevState.get(toRestore) === 'ON';
        state.shed.delete(toRestore);
        state.prevState.delete(toRestore);
        state.loadShedTs.delete(toRestore);

        if (wasOn) {
          const restoreDelayMs = Number(ctx.setting(`restore_delay_s_${idx}`, 0)) * 1000;
          if (restoreDelayMs > 0) {
            state.restorePending.set(toRestore, now);
            state.lastReason = `Restoring ${toRestore} in ${Math.round(restoreDelayMs / 1000)}s (smart restore)`;
          } else {
            send(toRestore, 'ON', `Load restore: power ${Math.round(power)}W < ${restoreBelow}W — ${toRestore} ON`);
            state.lastReason = `Restored ${toRestore} — power ${Math.round(power)}W`;
          }
        }
      } else {
        const wait = Math.ceil((effectiveMinMs - (now - shedTs)) / 1000);
        state.lastReason = `Waiting ${wait}s before restoring ${toRestore}`;
      }
    }
  }

  if (!overThreshold && state.shed.size === 0 && state.softPending.size === 0) {
    const gridStr = gridTriggered ? ' [grid signal]' : '';
    state.lastReason = power < restoreBelow
      ? `Power normal${gridStr}`
      : `Monitoring ${Math.round(power)}W${gridStr}`;
  }

  const status = state.shed.size > 0       ? 'shed'
               : state.softPending.size > 0 ? 'soft_pending'
               : overThreshold              ? 'overload'
               : 'monitoring';

  ctx.broadcastState({
    status,
    power:           Math.round(power),
    threshold,
    restore_below:   restoreBelow,
    shed_count:      state.shed.size,
    shed_keys:       [...state.shed],
    soft_pending_keys: [...state.softPending.keys()],
    restore_pending_keys: [...state.restorePending.keys()],
    grid_signal:     gridSignal,
    grid_triggered:  !!gridTriggered,
    load_states:     loadKeys.map(k => loadRow(ctx, k, state)),
    last_reason:     state.lastReason || null,
    test_mode: isTestMode,
    test_log_count: isTestMode ? (testModeLog.get(instId) || []).length : 0,
    test_log_recent: isTestMode ? (testModeLog.get(instId) || []).slice(-20) : [],
  });
}


const LOAD_SHIFTER_MODULE = {
  id:          'load_shifter',
  name:        'Load Shifter',
  icon:        '⚡',
  description: 'Prevents fuse overload by automatically shedding non-critical loads when power exceeds threshold. Supports per-load protection schedules, soft shedding, grid signal integration and smart restoration.',
  color:       '#f59e0b',
  category:    'energy',

  inputs: [
    { key: 'power_w',     label: 'Power Meter (W)',          type: 'sensor', required: true,
      description: 'Real-time power reading in Watts from main meter or Energy Monitor.' },
    { key: 'load_1',      label: 'Load 1 (highest priority)', type: 'relay',  required: true,
      description: 'Most critical load — last to shed, first to restore.' },
    { key: 'load_2',      label: 'Load 2',                    type: 'relay',  required: false },
    { key: 'load_3',      label: 'Load 3',                    type: 'relay',  required: false },
    { key: 'load_4',      label: 'Load 4 (lowest priority)',  type: 'relay',  required: false,
      description: 'First to shed when power is too high.' },
    { key: 'grid_signal', label: 'Grid Signal (opt)',         type: 'sensor', required: false,
      description: 'Optional dynamic grid signal (frequency, price, or demand signal). Triggers shedding when above threshold.' },
  ],

  groups: [
    { id: 'basic',    label: '⚙️ Basic',               open: true,  requires: null },
    { id: 'load1',    label: '⚙️ Load 1 options',       open: false, requires: 'load_1' },
    { id: 'load2',    label: '⚙️ Load 2 options',       open: false, requires: 'load_2' },
    { id: 'load3',    label: '⚙️ Load 3 options',       open: false, requires: 'load_3' },
    { id: 'load4',    label: '⚙️ Load 4 options',       open: false, requires: 'load_4' },
    { id: 'soft',     label: '🌀 Soft Shedding',         open: false, requires: null },
    { id: 'grid',     label: '📡 Grid Signal',           open: false, requires: 'grid_signal' },
  ],

  setpoints: [
    { group: 'basic', key: 'power_threshold',   label: 'Shed above (W)',      type: 'number', unit: 'W', step: 100, default: 8000 },
    { group: 'basic', key: 'restore_below',     label: 'Restore below (W)',   type: 'number', unit: 'W', step: 100, default: 6000 },
    { group: 'basic', key: 'min_shed_time_s',   label: 'Min shed time (global)', type: 'number', unit: 's', step: 10, default: 60 },
    // Load 1
    { group: 'load1', key: 'min_shed_time_s_1', label: 'Min shed time',       type: 'number', unit: 's', step: 10, default: -1, description: '-1 = use global' },
    { group: 'load1', key: 'load_1_protect_start_h', label: 'Protect start',  type: 'number', unit: 'h', step: 1, default: -1, description: '-1 = disabled' },
    { group: 'load1', key: 'load_1_protect_end_h',   label: 'Protect end',    type: 'number', unit: 'h', step: 1, default: -1 },
    { group: 'load1', key: 'load_1_soft',        label: 'Soft shed',          type: 'select', options: ['0','1'], default: '0' },
    { group: 'load1', key: 'restore_delay_s_1',  label: 'Restore delay',      type: 'number', unit: 's', step: 5, default: 0 },
    // Load 2
    { group: 'load2', key: 'min_shed_time_s_2', label: 'Min shed time',       type: 'number', unit: 's', step: 10, default: -1 },
    { group: 'load2', key: 'load_2_protect_start_h', label: 'Protect start',  type: 'number', unit: 'h', step: 1, default: -1 },
    { group: 'load2', key: 'load_2_protect_end_h',   label: 'Protect end',    type: 'number', unit: 'h', step: 1, default: -1 },
    { group: 'load2', key: 'load_2_soft',        label: 'Soft shed',          type: 'select', options: ['0','1'], default: '0' },
    { group: 'load2', key: 'restore_delay_s_2',  label: 'Restore delay',      type: 'number', unit: 's', step: 5, default: 0 },
    // Load 3
    { group: 'load3', key: 'min_shed_time_s_3', label: 'Min shed time',       type: 'number', unit: 's', step: 10, default: -1 },
    { group: 'load3', key: 'load_3_protect_start_h', label: 'Protect start',  type: 'number', unit: 'h', step: 1, default: -1 },
    { group: 'load3', key: 'load_3_protect_end_h',   label: 'Protect end',    type: 'number', unit: 'h', step: 1, default: -1 },
    { group: 'load3', key: 'load_3_soft',        label: 'Soft shed',          type: 'select', options: ['0','1'], default: '0' },
    { group: 'load3', key: 'restore_delay_s_3',  label: 'Restore delay',      type: 'number', unit: 's', step: 5, default: 0 },
    // Load 4
    { group: 'load4', key: 'min_shed_time_s_4', label: 'Min shed time',       type: 'number', unit: 's', step: 10, default: -1 },
    { group: 'load4', key: 'load_4_protect_start_h', label: 'Protect start',  type: 'number', unit: 'h', step: 1, default: -1 },
    { group: 'load4', key: 'load_4_protect_end_h',   label: 'Protect end',    type: 'number', unit: 'h', step: 1, default: -1 },
    { group: 'load4', key: 'load_4_soft',        label: 'Soft shed',          type: 'select', options: ['0','1'], default: '0' },
    { group: 'load4', key: 'restore_delay_s_4',  label: 'Restore delay',      type: 'number', unit: 's', step: 5, default: 0 },
    // Soft shedding
    { group: 'soft',  key: 'soft_shed_delay_s',  label: 'Grace period',       type: 'number', unit: 's', step: 5, default: 10, description: 'Seconds a soft load gets before being cut.' },
    // Grid signal
    { group: 'grid',  key: 'grid_signal_enable',       label: 'Enable grid signal',  type: 'select', options: ['0','1'], default: '0' },
    { group: 'grid',  key: 'grid_signal_shed_above',   label: 'Shed when signal >',  type: 'number', step: 0.1, default: 0, description: 'Trigger shedding when grid_signal exceeds this value (e.g. high dynamic price or low frequency).' },
    { key: 'test_mode', label: 'Test mode (dry run)', type: 'select', options: ['0','1'], default: '0',
      description: 'When ON, no commands are sent to IOs. All actions are logged only.' },
  ],
};

module.exports = { loadShifterHandler, LOAD_SHIFTER_MODULE };
