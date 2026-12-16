// public/page/modules/hydronic_manager.js
// Hydronic Manager module renderer — uses shared W.* widgets.

(function(){
  'use strict';

  var MODULE_ID = 'hydronic_manager';

  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  function renderHydronicManager(inst){
    return api('/automation/status/'+inst.id).then(function(lData){
      lData = lData || {};
      var settings = lData.settings || {};
      var state = lData.state || {};
      var paused = !!lData.paused;

      var statusRaw = String(state.status || 'idle').toLowerCase();
      var statusLabel = statusRaw.toUpperCase().replace(/_/g, ' ');
      var hasFault = !!(state.flow_fault || state.src1_fault || state.src2_fault);
      var statusColor = paused ? '#f59e0b'
        : hasFault ? '#ff6b6b'
        : statusRaw === 'running' ? '#22d97a'
        : (statusRaw === 'blocked' || statusRaw === 'heating') ? '#f59e0b'
        : statusRaw === 'thermal_dump' ? '#ff6b6b'
        : 'var(--muted2)';
      var statusBorder = statusColor === '#ff6b6b' ? 'rgba(255,107,107,.35)'
        : statusColor === '#f59e0b' ? 'rgba(245,158,11,.35)'
        : statusColor === '#22d97a' ? 'rgba(34,217,122,.35)'
        : 'var(--line)';

      var topology = String(state.topology || settings.topology || 'direct').toLowerCase();
      var h = '';
      h += W.cardHeader('Hydronic Manager', statusLabel, statusColor,
        state.last_reason || 'No activity', '');

      var chips = [];
      chips.push({ label: statusLabel, color: statusColor, borderColor: statusBorder });
      if (state.mode) chips.push({ label: String(state.mode).toUpperCase(), color: 'var(--muted2)', borderColor: 'var(--line)' });
      if (topology) chips.push({ label: topology === 'mixing' ? 'MIXING' : 'DIRECT', color: 'var(--muted2)', borderColor: 'var(--line)' });
      if (state.temp_supply != null) chips.push({ label: 'Supply ' + Number(state.temp_supply).toFixed(1) + '\u00b0C', color: 'var(--muted2)', borderColor: 'var(--line)' });
      if (state.temp_buffer != null) chips.push({ label: 'Buffer ' + Number(state.temp_buffer).toFixed(1) + '\u00b0C', color: 'var(--muted2)', borderColor: 'var(--line)' });
      if (state.temp_outdoor != null) chips.push({ label: 'Outdoor ' + Number(state.temp_outdoor).toFixed(1) + '\u00b0C', color: 'var(--muted2)', borderColor: 'var(--line)' });
      if (state.humidity_room != null) chips.push({ label: 'RH ' + Math.round(Number(state.humidity_room)) + '%', color: 'var(--muted2)', borderColor: 'var(--line)' });
      if (state.calling_zones > 0) chips.push({ label: state.calling_zones + ' CALLING', color: '#22d97a', borderColor: 'rgba(34,217,122,.35)' });
      if (state.active_zone_pumps > 0) chips.push({ label: state.active_zone_pumps + ' PUMP' + (state.active_zone_pumps > 1 ? 'S' : ''), color: '#1d8cff', borderColor: 'rgba(29,140,255,.28)' });
      if (state.main_pump_on) chips.push({ label: 'MAIN PUMP', color: '#1d8cff', borderColor: 'rgba(29,140,255,.28)' });
      if (state.src1_fault || state.src2_fault) chips.push({ label: 'HP FAULT', color: '#ff6b6b', borderColor: 'rgba(255,107,107,.35)' });
      if (state.flow_fault) chips.push({ label: 'FLOW FAULT', color: '#ff6b6b', borderColor: 'rgba(255,107,107,.35)' });
      if (state.condensation_lock) chips.push({ label: 'COND LOCK', color: '#f59e0b', borderColor: 'rgba(245,158,11,.35)' });
      if (state.purge_active) chips.push({ label: 'PURGE', color: '#f59e0b', borderColor: 'rgba(245,158,11,.35)' });
      if (state.dump_active) chips.push({ label: 'THERMAL DUMP', color: '#ff6b6b', borderColor: 'rgba(255,107,107,.35)' });
      if (paused) chips.push({ label: 'PAUSED', color: '#f59e0b', borderColor: 'rgba(245,158,11,.35)' });
      if (String(settings.test_mode || '0') === '1') chips.push({ label: 'TEST MODE', color: '#ffd978', borderColor: 'rgba(255,201,71,.35)' });
      h += W.chipRow(chips);

      var configured = Number(state.configured_zones || (Array.isArray(state.zones) ? state.zones.length : 0));
      var calling = Number(state.calling_zones || 0);
      h += W.statGrid([
        { label: 'Zones', value: calling + ' / ' + configured, highlight: calling > 0 },
        { label: 'Valve', value: topology === 'mixing' && state.valve_pct != null ? Math.round(Number(state.valve_pct)) + '%' : topology.toUpperCase() },
        { label: 'Supply SP', value: state.computed_supply_sp != null ? Number(state.computed_supply_sp).toFixed(1) + '\u00b0C' : '\u2014' }
      ]);

      if (Array.isArray(state.zones) && state.zones.length) {
        h += '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px">';
        state.zones.forEach(function(z){
          var callingZ = !!z.calling;
          h += '<div title="Zone ' + esc(z.n) + (callingZ ? ' calling' : ' idle') + '" style="border:1px solid ' + (callingZ ? 'rgba(34,217,122,.28)' : 'var(--line)') + ';background:' + (callingZ ? 'rgba(34,217,122,.06)' : 'rgba(255,255,255,.03)') + ';border-radius:10px;padding:8px">';
          h += '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px"><strong style="font-size:11px">Zone ' + esc(z.n) + '</strong><span style="font-size:10px;font-weight:800;color:' + (callingZ ? '#22d97a' : 'var(--muted2)') + '">' + (callingZ ? 'CALL' : 'IDLE') + '</span></div>';
          h += '<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px">';
          h += '<span class="pill" style="font-size:10px">THERMO ' + (z.thermostat_mapped ? 'OK' : '\u2014') + '</span>';
          h += '<span class="pill" style="font-size:10px">PUMP ' + (z.pump_on ? 'ON' : (z.pump_mapped ? 'READY' : '\u2014')) + '</span>';
          h += '</div></div>';
        });
        h += '</div>';
      }

      if (typeof canEngineerUI === 'function' && canEngineerUI()) {
        if (hasFault && typeof hydronicResetFault === 'function') {
          h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">';
          h += '<button onclick="hydronicResetFault(' + inst.id + ',1)" style="padding:8px;border-radius:9px;border:1px solid rgba(255,107,107,.3);background:rgba(255,107,107,.08);color:#ff6b6b;font-size:11px;font-weight:800;cursor:pointer">Reset HP1 Fault</button>';
          h += '<button onclick="hydronicResetFault(' + inst.id + ',2)" style="padding:8px;border-radius:9px;border:1px solid rgba(255,107,107,.3);background:rgba(255,107,107,.08);color:#ff6b6b;font-size:11px;font-weight:800;cursor:pointer">Reset HP2 Fault</button>';
          h += '</div>';
        }
        h += W.pauseBtn(inst.id, paused);
      }

      return h;
    }).catch(function(e){
      return '<div style="color:var(--muted);font-size:12px;text-align:center;padding:12px">Error loading: '+esc(e.message)+'</div>';
    });
  }

  window.renderHydronicManagerModule = renderHydronicManager;

})();
