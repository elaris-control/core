// 1-Wire / DS18B20 replacement and re-pair UI
var _owScan = null;
var _owFlashing = false;

function toggleOneWirePanel() {
  var p = document.getElementById('oneWirePanel');
  if (!p) return;
  var show = p.style.display === 'none';
  if (show) closeEspPanels('oneWirePanel');
  p.style.display = show ? '' : 'none';
  renderEspModeBanner();
  if (show) {
    owPopulateDevices();
    owReset();
  }
}

function owPopulateDevices() {
  var sel = document.getElementById('owDeviceSelect');
  if (!sel) return;
  sel.innerHTML = '<option value="">— select device —</option>';
  var flashed = installerDevices.filter(function(d) { return d.status === 'flashed' || d.status === 'online'; });
  if (!flashed.length) flashed = installerDevices;
  flashed.forEach(function(d) {
    var opt = document.createElement('option');
    opt.value = String(d.id);
    opt.textContent = (d.friendly_name || d.name) + (d.ip_address ? ' (' + d.ip_address + ')' : '');
    sel.appendChild(opt);
  });
  if (!installerDevices.length) sel.innerHTML += '<option value="" disabled>No devices found — flash a device first</option>';
  var preferred = Number(window.selectedInstallerDeviceId || 0);
  if (preferred && flashed.some(function(d) { return Number(d.id) === preferred; })) {
    sel.value = String(preferred);
    owOnDeviceChange();
  }
}

function owOnDeviceChange() {
  var id = Number((document.getElementById('owDeviceSelect') || {}).value || 0);
  var d = installerDevices.find(function(x) { return Number(x.id) === id; });
  if (d) {
    var ip = d.ip_address || d.target_ip || '';
    if (ip) document.getElementById('owIp').value = ip;
  }
  _owScan = null;
  owReset();
}

function owReset() {
  _owScan = null;
  document.getElementById('owStatus').textContent = 'Select a device and click Scan 1-Wire.';
  var cur = document.getElementById('owCurrentWrap');
  var scan = document.getElementById('owScanWrap');
  var pair = document.getElementById('owPairGrid');
  if (cur) cur.style.display = 'none';
  if (scan) scan.style.display = 'none';
  if (pair) pair.style.display = 'none';
  document.getElementById('owCurrentList').innerHTML = '';
  document.getElementById('owScanList').innerHTML = '';
  document.getElementById('owTerminal').style.display = 'none';
  document.getElementById('owDone').style.display = 'none';
  owUpdateApplyState();
}

function owTermLine(level, text) {
  var term = document.getElementById('owTerminal');
  if (!term) return;
  var cls = level === 'warn' ? 'tl-warn' : (level === 'error' ? 'tl-error' : 'tl-info');
  term.innerHTML += '<span class="' + cls + '">' + escHtml(text || '') + '</span>\n';
  term.scrollTop = term.scrollHeight;
}

function owUpdateApplyState() {
  var btn = document.getElementById('owApplyBtn');
  if (!btn) return;
  var ip = String((document.getElementById('owIp') || {}).value || '').trim();
  var key = String((document.getElementById('owKey') || {}).value || '').trim();
  var addr = String((document.getElementById('owAddress') || {}).value || '').trim();
  btn.disabled = _owFlashing || !ip || !key || !/^0x[0-9a-f]{16}$/i.test(addr);
}

