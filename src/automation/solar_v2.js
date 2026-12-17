// src/automation/solar_v2.js
// Modular solar automation:
// - Pump mode: basic on/off OR inverter (RUN + speed reference) based on profile
// - Optional: Electric heater & backup heat source with hysteresis + min on/off timers + lockouts

const { getOrCreate } = require("../core/runtime");
const { MinOnOff } = require("../core/control/min_on_off");
const { hystHighOn, hystLowOn } = require("../core/control/hysteresis");
const { clamp } = require("../core/control/clamp");
const { createVspdPumpController, updateVspdPump } = require("../core/control/vspd_pump_controller");

function makeSendFilter(instanceId) {
  // store last sent values per key to avoid spamming (esp. pump_speed)
  return getOrCreate(instanceId, "last_sent", () => ({ byKey: {} }));
}

function sendIfChanged(instanceId, send, key, value, reason, opts = {}) {
  const { deadband = 0, ...meta } = opts || {};
  const s = makeSendFilter(instanceId);
  const prev = s.byKey[key];

  // deadband for numbers
  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  if (isNum(value) && isNum(prev)) {
    if (Math.abs(value - prev) < deadband) return;
  } else {
    if (String(prev) === String(value)) return;
  }

  s.byKey[key] = value;
  send(key, value, reason, meta);
}

function boolSetting(ctx, key, def = 0) {
  return (ctx.setting(key, def) || 0) >= 0.5;
}

function numSetting(ctx, key, def) {
  const raw = ctx.setting(key, def);
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
}

function collectSolarWarnings(cfg) {
  const warnings = [];
  if (cfg.dtOff >= cfg.dtOn) warnings.push("dT OFF should be lower than dT ON.");
  if (cfg.minSpeed > cfg.maxSpeed) warnings.push("Min pump speed is higher than max pump speed.");
  if (cfg.kickstartPct < cfg.minSpeed) warnings.push("Kickstart speed is below min pump speed.");
  if (cfg.kickstartPct > cfg.maxSpeed) warnings.push("Kickstart speed is above max pump speed.");
  if (cfg.manualSpeed < 0 || cfg.manualSpeed > 100) warnings.push("Manual speed should stay within 0..100%.");
  if (cfg.heaterEnabled && cfg.heaterOnBelow >= cfg.heaterOffAbove) warnings.push("Heater OFF threshold should be above heater ON threshold.");
  if (cfg.backupEnabled && cfg.backupOnBelow >= cfg.backupOffAbove) warnings.push("Backup OFF threshold should be above backup ON threshold.");
  return warnings;
}

function solarActionMeta(key, value) {
  const v = String(value).toUpperCase();
  if (key === 'pump') return { action: v === 'ON' ? 'Solar_Pump_Calling_ON' : 'Solar_Pump_Calling_OFF' };
  if (key === 'heater') return { action: v === 'ON' ? 'Heater_Calling_DHW_ON' : 'Heater_Calling_DHW_OFF' };
  if (key === 'backup') return { action: v === 'ON' ? 'Backup_Calling_DHW_ON' : 'Backup_Calling_DHW_OFF' };
  return {};
}

