'use strict';
// src/esphome/device_probe.js — READ-ONLY helpers for the ESPHome page.
// 1. Ask esptool (inside our venv) which chip is on a serial port: chip, MAC, flash size.
// 2. Ask the installed ESPHome package for its board list (ESP32 + ESP8266).
// Nothing here writes to a device, a YAML file or the database.

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { listPorts } = require('./helpers');

const DEFAULT_PROBE_TIMEOUT_MS = 12000;
const DEFAULT_BOARDS_TIMEOUT_MS = 20000;
const BOARDS_CACHE_TTL_MS = 60 * 60 * 1000;

function venvPython(dataDir) {
  if (!dataDir) return null;
  const isWin = process.platform === 'win32';
  const candidate = isWin
    ? path.join(dataDir, 'esphome_venv', 'Scripts', 'python.exe')
    : path.join(dataDir, 'esphome_venv', 'bin', 'python');
  return fs.existsSync(candidate) ? candidate : null;
}

// Runs a command with a hard timeout and stdin closed. Never throws.
function runProcess(command, args, { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child = null;
    let timer = null;

    const finish = (code, extra = {}) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut: false, ...extra });
    };

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child && child.kill(); } catch (_) {}
      resolve({ code: null, stdout, stderr, timedOut: true });
    }, timeoutMs);

    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      if (timer) clearTimeout(timer);
      return resolve({ code: null, stdout: '', stderr: String(err?.message || err), timedOut: false, spawnError: true });
    }

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (err) => {
      stderr += String(err?.message || err);
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

// Parses `esptool ... flash_id` output. Pure.
function parseEsptoolOutput(text) {
  const out = String(text || '');
  const chipMatch = out.match(/^Chip is\s+(.+)$/im) || out.match(/^Detecting chip type\.\.\.\s*(.+)$/im);
  const macMatch = out.match(/MAC:\s*([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i);
  const flashMatch = out.match(/(?:Detected flash size|Flash size):\s*([0-9.]+\s*[KMG]B)/i);

  const chipRaw = chipMatch ? chipMatch[1].trim() : null;
  // "ESP32-D0WD-V3 (revision v3.1)" -> "ESP32-D0WD-V3"
  const chip = chipRaw ? chipRaw.replace(/\s*\(revision[^)]*\)\s*$/i, '').trim() : null;

  let family = null;
  if (chip) {
    if (/esp8266/i.test(chip)) family = 'esp8266';
    else if (/esp32/i.test(chip)) family = 'esp32';
  }

  return {
    chip,
    family,
    mac: macMatch ? macMatch[1].toLowerCase() : null,
    flashSize: flashMatch ? flashMatch[1].replace(/\s+/g, '') : null,
  };
}

async function probePort(port, { dataDir, pythonPath, timeoutMs, run = runProcess, knownPorts } = {}) {
  const portStr = String(port || '').trim();
  if (!portStr) return { ok: false, port: portStr, error: 'invalid_port' };

  // Only probe ports the OS actually reports: the value is passed to a child process.
  const known = Array.isArray(knownPorts) ? knownPorts : listPorts();
  if (!known.includes(portStr)) return { ok: false, port: portStr, error: 'unknown_port' };

  const python = pythonPath || venvPython(dataDir);
  if (!python) return { ok: false, port: portStr, error: 'esphome_not_installed' };

  const res = await run(python, ['-m', 'esptool', '--port', portStr, 'flash_id'], {
    timeoutMs: timeoutMs || DEFAULT_PROBE_TIMEOUT_MS,
  });
  const parsed = parseEsptoolOutput(`${res.stdout || ''}\n${res.stderr || ''}`);

  if (res.timedOut) return { ok: false, port: portStr, error: 'timeout', ...parsed };
  if (res.code !== 0) {
    return { ok: false, port: portStr, error: 'probe_failed', exitCode: res.code, detail: String(res.stderr || '').slice(-500), ...parsed };
  }
  return { ok: true, port: portStr, ...parsed };
}

async function probePorts({ dataDir, ports, pythonPath, timeoutMs, run } = {}) {
  const known = listPorts();
  const requested = Array.isArray(ports) && ports.length ? ports : known;
  const list = requested.slice(0, 8);
  const results = [];
  // Sequential: two esptool processes must not fight over the same serial ports.
  for (const port of list) {
    results.push(await probePort(port, { dataDir, pythonPath, timeoutMs, run, knownPorts: known }));
  }
  return { ok: true, ports: results };
}

const BOARD_LIST_SCRIPT = [
  'import json',
  'out = {}',
  'try:',
  '    from esphome.components.esp32 import boards as esp32_boards',
  '    out["esp32"] = esp32_boards.BOARDS',
  'except Exception as exc:',
  '    out["esp32_error"] = str(exc)',
  'try:',
  '    from esphome.components.esp8266 import boards as esp8266_boards',
  '    out["esp8266"] = esp8266_boards.BOARDS',
  'except Exception as exc:',
  '    out["esp8266_error"] = str(exc)',
  'print(json.dumps(out))',
].join('\n');

// Normalises the ESPHome board dictionaries into a flat, sorted list. Pure.
function normalizeBoardsPayload(raw) {
  const payload = raw && typeof raw === 'object' ? raw : {};
  const result = { esp32: [], esp8266: [], errors: [] };

  for (const platform of ['esp32', 'esp8266']) {
    const errorKey = `${platform}_error`;
    if (payload[errorKey]) result.errors.push(`${platform}: ${payload[errorKey]}`);
    const dict = payload[platform];
    if (!dict || typeof dict !== 'object') continue;
    for (const [id, def] of Object.entries(dict)) {
      if (!id) continue;
      const name = typeof def === 'string'
        ? def
        : (def && typeof def === 'object' && def.name) ? String(def.name) : id;
      result[platform].push({
        id,
        name,
        platform,
        variant: (def && typeof def === 'object' && def.variant) ? String(def.variant) : null,
      });
    }
    result[platform].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  result.count = result.esp32.length + result.esp8266.length;
  return result;
}

let boardsCache = null;
let boardsCacheAt = 0;

async function listEspHomeBoards({ dataDir, pythonPath, timeoutMs, run = runProcess, now = Date.now() } = {}) {
  if (boardsCache && now - boardsCacheAt < BOARDS_CACHE_TTL_MS) return boardsCache;

  const python = pythonPath || venvPython(dataDir);
  if (!python) return { ok: false, error: 'esphome_not_installed' };

  const res = await run(python, ['-c', BOARD_LIST_SCRIPT], {
    timeoutMs: timeoutMs || DEFAULT_BOARDS_TIMEOUT_MS,
  });
  if (res.timedOut) return { ok: false, error: 'timeout' };
  if (res.code !== 0) {
    return { ok: false, error: 'board_list_failed', detail: String(res.stderr || '').slice(-500) };
  }

  let raw;
  try {
    const text = String(res.stdout || '').trim();
    raw = JSON.parse(text.split('\n').filter(Boolean).pop());
  } catch (_) {
    return { ok: false, error: 'board_list_invalid' };
  }

  const boards = { ok: true, ...normalizeBoardsPayload(raw), source: 'esphome' };
  if (boards.count > 0) {
    boardsCache = boards;
    boardsCacheAt = now;
  }
  return boards;
}

function resetBoardsCache() {
  boardsCache = null;
  boardsCacheAt = 0;
}

module.exports = {
  venvPython,
  runProcess,
  parseEsptoolOutput,
  probePort,
  probePorts,
  normalizeBoardsPayload,
  listEspHomeBoards,
  resetBoardsCache,
  BOARD_LIST_SCRIPT,
};
