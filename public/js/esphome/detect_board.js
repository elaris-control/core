// Read-only "Detect board" helpers: serial probe + ESPHome device catalog search.
var _detectBoardBound = false;
var _catalogSearchSeq = 0;

function toggleDetectBoardPanel() {
  var p = document.getElementById('detectBoardPanel');
  if (!p) return;
  var show = p.style.display === 'none';
  if (show) {
    if (typeof closeEspPanels === 'function') closeEspPanels('detectBoardPanel');
    p.style.display = '';
    if (!_detectBoardBound) {
      _detectBoardBound = true;
      var q = document.getElementById('detectCatalogQuery');
      if (q) q.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); runCatalogSearch(); }
      });
    }
    runPortProbe();
    runCatalogSearch();
  } else {
    p.style.display = 'none';
  }
}

function _detectEsc(v) {
  if (typeof escHtml === 'function') return escHtml(v);
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

async function runPortProbe() {
  var statusEl = document.getElementById('detectPortProbeStatus');
  var outEl = document.getElementById('detectPortProbeResults');
  if (!outEl) return;
  if (statusEl) statusEl.textContent = 'Probing…';
  outEl.innerHTML = '<span style="color:var(--muted2)">Running esptool flash_id on detected ports…</span>';
  try {
    var res = await fetch('/api/esphome/ports/probe', { credentials: 'include' });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) {
      if (statusEl) statusEl.textContent = '';
      outEl.innerHTML = '<span style="color:var(--muted2)">' + _detectEsc(data.error || ('HTTP ' + res.status)) + '</span>';
      return;
    }
    var ports = Array.isArray(data.ports) ? data.ports : [];
    if (!ports.length) {
      if (statusEl) statusEl.textContent = '0 ports';
      outEl.innerHTML = '<span style="color:var(--muted2)">No serial ports detected. Connect a board to the host via USB (Pi) and try again.</span>';
      return;
    }
    if (statusEl) statusEl.textContent = ports.length + ' port' + (ports.length !== 1 ? 's' : '');
    outEl.innerHTML = ports.map(function (p) {
      if (p.error) {
        return '<div style="padding:6px 0;border-bottom:1px solid var(--line2)"><strong>' + _detectEsc(p.port) + '</strong> — <span style="color:var(--warn)">' + _detectEsc(p.error) + '</span></div>';
      }
      return '<div style="padding:6px 0;border-bottom:1px solid var(--line2)"><strong>' + _detectEsc(p.port) + '</strong> — ' +
        _detectEsc(p.chip || 'Unknown chip') + (p.family ? ' (' + _detectEsc(p.family) + ')' : '') +
        (p.mac ? ' · MAC ' + _detectEsc(p.mac) : '') + (p.flashSize ? ' · Flash ' + _detectEsc(p.flashSize) : '') + '</div>';
    }).join('');
  } catch (e) {
    if (statusEl) statusEl.textContent = '';
    outEl.innerHTML = '<span style="color:var(--bad)">Probe failed: ' + _detectEsc(e.message || e) + '</span>';
  }
}

async function runCatalogSearch() {
  var outEl = document.getElementById('detectCatalogResults');
  if (!outEl) return;
  var seq = ++_catalogSearchSeq;
  var q = (document.getElementById('detectCatalogQuery') || {}).value || '';
  outEl.innerHTML = '<span style="color:var(--muted2)">Searching catalog…</span>';
  try {
    var res = await fetch('/api/esphome/device-catalog?limit=20&q=' + encodeURIComponent(q), { credentials: 'include' });
    var data = await res.json().catch(function () { return {}; });
    if (seq !== _catalogSearchSeq) return;
    if (!res.ok) {
      outEl.innerHTML = '<span style="color:var(--muted2)">' + _detectEsc(data.error || ('HTTP ' + res.status)) + '</span>';
      return;
    }
    var devices = Array.isArray(data.devices) ? data.devices : [];
    if (!devices.length) {
      outEl.innerHTML = '<span style="color:var(--muted2)">No devices match.</span>';
      return;
    }
    outEl.innerHTML = '<div style="color:var(--muted2);margin-bottom:6px">' + _detectEsc(data.count) + ' match' + (data.count !== 1 ? 'es' : '') + ' on ESPHome devices' + (data.stale ? ' (cached)' : '') + '</div>' +
      devices.map(function (d) {
        var title = d.title || d.name || '';
        var link = d.pageUrl ? '<a href="' + _detectEsc(d.pageUrl) + '" target="_blank" rel="noopener" style="color:var(--blue)">' + _detectEsc(title) + '</a>' : _detectEsc(title);
        return '<div style="padding:5px 0;border-bottom:1px solid var(--line2)">' + link +
          '<span style="color:var(--muted2);font-size:11px"> · ' + _detectEsc(d.name || '') + '</span></div>';
      }).join('');
  } catch (e) {
    if (seq !== _catalogSearchSeq) return;
    outEl.innerHTML = '<span style="color:var(--bad)">Catalog search failed: ' + _detectEsc(e.message || e) + '</span>';
  }
}
