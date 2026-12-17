// public/page/modules/energy.js
// Energy Monitor module renderer - uses shared W.* widgets.
(function () {
  'use strict';

  var MODULE_ID = 'energy';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatWatts(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) return '--';
    if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1) + ' kW';
    return Math.round(n) + ' W';
  }

  function renderEnergy(inst) {
    var statusData = api('/energy/' + inst.id + '/status').catch(function () { return {}; });
    var liveData = api('/automation/status/' + inst.id).catch(function () { return {}; });
    var powerMap = (inst.mappings || []).find(function (m) { return m.input_key === 'power_w' && m.io_id; });
    var historyData = powerMap
      ? api('/io/' + powerMap.io_id + '/history?hours=24').catch(function () { return {}; })
      : Promise.resolve({});

    return Promise.all([statusData, liveData, historyData]).then(function (results) {
      var sData = results[0] || {};
      var lData = results[1] || {};
      var hData = results[2] || {};
      var settings = Object.assign({}, sData.settings || {}, lData.settings || {});
      var state = Object.assign({}, sData.state || {}, lData.state || {});
      var values = Object.assign({}, sData.values || {}, lData.values || {});

      var statusLabel = String(state.status || 'monitoring');
      var statusColor = statusLabel === 'alert' ? '#ef4444' : '#22d97a';
      var h = '';
      h += W.cardHeader('Energy Monitor', statusLabel.charAt(0).toUpperCase() + statusLabel.slice(1), statusColor,
        state.last_reason || 'Monitoring', '');

      var chips = [];
      chips.push({
        label: statusLabel.toUpperCase(),
        color: statusColor,
        borderColor: statusColor !== 'var(--muted2)' ? 'rgba(34,217,122,.35)' : 'var(--line)',
      });
      if (state.watts != null) chips.push({ label: Math.round(Number(state.watts)) + 'W', color: Number(state.watts) > 0 ? '#f5c842' : 'var(--muted)', borderColor: Number(state.watts) > 0 ? 'rgba(245,200,66,.25)' : 'var(--line)' });
      if (state.export_w != null) chips.push({ label: 'EXPORT ' + Math.round(Number(state.export_w)) + 'W', color: '#22d97a', borderColor: 'rgba(34,217,122,.25)' });
      if (state.tariff_period) chips.push({ label: String(state.tariff_period).toUpperCase() + ' TARIFF', color: state.tariff_period === 'peak' ? '#ef4444' : '#22d97a', borderColor: state.tariff_period === 'peak' ? 'rgba(239,68,68,.25)' : 'rgba(34,217,122,.25)' });
      if (state.peak_today != null) chips.push({ label: 'Peak ' + state.peak_today + 'W', color: 'var(--muted2)', borderColor: 'var(--line)' });
      if (String(settings.test_mode || '0') === '1') chips.push({ label: 'TEST MODE', color: '#ffd978', borderColor: 'rgba(255,201,71,.35)' });
      h += W.chipRow(chips);

      // Live energy flow (derived from existing import/export telemetry only).
      var wattsRaw = state.watts != null ? state.watts : values.power_w;
      var importW = (wattsRaw != null && String(wattsRaw).trim() !== '' && Number.isFinite(Number(wattsRaw))) ? Math.max(0, Number(wattsRaw)) : null;
      var exportRaw = state.export_w != null ? state.export_w : values.export_w;
      var exportW = (exportRaw != null && String(exportRaw).trim() !== '' && Number.isFinite(Number(exportRaw))) ? Math.max(0, Number(exportRaw)) : null;
      var hasExport = !!(inst.mappings || []).some(function (m) { return m.input_key === 'export_w' && m.io_id; }) || exportW !== null;
      var homeW = (importW !== null || exportW !== null) ? (importW || 0) + (exportW || 0) : null;

      if (W && typeof W.energyFlow === 'function') {
        h += '<div class="energy-flow-card">' + W.energyFlow({
          importW: importW,
          exportW: exportW,
          homeW: homeW,
          hasSolar: hasExport,
        }) + '</div>';
      }

      var phasePills = [];
      [['L1', state.power_l1], ['L2', state.power_l2], ['L3', state.power_l3]].forEach(function (pair) {
        if (pair[1] != null && String(pair[1]).trim() !== '' && Number.isFinite(Number(pair[1]))) {
          phasePills.push({ label: pair[0] + ' ' + formatWatts(pair[1]), color: 'var(--muted2)', borderColor: 'var(--line)' });
        }
      });
      if (phasePills.length) h += '<div class="energy-phase-row">' + W.chipRow(phasePills) + '</div>';

      var stats = [];
      if (state.kwh_today != null) stats.push({ label: 'Today', value: state.kwh_today + ' kWh' });
      if (state.kwh_month != null) stats.push({ label: 'Month', value: state.kwh_month + ' kWh' });
      if (state.kwh_total != null) stats.push({ label: 'Total', value: state.kwh_total + ' kWh' });
      if (state.cost_today != null) stats.push({ label: 'Cost Today', value: Number(state.cost_today).toFixed(2) + '\u20ac' });
      if (state.cost_month != null) stats.push({ label: 'Cost Month', value: Number(state.cost_month).toFixed(2) + '\u20ac' });
      if (state.co2_today_kg != null) stats.push({ label: 'CO2 Today', value: state.co2_today_kg + ' kg' });
      if (state.kwh_export_today != null && Number(state.kwh_export_today) > 0) stats.push({ label: 'Export Today', value: state.kwh_export_today + ' kWh' });
      if (state.export_rev_today != null && Number(state.export_rev_today) > 0) stats.push({ label: 'Export Revenue', value: Number(state.export_rev_today).toFixed(2) + '\u20ac' });
      if (stats.length) h += W.statGrid(stats);

      // 24h power sparkline from existing IO history endpoint.
      var points = Array.isArray(hData.points) ? hData.points : [];
      var vals = points.map(function (p) { return Number(p && (p.v != null ? p.v : p.value)); }).filter(Number.isFinite);
      if (vals.length >= 2 && W && typeof W.sparkline === 'function') {
        var min = Math.min.apply(null, vals);
        var max = Math.max.apply(null, vals);
        h += '<div class="energy-spark-card">'
          + '<div class="energy-spark-head"><span>Power &middot; 24h</span><span class="mini">' + esc(formatWatts(min)) + ' &ndash; ' + esc(formatWatts(max)) + '</span></div>'
          + W.sparkline(points, { color: '#f59e0b', fill: 'rgba(245,158,11,.12)', width: 320, height: 54 })
          + '</div>';
      }

      if (powerMap) {
        h += '<a href="/history.html?io=' + Number(powerMap.io_id) + '" class="energy-history-link">View power history &rarr;</a>';
      }
      return h;
    }).catch(function (e) {
      return '<div style="color:var(--muted);font-size:12px;text-align:center;padding:12px">Error loading: ' + esc(e.message) + '</div>';
    });
  }

  window.renderEnergyModule = renderEnergy;
})();
