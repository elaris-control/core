// public/page/modules/custom.js
// Industrial Logic module renderer — uses shared W.* widgets.

(function(){
  'use strict';

  var MODULE_ID = 'custom';

  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  function renderCustom(inst){
    return api('/automation/status/'+inst.id).then(function(lData){
      lData = lData || {};
      var settings = lData.settings || {};
      var state = lData.state || {};
      var paused = !!lData.paused;
      var testMode = String(settings.test_mode || '0') === '1';

      var rules = settings.rules;
      if (typeof rules === 'string') {
        try { rules = JSON.parse(rules); } catch (e) { rules = []; }
      }
      if (!Array.isArray(rules)) rules = [];
      var enabledRules = rules.filter(function(r){ return r && r.enabled !== false; });
      var mappedCount = (inst.mappings || []).filter(function(m){ return m.io_id; }).length;

      var statusRaw = String(state.status || 'idle').toLowerCase();
      var statusLabel = statusRaw.toUpperCase();
      var statusColor = (statusRaw === 'alarm' || statusRaw === 'locked') ? '#ef4444'
        : paused ? '#f59e0b'
        : (statusRaw === 'ok' || statusRaw === 'active' || state.output_on) ? '#22d97a'
        : 'var(--muted2)';
      var statusBorder = statusColor === '#ef4444' ? 'rgba(239,68,68,.35)'
        : statusColor === '#f59e0b' ? 'rgba(245,158,11,.35)'
        : statusColor === '#22d97a' ? 'rgba(34,217,122,.35)'
        : 'var(--line)';

      var h = '';
      h += W.cardHeader('Industrial Logic', statusLabel, statusColor,
        state.last_reason || (rules.length ? rules.length + ' rules configured' : 'No rules configured'), '');

      var chips = [];
      chips.push({ label: statusLabel, color: statusColor, borderColor: statusBorder });
      if (state.output_on != null) chips.push({ label: state.output_on ? 'ON' : 'OFF', color: state.output_on ? '#22d97a' : 'var(--muted)', borderColor: state.output_on ? 'rgba(34,217,122,.25)' : 'var(--line)' });
      if (state.rules_triggered != null) chips.push({ label: state.rules_triggered + ' TRIGGERED', color: '#f5c842', borderColor: 'rgba(245,200,66,.25)' });
      if (state.manual_override) chips.push({ label: 'MANUAL', color: '#f59e0b', borderColor: 'rgba(245,158,11,.35)' });
      if (paused) chips.push({ label: 'PAUSED', color: '#f59e0b', borderColor: 'rgba(245,158,11,.35)' });
      if (testMode) chips.push({ label: 'TEST MODE', color: '#ffd978', borderColor: 'rgba(255,201,71,.35)' });
      h += W.chipRow(chips);

      h += W.statGrid([
        { label: 'Rules', value: String(rules.length) },
        { label: 'Enabled', value: String(enabledRules.length), highlight: enabledRules.length > 0 },
        { label: 'Mappings', value: String(mappedCount) }
      ]);

      if (typeof canEngineerUI === 'function' && canEngineerUI()) h += W.pauseBtn(inst.id, paused);

      return h;
    }).catch(function(e){
      return '<div style="color:var(--muted);font-size:12px;text-align:center;padding:12px">Error loading: '+esc(e.message)+'</div>';
    });
  }

  window.renderCustomModule = renderCustom;

})();