function solarEngineHandler(ctx, send) {
  const instId = ctx.instance.id;
  const now = Date.now();

  const isTestMode = ctx.settingStr('test_mode', '0') === '1';

  const rawProfile  = ctx.settingStr("profile", "basic");
  const profile = (rawProfile === "inverter_dt" || rawProfile === "basic") ? rawProfile : "basic";

  const tempSolar  = ctx.value("temp_solar");
  const tempBoiler = ctx.value("temp_boiler");
  if (tempSolar === null || tempBoiler === null) return;

  const dtOn      = Math.max(0.1, numSetting(ctx, "dt_on", 8));
  const dtOffRaw  = Math.max(0, numSetting(ctx, "dt_off", 3));
  const dtOff     = Math.min(dtOffRaw, Math.max(0, dtOn - 0.1));
  const maxBoiler = numSetting(ctx, "max_boiler_temp", 85);
  const minSolar  = numSetting(ctx, "min_solar_temp", 40);

  const diff = tempSolar - tempBoiler;

  const manualOverride = boolSetting(ctx, "manual_override", 0);
  const manualSpeed = clamp(numSetting(ctx, "manual_speed", 50), 0, 100);
  const heaterEnabled = boolSetting(ctx, "heater_enable", 0);
  const backupEnabled = boolSetting(ctx, "backup_enable", 0);

  const heaterOnBelow = numSetting(ctx, "heater_on_below", 40);
  const heaterOffAbove = numSetting(ctx, "heater_off_above", 45);
  const backupOnBelow = numSetting(ctx, "backup_on_below", 42);
  const backupOffAbove = numSetting(ctx, "backup_off_above", 47);

  const dryRunSummary = ctx.testLogSummary ? ctx.testLogSummary(20) : { count: 0, recent: [] };

  const validationWarnings = collectSolarWarnings({
    dtOn, dtOff, minSpeed: clamp(numSetting(ctx, "min_speed", 25), 0, 100),
    maxSpeed: clamp(numSetting(ctx, "max_speed", 100), 0, 100),
    kickstartPct: clamp(numSetting(ctx, "kickstart_pct", 40), 0, 100),
    manualSpeed, heaterEnabled, backupEnabled,
    heaterOnBelow, heaterOffAbove, backupOnBelow, backupOffAbove,
  });

  // Global safety: boiler overheat => force everything OFF
  const overheat = tempBoiler >= maxBoiler;

  // ── Anti-Freeze Protection ────────────────────────────────────────────
  const antiFreezeEnable = boolSetting(ctx, "anti_freeze_enable", 0);
  const antiFreezeTemp   = numSetting(ctx, "anti_freeze_temp", 4);
  const antiFreezeRunS   = clamp(numSetting(ctx, "anti_freeze_run_s", 30), 5, 3600);

  const afState = getOrCreate(instId, "anti_freeze", () => ({ active: false, startTs: null }));
  let antiFreezeActive = false;

  if (antiFreezeEnable && !overheat && tempSolar !== null) {
    if (afState.active) {
      if (now - afState.startTs >= antiFreezeRunS * 1000) {
        afState.active  = false;
        afState.startTs = null;
      } else {
        antiFreezeActive = true;
      }
    } else if (tempSolar < antiFreezeTemp) {
      afState.active  = true;
      afState.startTs = now;
      antiFreezeActive = true;
    }
  }

  // ── Pump control ─────────────────────────────────────────────────────
  let pumpRun = ctx.isOn("pump");
  let pumpSpeed = null; // 0..100 when inverter profile and mapping exists
  let pumpReason = null;

  const hasPump = !!ctx.io("pump");

  if (hasPump) {
    if (antiFreezeActive) {
      // Anti-freeze: force pump ON briefly, skip normal dT control
      pumpRun    = true;
      pumpReason = `DHW anti-freeze: solar ${tempSolar}°C < ${antiFreezeTemp}°C — running solar pump briefly`;
      sendIfChanged(instId, send, "pump", "ON", pumpReason, solarActionMeta('pump', 'ON'));
      if (ctx.io("pump_speed")) sendIfChanged(instId, send, "pump_speed", 25, "Anti-freeze: low speed", { deadband: 2 });
    } else if (profile === "inverter_dt" && ctx.io("pump_speed")) {
      const ctrl = getOrCreate(instId, "vspd_pump", createVspdPumpController);

      const cfg = {
        dtOn,
        dtOff,
        dtTarget:     ctx.setting("dt_target", 10),
        minSpeed:     clamp(ctx.setting("min_speed", 25), 0, 100),
        maxSpeed:     clamp(ctx.setting("max_speed", 100), 0, 100),
        startDelayS:  clamp(ctx.setting("start_delay_s", 3), 0, 30),
        stopDelayS:   clamp(ctx.setting("stop_delay_s", 3), 0, 30),
        rampUpPctS:   clamp(ctx.setting("ramp_up_pct_s", 6), 0.1, 100),
        rampDownPctS: clamp(ctx.setting("ramp_down_pct_s", 10), 0.1, 100),
        emaAlpha:     clamp(ctx.setting("ema_alpha", 0.25), 0, 1),
        usePI:        boolSetting(ctx, "use_pi", 0),
        kp:           ctx.setting("kp", 3.0),
        ki:           ctx.setting("ki", 0.15),
        mapGain:      ctx.setting("map_gain", 6),
        minSolarTemp: minSolar,
        maxTankTemp:  maxBoiler, // re-use safety limit
		kickstartS:   clamp(ctx.setting("kickstart_s",   2),  0, 300),
		kickstartPct: clamp(ctx.setting("kickstart_pct", 40), 0, 100),
		antiCycleS:   clamp(ctx.setting("anti_cycle_s", 60),  0, 3600),
      };
	  
	 
      // Manual speed override only affects speed reference, not run permissives.
  
      const out = updateVspdPump(ctrl, now, {
        tempSolar,
        tempBoiler,
        minSolarTemp: cfg.minSolarTemp,
        maxTankTemp:  cfg.maxTankTemp,
        fault: false,
      }, cfg);
	  
	  // Apply manual override on speed (if active & pump is running)
		if (manualOverride && out.run && manualSpeed !== null) {
		  pumpSpeed  = Math.round(manualSpeed);
		  pumpReason = `Manual override: ${pumpSpeed}%`;
		}
	  
      const forcePumpOn = boolSetting(ctx, "force_pump_on", 0);
      if (forcePumpOn && !overheat) {
        pumpRun    = true;
        pumpSpeed  = manualOverride ? Math.round(manualSpeed) : Math.round(out.speedPct || 50);
        pumpReason = manualOverride ? `Force ON (manual speed ${Math.round(manualSpeed)}%)` : "Force ON";
      } else {
        pumpRun = !overheat && out.run;
        pumpSpeed = pumpRun
          ? (manualOverride ? Math.round(manualSpeed) : Math.round(out.speedPct))
          : 0;
      }

      pumpReason = (forcePumpOn && !overheat) ? pumpReason : overheat
        ? `Safety: boiler ${tempBoiler}°C >= max ${maxBoiler}°C`
        : (out.reason === "START" ? `Pump start (dT=${diff.toFixed(1)}°C)` :
           out.reason === "RUN"   ? `Pump running (dT=${diff.toFixed(1)}°C → target dT ${cfg.dtTarget}°C)` :
           out.reason === "STOP"  ? `Pump stop (dT=${diff.toFixed(1)}°C)` :
           out.reason === "OFF"   ? `Pump off (dT=${diff.toFixed(1)}°C)` :
           `Pump ${out.state}`);

      sendIfChanged(instId, send, "pump", pumpRun ? "ON" : "OFF", pumpReason, solarActionMeta('pump', pumpRun ? 'ON' : 'OFF'));
      // speed: deadband to avoid spamming
      sendIfChanged(instId, send, "pump_speed", pumpSpeed, `Pump speed ${pumpSpeed}%`, { deadband: 2 });
    } else {
      // Basic on/off (legacy)
      const isOn = ctx.isOn("pump");

      // Optional min on/off times
      const minOnS  = clamp(ctx.setting("pump_min_on_s",  0), 0, 3600);
      const minOffS = clamp(ctx.setting("pump_min_off_s", 0), 0, 3600);
      const timer = getOrCreate(instId, "pump_timer", () => new MinOnOff({ minOnMs: minOnS*1000, minOffMs: minOffS*1000 }));
      timer.state = isOn; // sync

      // Force pump ON (bypass dT logic) — safety: overheat still wins
      const forcePumpOnBasic = boolSetting(ctx, "force_pump_on", 0);
      if (forcePumpOnBasic && !overheat) {
        sendIfChanged(instId, send, "pump", "ON", "Force ON (manual)", solarActionMeta('pump', 'ON'));
        if (ctx.io("pump_speed")) sendIfChanged(instId, send, "pump_speed", 100, "Force ON speed", { deadband: 2 });
        pumpRun = true;
      } else {
        let desired = isOn;

        if (overheat) {
          desired = false;
          pumpReason = `DHW safety cutoff: boiler ${tempBoiler}°C >= max ${maxBoiler}°C`;
        } else if (isOn && tempSolar < minSolar) {
          desired = false;
          pumpReason = `Solar too cold: ${tempSolar}°C < min ${minSolar}°C`;
        } else if (!isOn && diff >= dtOn && tempSolar >= minSolar) {
          desired = true;
          pumpReason = `DHW solar harvest start: dT=${diff.toFixed(1)}°C >= ${dtOn}°C (ON threshold)`;
        } else if (isOn && diff <= dtOff) {
          desired = false;
          pumpReason = `DHW solar harvest stop: dT=${diff.toFixed(1)}°C <= ${dtOff}°C (OFF threshold)`;
        }

        const allowed = timer.update(now, desired);
        if (allowed !== isOn) {
          sendIfChanged(instId, send, "pump", allowed ? "ON" : "OFF", pumpReason || (allowed ? "Pump ON" : "Pump OFF"), solarActionMeta('pump', allowed ? 'ON' : 'OFF'));
        }
        // If speed output is mapped but profile is basic, keep 100% when ON, 0% when OFF (optional)
        if (ctx.io("pump_speed")) {
          const sp = allowed ? 100 : 0;
          sendIfChanged(instId, send, "pump_speed", sp, `Pump speed ${sp}%`, { deadband: 2 });
        }
        pumpRun = allowed;
      }
      } // end force_pump_on
  }


  // ── Aux Heater (electric resistance) ─────────────────────────────────
  const hasHeater = !!ctx.io("heater");

  let heaterOn = hasHeater ? ctx.isOn("heater") : false;

  if (hasHeater) {
    if (!heaterEnabled || overheat) {
      // force off
      if (heaterOn) sendIfChanged(instId, send, "heater", "OFF",
        overheat ? `DHW safety cutoff: boiler ${tempBoiler}°C >= max ${maxBoiler}°C` : "DHW heater disabled", solarActionMeta('heater', 'OFF'));
      heaterOn = false;
    } else {
      const lockPump   = boolSetting(ctx, "heater_lockout_when_pump_on", 1);
      const lockBackup = boolSetting(ctx, "heater_lockout_when_backup_on", 1);

      const onBelow  = heaterOnBelow;
      const offAbove = heaterOffAbove;

      const minOnS  = clamp(ctx.setting("heater_min_on_s",  300), 0, 36000);
      const minOffS = clamp(ctx.setting("heater_min_off_s", 300), 0, 36000);

      const timer = getOrCreate(instId, "heater_timer",
        () => new MinOnOff({ minOnMs: minOnS*1000, minOffMs: minOffS*1000 }));
      timer.state = heaterOn;

      // hysteresis on boiler temp (heating)
      let desired = hystLowOn(heaterOn, tempBoiler, onBelow, offAbove);

      // lockouts
      const pumpIsOnNow = pumpRun || ctx.isOn("pump");
      const backupIsOn  = ctx.io("backup") ? ctx.isOn("backup") : false;

      if (lockPump && pumpIsOnNow) desired = false;
      if (lockBackup && backupIsOn) desired = false;

      const allowed = timer.update(now, desired);

      if (allowed !== heaterOn) {
        const why = !allowed
          ? (lockPump && pumpIsOnNow ? "DHW heater lockout: solar pump running" :
             lockBackup && backupIsOn ? "DHW heater lockout: backup heat running" :
             `DHW satisfied: boiler ${tempBoiler.toFixed(1)}°C >= ${offAbove.toFixed(1)}°C`)
          : `DHW support: boiler ${tempBoiler.toFixed(1)}°C <= ${onBelow.toFixed(1)}°C`;
        sendIfChanged(instId, send, "heater", allowed ? "ON" : "OFF", why, solarActionMeta('heater', allowed ? 'ON' : 'OFF'));
      }
      heaterOn = allowed;
    }
  }

  // ── Backup heat source (boiler / heat pump enable) ───────────────────
  const hasBackup = !!ctx.io("backup");
  let backupOn = hasBackup ? ctx.isOn("backup") : false;

  // ── Legionella Protection Cycle ───────────────────────────────────────
  const legEnable       = boolSetting(ctx, "legionella_enable", 0);
  const legTemp         = numSetting(ctx, "legionella_temp", 60);
  const legIntervalDays = numSetting(ctx, "legionella_days", numSetting(ctx, "legionella_interval_days", 7));
  const legMaxDays      = numSetting(ctx, "legionella_max_days", 3);
  const backupLegionellaEnable = boolSetting(ctx, "backup_legionella_enable", 0);

  const legState = getOrCreate(instId, "legionella", () => ({
    lastAboveTempTs: null,
    lastCycleTs:     null,
    active:          false,
  }));
  let legionellaCycleActive = false;
  const legionellaHeaterEligible = legEnable && hasHeater && heaterEnabled;
  const legionellaBackupEligible = legEnable && hasBackup && backupEnabled && backupLegionellaEnable;

  if ((legionellaHeaterEligible || legionellaBackupEligible) && !overheat) {
    if (tempBoiler >= legTemp) legState.lastAboveTempTs = now;

    const daysSinceAbove = legState.lastAboveTempTs !== null
      ? (now - legState.lastAboveTempTs) / 86400000 : Infinity;
    const daysSinceCycle = legState.lastCycleTs !== null
      ? (now - legState.lastCycleTs) / 86400000 : Infinity;

    const needsCycle = daysSinceCycle >= legIntervalDays || daysSinceAbove >= legMaxDays;

    if (!legState.active && needsCycle && tempBoiler < legTemp) {
      legState.active = true;
    }

    if (legState.active) {
      legionellaCycleActive = true;
      if (tempBoiler >= legTemp) {
        legState.active          = false;
        legState.lastCycleTs     = now;
        legState.lastAboveTempTs = now;
        legionellaCycleActive    = false;
        if (legionellaHeaterEligible) {
          heaterOn = false;
          sendIfChanged(instId, send, "heater", "OFF",
            `DHW legionella complete: boiler reached ${tempBoiler.toFixed(1)}°C`, solarActionMeta('heater', 'OFF'));
        }
        if (legionellaBackupEligible) {
          backupOn = false;
          sendIfChanged(instId, send, "backup", "OFF",
            `DHW legionella complete: boiler reached ${tempBoiler.toFixed(1)}°C`, solarActionMeta('backup', 'OFF'));
        }
      } else {
        if (legionellaHeaterEligible) {
          heaterOn = true;
          sendIfChanged(instId, send, "heater", "ON",
            `DHW legionella cycle active: boiler ${tempBoiler.toFixed(1)}°C < ${legTemp.toFixed(1)}°C`, solarActionMeta('heater', 'ON'));
        }
        if (legionellaBackupEligible) {
          backupOn = true;
          sendIfChanged(instId, send, "backup", "ON",
            `DHW legionella assist active: boiler ${tempBoiler.toFixed(1)}°C < ${legTemp.toFixed(1)}°C`, solarActionMeta('backup', 'ON'));
        }
      }
    }
  } else {
    if (legState.active) legState.active = false;
  }

  if (hasBackup) {
    if (!backupEnabled || overheat) {
      if (backupOn) sendIfChanged(instId, send, "backup", "OFF",
        overheat ? `DHW safety cutoff: boiler ${tempBoiler}°C >= max ${maxBoiler}°C` : "DHW backup disabled", solarActionMeta('backup', 'OFF'));
      backupOn = false;
    } else {
      const lockPump   = boolSetting(ctx, "backup_lockout_when_pump_on", 1);
      const lockHeater = boolSetting(ctx, "backup_lockout_when_heater_on", 1);

      const onBelow  = backupOnBelow;
      const offAbove = backupOffAbove;

      const minOnS  = clamp(ctx.setting("backup_min_on_s",  300), 0, 36000);
      const minOffS = clamp(ctx.setting("backup_min_off_s", 600), 0, 36000);

      const timer = getOrCreate(instId, "backup_timer",
        () => new MinOnOff({ minOnMs: minOnS*1000, minOffMs: minOffS*1000 }));
      timer.state = backupOn;

      let desired = hystLowOn(backupOn, tempBoiler, onBelow, offAbove);

      const pumpIsOnNow = pumpRun || ctx.isOn("pump");
      if (lockPump && pumpIsOnNow) desired = false;
      if (lockHeater && heaterOn) desired = false;

      const allowed = timer.update(now, desired);

      if (allowed !== backupOn) {
        const why = !allowed
          ? (lockPump && pumpIsOnNow ? "DHW backup lockout: solar pump running" :
             lockHeater && heaterOn ? "DHW backup lockout: electric heater running" :
             `DHW satisfied: boiler ${tempBoiler.toFixed(1)}°C >= ${offAbove.toFixed(1)}°C`)
          : `DHW support: boiler ${tempBoiler.toFixed(1)}°C <= ${onBelow.toFixed(1)}°C`;
        sendIfChanged(instId, send, "backup", allowed ? "ON" : "OFF", why, solarActionMeta('backup', allowed ? 'ON' : 'OFF'));
      }

      backupOn = allowed;
    }
  }

  // Optional: If backup is ON and heater is locked out, ensure heater OFF immediately
  // Already handled via lockouts above.

  // ── Solar Stagnation Alert ────────────────────────────────────────────
  const stagnationTempThreshold = numSetting(ctx, "stagnation_temp", 90);
  const stagnationMinS          = clamp(numSetting(ctx, "stagnation_min_s", 600), 60, 86400);

  const stagState = getOrCreate(instId, "stagnation", () => ({ startTs: null }));
  let stagnationAlert = false;

  if (tempSolar !== null && tempSolar >= stagnationTempThreshold && !pumpRun) {
    if (stagState.startTs === null) stagState.startTs = now;
    stagnationAlert = (now - stagState.startTs) >= stagnationMinS * 1000;
  } else {
    stagState.startTs = null;
  }

  const lockoutReason = overheat ? `Boiler overheat (${tempBoiler}°C >= ${maxBoiler}°C)` : null;
  const status = overheat ? "safety_lockout"
    : legionellaCycleActive ? "legionella_cycle"
    : antiFreezeActive ? "anti_freeze"
    : pumpRun ? "harvesting"
    : heaterOn ? "heater_active"
    : backupOn ? "backup_active"
    : stagnationAlert ? "stagnation_alert"
    : "idle";

  ctx.broadcastState?.({
    status,
    profile,
    diff: Number.isFinite(diff) ? Number(diff.toFixed(2)) : null,
    temp_solar: tempSolar,
    temp_boiler: tempBoiler,
    overheat,
    max_boiler_temp: maxBoiler,
    min_solar_temp: minSolar,
    pump_run: !!pumpRun,
    pump_speed: pumpSpeed,
    pump_reason: pumpReason,
    manual_override: manualOverride,
    manual_speed: manualOverride ? manualSpeed : null,
    force_pump_on: boolSetting(ctx, "force_pump_on", 0),
    heater_enabled: heaterEnabled,
    heater_on: !!heaterOn,
    backup_enabled: backupEnabled,
    backup_on: !!backupOn,
    lockout_reason: lockoutReason,
    anti_freeze_active: antiFreezeActive,
    legionella_cycle_active: legionellaCycleActive,
    stagnation_alert: stagnationAlert,
    validation_warnings: validationWarnings,
    test_mode: isTestMode,
    test_log_count: isTestMode ? dryRunSummary.count : 0,
    test_log_recent: isTestMode ? dryRunSummary.recent : [],
  });
}

module.exports = { solarEngineHandler };
