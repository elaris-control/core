'use strict';
// DS18B20 / 1-Wire pairing helpers: parse configured sensor blocks, swap a key's
// fixed ROM address, and parse the 1-Wire device list from an `esphome logs`
// config dump.

function normalizeDs18b20Address(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;
  const hex = raw.replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(hex)) return null;
  return '0x' + hex;
}

function parseQuotedScalar(raw) {
  let s = String(raw == null ? '' : raw).trim().replace(/\s+#.*$/, '').trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

function parseDs18b20Entries(yamlText) {
  const text = String(yamlText || '');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const entries = [];
  let inSensor = false;
  let current = null;
  const finish = () => {
    if (!current) return;
    if (current.platform !== 'dallas_temp' && current.platform !== 'dallas') { current = null; return; }
    const idMatch = current.lines.map((l) => l.match(/^\s+id:\s*(.+)$/)).find(Boolean);
    const nameMatch = current.lines.map((l) => l.match(/^\s+name:\s*(.+)$/)).find(Boolean);
    const addrMatch = current.lines.map((l) => l.match(/^\s+address:\s*(.+)$/)).find(Boolean);
    const indexMatch = current.lines.map((l) => l.match(/^\s+index:\s*(\d+)/)).find(Boolean);
    const busMatch = current.lines.map((l) => l.match(/^\s+one_wire_id:\s*(.+)$/)).find(Boolean);
    const id = idMatch ? parseQuotedScalar(idMatch[1]) : '';
    const name = nameMatch ? parseQuotedScalar(nameMatch[1]) : '';
    const key = id || name.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
    if (key) {
      entries.push({
        key,
        id: id || null,
        name: name || null,
        platform: current.platform,
        address: addrMatch ? normalizeDs18b20Address(parseQuotedScalar(addrMatch[1])) : null,
        raw_address: addrMatch ? parseQuotedScalar(addrMatch[1]) : null,
        index: indexMatch ? Number(indexMatch[1]) : null,
        one_wire_id: busMatch ? parseQuotedScalar(busMatch[1]) : null,
        start_line: current.start,
        end_line: current.end,
      });
    }
    current = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inSensor) {
      if (/^sensor:\s*$/.test(line)) inSensor = true;
      continue;
    }
    if (/^[^\s#]/.test(line)) {
      finish();
      break;
    }
    const platformMatch = line.match(/^  - platform:\s*(\S+)\s*$/);
    if (platformMatch) {
      finish();
      current = { platform: platformMatch[1].toLowerCase(), start: i, end: i, lines: [line] };
      continue;
    }
    if (current) {
      current.lines.push(line);
      current.end = i;
    }
  }
  finish();
  return { entries, lines, eol };
}

function swapDs18b20AddressInYaml(yamlText, key, newAddress) {
  const wantedKey = String(key || '').trim();
  const addr = normalizeDs18b20Address(newAddress);
  if (!wantedKey) throw new Error('ds18b20_key_required');
  if (!addr) throw new Error('invalid_ds18b20_address');
  const parsed = parseDs18b20Entries(yamlText);
  const entries = parsed.entries || [];
  const entry = entries.find((e) =>
    e.key.toLowerCase() === wantedKey.toLowerCase()
    || (e.id && e.id.toLowerCase() === wantedKey.toLowerCase())
    || (e.name && e.name.toLowerCase() === wantedKey.toLowerCase())
  );
  if (!entry) throw new Error('ds18b20_key_not_found');
  const conflict = entries.find((e) => e !== entry && e.address && e.address.toLowerCase() === addr);
  if (conflict) throw new Error(`ds18b20_address_already_assigned:${conflict.key}`);
  const lines = parsed.lines.slice();
  let replaced = false;
  const previous = { address: entry.address, index: entry.index };
  for (let i = entry.start_line; i <= entry.end_line; i++) {
    const m = lines[i].match(/^(\s+)(address|index):\s*/);
    if (!m) continue;
    lines[i] = `${m[1]}address: ${addr}`;
    replaced = true;
    break;
  }
  if (!replaced) {
    const insertAt = entry.start_line + 1;
    lines.splice(insertAt, 0, `    address: ${addr}`);
  }
  return {
    ok: true,
    yaml: lines.join(parsed.eol),
    key: entry.key,
    address: addr,
    previous_address: previous.address,
    previous_index: previous.index,
  };
}

function stripAnsi(text) {
  return String(text || '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/\x00/g, '');
}

function parseOneWireDevicesFromLog(logText) {
  const text = stripAnsi(logText);
  const lines = text.split(/\r?\n/);
  const found = [];
  const seen = new Set();
  let inDevices = false;
  for (const line of lines) {
    if (/Found devices:/.test(line)) { inDevices = true; continue; }
    if (!inDevices) continue;
    const m = line.match(/\[(?:C|I|D|W)\]\s*\[gpio\.one_wire:\d+\]:\s*(0x[0-9a-fA-F]{16})\s*\(DS18B20\)/);
    if (m) {
      const addr = m[1].toLowerCase();
      if (!seen.has(addr)) { seen.add(addr); found.push(addr); }
      continue;
    }
    if (/\[(?:C|I|D|W|E)\]\s*\[(?!gpio\.one_wire:)/.test(line)) break;
    if (/Found no devices!/.test(line)) break;
  }
  return found;
}

function logHasOneWireScan(logText) {
  const text = stripAnsi(logText);
  return /\[gpio\.one_wire:\d+\]:\s*(?:Found devices:|Found no devices!)/.test(text);
}

module.exports = {
  normalizeDs18b20Address,
  parseDs18b20Entries,
  swapDs18b20AddressInYaml,
  parseOneWireDevicesFromLog,
  logHasOneWireScan,
  stripAnsi,
};
