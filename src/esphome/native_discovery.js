'use strict';
// src/esphome/native_discovery.js — read-only mDNS discovery of ESPHome native API hosts.
// Uses the zeroconf package shipped with the ESPHome venv (on the Pi): no new npm deps.

const { venvPython, runProcess } = require('./device_probe');

const DEFAULT_TIMEOUT_MS = 3000;

const DISCOVERY_SCRIPT = [
  'import json, sys, time, socket',
  'def _txt(v):',
  '    if v is None: return None',
  '    if isinstance(v, (bytes, bytearray)):',
  '        try: return v.decode("utf-8", "replace")',
  '        except Exception: return str(v)',
  '    return str(v)',
  'try:',
  '    from zeroconf import Zeroconf, ServiceBrowser, ServiceListener',
  'except Exception as e:',
  '    print(json.dumps({"error": "zeroconf_missing", "detail": str(e)}))',
  '    sys.exit(0)',
  'found = {}',
  'class _L(ServiceListener):',
  '    def _add(self, zc, type_, name):',
  '        try:',
  '            info = zc.get_service_info(type_, name, timeout=1000)',
  '            if not info: return',
  '            props = {}',
  '            for k, v in (info.properties or {}).items():',
  '                props[_txt(k) or ""] = _txt(v) or ""',
  '            addrs = []',
  '            for a in (info.addresses or []):',
  '                try: addrs.append(socket.inet_ntoa(a))',
  '                except Exception: pass',
  '            found[name] = {',
  '                "name": name.split(".")[0],',
  '                "service_name": name,',
  '                "hostname": (info.server or "").rstrip("."),',
  '                "addresses": addrs,',
  '                "port": info.port,',
  '                "properties": props,',
  '            }',
  '        except Exception:',
  '            pass',
  '    def add_service(self, zc, type_, name): self._add(zc, type_, name)',
  '    def update_service(self, zc, type_, name): self._add(zc, type_, name)',
  '    def remove_service(self, zc, type_, name): pass',
  'timeout = float(sys.argv[1]) if len(sys.argv) > 1 else 2.5',
  'zc = Zeroconf()',
  '# ESPHome advertises _esphomelib._tcp in current releases; keep _esphome._tcp too for newer/other builds.',
  'browsers = [ServiceBrowser(zc, t, _L()) for t in ("_esphome._tcp.local.", "_esphomelib._tcp.local.")]',
  'deadline = time.time() + timeout',
  'try:',
  '    while time.time() < deadline: time.sleep(0.1)',
  'finally:',
  '    for b in browsers:',
  '        try: b.cancel()',
  '        except Exception: pass',
  '    try: zc.close()',
  '    except Exception: pass',
  'print(json.dumps({"hosts": list(found.values())}))',
].join('\n');

function parseDiscoveryOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { error: 'empty_output' };
  let parsed;
  try {
    parsed = JSON.parse(lines[lines.length - 1]);
  } catch (_) {
    return { error: 'invalid_output' };
  }
  if (parsed && parsed.error) return parsed;
  const hosts = Array.isArray(parsed?.hosts) ? parsed.hosts : [];
  const clean = hosts.map((h) => {
    const props = (h && typeof h.properties === 'object' && h.properties) ? h.properties : {};
    return {
      name: String(h?.name || '').trim(),
      hostname: String(h?.hostname || '').trim(),
      addresses: Array.isArray(h?.addresses) ? h.addresses.map(String).filter(Boolean) : [],
      port: Number(h?.port) || 6053,
      mac: props.mac || props.device_mac || null,
      version: props.version || null,
      platform: props.platform || null,
      board: props.board || null,
      project_name: props.project_name || null,
      project_version: props.project_version || null,
      friendly_name: props.friendly_name || null,
    };
  }).filter((h) => h.name || h.addresses.length);
  clean.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  return { hosts: clean };
}

async function discoverNativeHosts({ dataDir, pythonPath, timeoutMs = DEFAULT_TIMEOUT_MS, run = runProcess } = {}) {
  const python = pythonPath || venvPython(dataDir);
  if (!python) return { ok: false, error: 'esphome_not_installed' };
  const waitMs = Math.max(500, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  const res = await run(python, ['-c', DISCOVERY_SCRIPT, String(waitMs / 1000)], { timeoutMs: waitMs + 4000 });
  if (res.timedOut) return { ok: false, error: 'timeout' };
  if (res.code !== 0) {
    return { ok: false, error: 'mdns_failed', detail: String(res.stderr || '').slice(-500) };
  }
  const parsed = parseDiscoveryOutput(res.stdout);
  if (parsed.error) return { ok: false, error: parsed.error, detail: parsed.detail || null };
  return { ok: true, count: parsed.hosts.length, hosts: parsed.hosts };
}

module.exports = { DISCOVERY_SCRIPT, parseDiscoveryOutput, discoverNativeHosts };
