'use strict';
// src/esphome/device_catalog.js — READ-ONLY list of ESPHome device configurations.
// Source: the ESPHome devices repository (github.com/esphome/devices.esphome.io),
// the same list behind https://devices.esphome.io. One GitHub tree request, cached
// in memory and on disk so the ESPHome page still works when the Pi is offline.

const fs = require('fs');
const path = require('path');

const CATALOG_REPO = 'esphome/devices.esphome.io';
const CATALOG_BRANCH = 'main';
const CATALOG_TREE_URL = `https://api.github.com/repos/${CATALOG_REPO}/git/trees/${CATALOG_BRANCH}?recursive=1`;
const CATALOG_PAGE_BASE = 'https://devices.esphome.io/devices';
const CATALOG_DEVICES_PREFIX = 'src/docs/devices/';
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;

// Pure: GitHub tree entries -> device list.
function parseDeviceTree(tree) {
  const entries = Array.isArray(tree) ? tree : [];
  const byDevice = new Map();

  for (const entry of entries) {
    const entryPath = String(entry?.path || '');
    if (!entryPath.startsWith(CATALOG_DEVICES_PREFIX)) continue;
    const rest = entryPath.slice(CATALOG_DEVICES_PREFIX.length);
    if (!rest) continue;
    const parts = rest.split('/');
    const name = parts[0];
    if (!name) continue;

    if (!byDevice.has(name)) {
      byDevice.set(name, { name, files: [] });
    }
    if (parts.length === 2 && entry?.type === 'blob') {
      byDevice.get(name).files.push(parts[1]);
    }
  }

  const devices = [];
  for (const device of byDevice.values()) {
    const yamlFile = device.files.find((f) => /\.ya?ml$/i.test(f)) || null;
    devices.push({
      name: device.name,
      title: device.name.replace(/[-_]+/g, ' ').trim(),
      yamlFile,
      hasIndex: device.files.some((f) => /^index\.md$/i.test(f)),
      pageUrl: `${CATALOG_PAGE_BASE}/${encodeURIComponent(device.name)}`,
      repoUrl: `https://github.com/${CATALOG_REPO}/tree/${CATALOG_BRANCH}/${CATALOG_DEVICES_PREFIX}${device.name}`,
    });
  }

  devices.sort((a, b) => a.title.localeCompare(b.title) || a.name.localeCompare(b.name));
  return devices;
}

function readDiskCache(cachePath) {
  if (!cachePath) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    if (!raw || !Array.isArray(raw.devices)) return null;
    return { devices: raw.devices, ts: Number(raw.ts) || 0 };
  } catch (_) {
    return null;
  }
}

function writeDiskCache(cachePath, devices, ts) {
  if (!cachePath) return;
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify({ ts, devices }), 'utf8');
  } catch (_) {}
}

let memoryCache = null; // { devices, ts }
let diskLoaded = false;

function resetCatalogCache() {
  memoryCache = null;
  diskLoaded = false;
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchImpl(url, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'elaris-core' },
      signal: controller ? controller.signal : undefined,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Returns ESPHome's device catalog.
 * @returns {Promise<{ok:true, devices:object[], count:number, source:string, stale?:boolean}
 *                  | {ok:false, error:string, detail?:string}>}
 */
async function listEspHomeDevices({
  dataDir,
  cachePath,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
  ttlMs = CATALOG_TTL_MS,
  timeoutMs = FETCH_TIMEOUT_MS,
} = {}) {
  const resolvedCachePath = cachePath !== undefined
    ? cachePath
    : (dataDir ? path.join(dataDir, 'esphome', 'device_catalog.json') : null);

  if (memoryCache && now - memoryCache.ts < ttlMs) {
    return {
      ok: true,
      devices: memoryCache.devices,
      count: memoryCache.devices.length,
      source: 'esphome-devices',
      cached: true,
    };
  }

  if (!diskLoaded) {
    diskLoaded = true;
    const disk = readDiskCache(resolvedCachePath);
    if (disk) memoryCache = disk;
  }

  if (typeof fetchImpl !== 'function') {
    const fallback = memoryCache;
    return fallback
      ? { ok: true, devices: fallback.devices, count: fallback.devices.length, source: 'esphome-devices', stale: true }
      : { ok: false, error: 'catalog_unavailable' };
  }

  try {
    const res = await fetchWithTimeout(fetchImpl, CATALOG_TREE_URL, timeoutMs);
    if (!res || !res.ok) {
      const fallback = memoryCache;
      if (fallback) {
        return { ok: true, devices: fallback.devices, count: fallback.devices.length, source: 'esphome-devices', stale: true };
      }
      return { ok: false, error: 'catalog_unreachable', detail: `http ${res ? res.status : 'no response'}` };
    }
    const json = await res.json();
    const devices = parseDeviceTree(json?.tree);
    if (devices.length === 0) {
      return { ok: false, error: 'catalog_empty' };
    }
    memoryCache = { devices, ts: now };
    writeDiskCache(resolvedCachePath, devices, now);
    return { ok: true, devices, count: devices.length, source: 'esphome-devices' };
  } catch (e) {
    const fallback = memoryCache;
    if (fallback) {
      return { ok: true, devices: fallback.devices, count: fallback.devices.length, source: 'esphome-devices', stale: true };
    }
    return { ok: false, error: 'catalog_unreachable', detail: String(e?.message || e) };
  }
}

// Pure: filter + paginate for the HTTP layer.
function searchDevices(devices, { q = '', limit = 50, offset = 0 } = {}) {
  const query = String(q || '').trim().toLowerCase();
  const all = Array.isArray(devices) ? devices : [];
  const matched = query
    ? all.filter((d) => String(d.name || '').toLowerCase().includes(query) || String(d.title || '').toLowerCase().includes(query))
    : all;
  const start = Math.max(0, Number(offset) || 0);
  const max = Math.min(200, Math.max(1, Number(limit) || 50));
  return {
    count: matched.length,
    devices: matched.slice(start, start + max),
    offset: start,
    limit: max,
  };
}

module.exports = {
  CATALOG_REPO,
  CATALOG_TREE_URL,
  CATALOG_TTL_MS,
  parseDeviceTree,
  listEspHomeDevices,
  searchDevices,
  resetCatalogCache,
};