function owRenderScan() {
  var r = _owScan;
  if (!r) return;
  var current = document.getElementById('owCurrentList');
  var scanned = document.getElementById('owScanList');
  var keySel = document.getElementById('owKey');
  var list = document.getElementById('owAddressList');
  var configured = Array.isArray(r.configured) ? r.configured : [];
  var scannedAddrs = Array.isArray(r.scanned) ? r.scanned : [];
  var unassigned = Array.isArray(r.unassigned) ? r.unassigned : [];

  current.innerHTML = configured.map(function(e) {
    var status = e.status || (e.address ? 'missing' : 'legacy_index');
    var pill = status === 'paired'
      ? '<span class="pill" style="color:var(--good);border:1px solid rgba(34,217,122,.4);background:rgba(34,217,122,.08)">paired</span>'
      : status === 'missing'
        ? '<span class="pill" style="color:#f59e0b;border:1px solid rgba(245,158,11,.4);background:rgba(245,158,11,.08)">missing</span>'
        : '<span class="pill" style="color:var(--muted2);border:1px solid var(--line)">legacy index</span>';
    var addr = e.address || (e.index != null ? ('index ' + e.index) : '—');
    return '<div style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:rgba(255,255,255,.03)">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><strong style="font-size:12px">' + escHtml(e.key || e.name || 'ds18b20') + '</strong>' + pill + '</div>'
      + '<div style="font-size:10px;color:var(--muted);margin-top:4px;font-family:monospace">' + escHtml(addr) + '</div>'
      + '</div>';
  }).join('') || '<div style="font-size:12px;color:var(--muted2)">No DS18B20 entries configured in this YAML.</div>';

  var usedBy = {};
  configured.forEach(function(e) { if (e.address) usedBy[String(e.address).toLowerCase()] = e.key; });
  scanned.innerHTML = scannedAddrs.map(function(addr) {
    var owner = usedBy[String(addr).toLowerCase()];
    var badge = owner
      ? '<span class="pill" style="color:var(--good);border:1px solid rgba(34,217,122,.3)">' + escHtml(owner) + '</span>'
      : '<span class="pill" style="color:var(--accent);border:1px solid rgba(59,130,246,.4)">unassigned</span>';
    return '<div style="padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:rgba(255,255,255,.03)">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><code style="font-size:11px">' + escHtml(addr) + '</code>' + badge + '</div>'
      + (owner ? '' : '<div style="font-size:10px;color:var(--muted);margin-top:4px">Available for pairing</div>')
      + '</div>';
  }).join('') || '<div style="font-size:12px;color:var(--muted2)">No 1-Wire devices detected. Replace the probe, power-cycle the device, then scan again.</div>';

  keySel.innerHTML = configured.map(function(e) {
    return '<option value="' + escHtml(e.key) + '">' + escHtml(e.key) + (e.name && e.name !== e.key ? (' — ' + escHtml(e.name)) : '') + '</option>';
  }).join('');
  list.innerHTML = unassigned.map(function(addr) {
    return '<option value="' + escHtml(addr) + '"></option>';
  }).join('');

  var missing = configured.filter(function(e) { return e.status === 'missing' || e.status === 'legacy_index'; });
  if (missing.length && unassigned.length) {
    keySel.value = missing[0].key;
    document.getElementById('owAddress').value = unassigned[0];
  } else if (configured.length) {
    keySel.value = missing.length ? missing[0].key : configured[0].key;
    document.getElementById('owAddress').value = unassigned.length ? unassigned[0] : '';
  }

  document.getElementById('owCurrentWrap').style.display = '';
  document.getElementById('owScanWrap').style.display = '';
  document.getElementById('owPairGrid').style.display = configured.length ? '' : 'none';
  var msg = 'Scanned ' + scannedAddrs.length + ' device' + (scannedAddrs.length === 1 ? '' : 's')
    + ' · ' + missing.length + ' key' + (missing.length === 1 ? '' : 's') + ' to re-pair'
    + ' · ' + unassigned.length + ' unassigned address' + (unassigned.length === 1 ? '' : 'es') + '.';
  if (unassigned.length > 1) msg += ' Multiple new addresses found — pick the correct one for the key.';
  document.getElementById('owStatus').textContent = msg;
  owUpdateApplyState();
}

async function owScan() {
  var deviceId = (document.getElementById('owDeviceSelect') || {}).value;
  var ip = String((document.getElementById('owIp') || {}).value || '').trim();
  if (!deviceId) { alert('Select a device first.'); return; }
  if (!ip) { alert('Enter the device IP address.'); return; }
  var btn = document.getElementById('owScanBtn');
  var status = document.getElementById('owStatus');
  btn.disabled = true; btn.innerHTML = '&#9203; Scanning…';
  status.textContent = 'Reading 1-Wire scan from device logs…';
  document.getElementById('owDone').style.display = 'none';
  try {
    var r = await api('/esphome/device/' + encodeURIComponent(deviceId) + '/onewire/scan', { method: 'POST', body: JSON.stringify({ ip: ip }) });
    _owScan = r;
    owRenderScan();
  } catch (e) {
    var msg = String(e && e.message || e || 'Scan failed');
    if (/onewire_scan_failed/i.test(msg)) msg = 'Could not read the 1-Wire scan from the device. Make sure it is online and try again.';
    else if (/flash_in_progress/i.test(msg)) msg = 'Another ESPHome flash is running. Wait for it to finish.';
    status.textContent = 'Scan failed: ' + msg;
    document.getElementById('owCurrentWrap').style.display = 'none';
    document.getElementById('owScanWrap').style.display = 'none';
    document.getElementById('owPairGrid').style.display = 'none';
    _owScan = null;
  }
  btn.disabled = false; btn.innerHTML = '&#128269; Scan 1-Wire';
  owUpdateApplyState();
}

