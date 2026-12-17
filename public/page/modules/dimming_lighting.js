// public/page/modules/dimming_lighting.js
// Dimming Lighting widget — aligned with the shared Lighting module layout.
(function () {
  'use strict';

  var MODULE_ID = 'dimming_lighting';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function refreshDimming(instId) {
    if (typeof rerenderInstance === 'function') return Promise.resolve(rerenderInstance(instId));
    return Promise.resolve();
  }

  function dimmingAdjust(instId, direction) {
    return api('/automation/' + MODULE_ID + '/' + instId + '/adjust', {
      method: 'POST',
      body: JSON.stringify({ direction: direction })
    })
      .then(function () { return refreshDimming(instId); })
      .catch(function (e) {
        if (typeof toast === 'function') toast('Error: ' + e.message, 'err');
      });
  }

  function dimmingSetLevel(instId, level) {
    return api('/automation/' + MODULE_ID + '/' + instId + '/level', {
      method: 'POST',
      body: JSON.stringify({ level: Number(level) })
    })
      .then(function () { return refreshDimming(instId); })
      .catch(function (e) {
        if (typeof toast === 'function') toast('Error: ' + e.message, 'err');
      });
  }

  function renderDimmingLighting(inst) {
    return api('/automation/status/' + inst.id).then(function (liveData) {
      liveData = liveData || {};
      var values = liveData.values || {};
      var settings = liveData.settings || {};
      var state = liveData.state || {};
      var paused = !!liveData.paused;

      var savedLevel = settings._level != null ? Number(settings._level) : null;
      var aoLevel = values.ao != null ? Number(values.ao) : null;
      var stateLevel = state.level != null ? Number(state.level) : null;
      var relayOn = values.do === 'ON' || values.do === '1' || values.do === 1 || values.do === true;
      var level = 0;
      if (Number.isFinite(aoLevel)) level = Math.round(aoLevel);
      else if (Number.isFinite(stateLevel)) level = Math.round(stateLevel);
      else if (Number.isFinite(savedLevel)) level = Math.round(savedLevel);
      level = Math.max(0, Math.min(100, level));

      var isOn = level > 0 || !!state.output_on || relayOn;
      var lastReason = state.last_reason || (liveData.lastLog && liveData.lastLog[0] && liveData.lastLog[0].reason) || 'No recent action';
      var testMode = String(settings.test_mode || '0') === '1';
      var source = /double-tap/i.test(lastReason) ? 'double-tap' : /widget/i.test(lastReason) ? 'widget' : 'buttons';
      var sourceLabelMap = { 'double-tap': 'Double-tap', widget: 'Widget', buttons: 'Buttons' };
      var sourceLabel = sourceLabelMap[source] || 'Buttons';
      var step = Number(settings.step || 10);
      var upLevel = Number(settings.double_tap_up_level || 100);
      var downLevel = Number(settings.double_tap_down_level || 0);

      var h = '<div style="display:flex;flex-direction:column;gap:10px">';

      var actions = '<button onclick="window._dimmingToggle(' + inst.id + ',' + (isOn ? 1 : 0) + ')" style="padding:9px 14px;border-radius:10px;border:1px solid ' + (isOn ? 'rgba(245,200,66,.5)' : 'var(--line2)') + ';background:' + (isOn ? 'rgba(245,200,66,.15)' : 'rgba(255,255,255,.05)') + ';color:' + (isOn ? '#f5c842' : 'var(--text)') + ';font-size:12px;font-weight:800;cursor:pointer">' + (isOn ? 'Turn OFF' : 'Turn ON') + '</button>';
      h += W.cardHeader('Dimming Lighting', level + '%', isOn ? '#f5c842' : 'var(--muted2)', sourceLabel + ' \u00b7 ' + lastReason, actions);

      var chips = [];
      chips.push({ label: isOn ? 'LIGHT ON' : 'LIGHT OFF', color: isOn ? '#22d97a' : 'var(--muted2)', borderColor: isOn ? 'rgba(34,217,122,.35)' : 'var(--line)' });
      if (paused) chips.push({ label: 'PAUSED', color: '#f59e0b', borderColor: 'rgba(245,158,11,.35)' });
      if (testMode) chips.push({ label: 'TEST MODE', color: '#ffd978', borderColor: 'rgba(255,201,71,.35)' });
      if (relayOn) chips.push({ label: 'RELAY ON', color: '#22d97a', borderColor: 'rgba(34,217,122,.28)' });
      chips.push({ label: 'STEP ' + step + '%', color: 'var(--muted2)', borderColor: 'var(--line)' });
      h += W.chipRow(chips);

      h += '<div class="dim-control-row">';
      if (window.W && typeof W.dialRing === 'function') {
        h += W.dialRing({ value: level, color: isOn ? '#f5c842' : 'var(--muted2)', label: isOn ? 'OUTPUT' : 'OFF' });
      }
      h += '<div class="dim-control-right">';
      h += '<div class="dim-slider-row">';
      h += '<input class="dim-slider" type="range" min="0" max="100" value="' + level + '" style="width:100%;accent-color:#f5c842" oninput="var v=this.closest(\'.dim-control-row\').querySelector(\'.dim-live-val\'); if(v) v.textContent=this.value+\'%\';" onchange="window._dimmingSetLevel(' + inst.id + ',this.value)">';
      h += '<span class="dim-live-val">' + level + '%</span>';
      h += '</div>';

      var btnStyle = 'flex:1;padding:9px 14px;border-radius:10px;border:1px solid var(--line2);background:rgba(255,255,255,.05);color:var(--text);font-size:12px;font-weight:800;cursor:pointer';
      h += '<div class="dim-btn-row">';
      h += '<button onclick="window._dimmingAdjust(' + inst.id + ',\'down\')" style="' + btnStyle + '">\u25bc Down</button>';
      h += '<button onclick="window._dimmingAdjust(' + inst.id + ',\'up\')" style="' + btnStyle + '">\u25b2 Up</button>';
      h += '</div>';
      h += '</div>';
      h += '</div>';

      h += W.statGrid([
        { label: 'Source', value: sourceLabel },
        { label: 'Double Up', value: upLevel + '%', highlight: upLevel > 0 },
        { label: 'Double Down', value: downLevel + '%', highlight: downLevel > 0 }
      ]);

      if (typeof canEngineerUI === 'function' && canEngineerUI()) h += W.pauseBtn(inst.id, paused);

      h += '</div>';
      return h;
    }).catch(function (e) {
      return '<div style="color:var(--bad);font-size:12px">Could not load dimming status: ' + esc(e.message) + '</div>';
    });
  }

  window.MODULE_ACCENT = window.MODULE_ACCENT || {};
  window.MODULE_ICON = window.MODULE_ICON || {};
  window.MODULE_ACCENT[MODULE_ID] = '#f5c842';
  window.MODULE_ICON[MODULE_ID] = '\ud83d\udca1';

  window._dimmingAdjust = dimmingAdjust;
  window._dimmingSetLevel = dimmingSetLevel;
  window._dimmingToggle = function (instId, isOn) {
    return dimmingAdjust(instId, isOn ? 'off' : 'on');
  };
  window.renderDimmingLighting = renderDimmingLighting;
})();