async function owApply() {
  if (_owFlashing) return;
  var deviceId = (document.getElementById('owDeviceSelect') || {}).value;
  var ip = String((document.getElementById('owIp') || {}).value || '').trim();
  var key = String((document.getElementById('owKey') || {}).value || '').trim();
  var address = String((document.getElementById('owAddress') || {}).value || '').trim().toLowerCase();
  if (!deviceId || !ip || !key || !/^0x[0-9a-f]{16}$/.test(address)) {
    alert('Select a device, key and valid 64-bit ROM address.');
    return;
  }
  if (!confirm('Re-pair DS18B20 key "' + key + '" to ' + address + ' and flash OTA?')) return;

  _owFlashing = true;
  var btn = document.getElementById('owApplyBtn');
  btn.disabled = true; btn.innerHTML = '&#9203; Flashing…';
  var term = document.getElementById('owTerminal');
  term.style.display = ''; term.innerHTML = '';
  document.getElementById('owDone').style.display = 'none';
  document.getElementById('owStatus').textContent = 'Starting OTA re-pair…';
  owTermLine('info', 'Starting 1-Wire re-pair OTA for ' + key + ' → ' + address + '…');
  try {
    await api('/esphome/device/' + encodeURIComponent(deviceId) + '/onewire/pair', {
      method: 'POST',
      body: JSON.stringify({ ip: ip, key: key, address: address, client_id: esphomeClientId }),
    });
    document.getElementById('owStatus').textContent = 'Compiling and flashing — see log below.';
    owTermLine('info', 'Re-pair started — compiling firmware…');
  } catch (e) {
    _owFlashing = false;
    var msg = String(e && e.message || e || 'Pair failed');
    if (/flash_in_progress/i.test(msg)) msg = 'Another ESPHome flash is running. Wait for it to finish.';
    else if (/device_is_read_only/i.test(msg)) msg = 'This device is read-only and cannot be edited.';
    else if (/ds18b20_key_not_found/i.test(msg)) msg = 'The selected DS18B20 key was not found in the device YAML.';
    else if (/ds18b20_address_already_assigned/i.test(msg)) msg = 'That ROM address is already assigned to another key.';
    document.getElementById('owStatus').textContent = 'Re-pair failed: ' + msg;
    owTermLine('error', 'Re-pair failed: ' + msg);
  }
  if (!_owFlashing) {
    btn.disabled = false; btn.innerHTML = '&#9889; Apply &amp; Flash OTA';
    owUpdateApplyState();
  }
}

function owHandleDone(msg) {
  _owFlashing = false;
  var btn = document.getElementById('owApplyBtn');
  if (btn) { btn.disabled = false; btn.innerHTML = '&#9889; Apply &amp; Flash OTA'; }
  var done = document.getElementById('owDone');
  var title = document.getElementById('owDoneTitle');
  var text = document.getElementById('owDoneText');
  var status = document.getElementById('owStatus');
  if (msg && msg.ok) {
    if (title) title.textContent = 'DS18B20 paired';
    if (text) text.textContent = 'The device rebooted and will publish fresh readings on the same key. Check the sensor row (STALE should clear within ~30s).';
    if (done) done.style.display = '';
    if (status) status.textContent = 'Re-pair flash complete — waiting for fresh readings.';
    try { if (typeof loadInstallerDevices === 'function') loadInstallerDevices(); } catch (_) {}
  } else {
    if (done) done.style.display = 'none';
    if (status) status.textContent = 'Re-pair flash failed. Check the log above.';
    owTermLine('error', 'Flash failed. Check the output above.');
  }
  owUpdateApplyState();
}
