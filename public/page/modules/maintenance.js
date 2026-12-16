// public/page/modules/maintenance.js
// Maintenance Tracker module renderer — uses shared W.* widgets.

(function(){
  'use strict';

  var MODULE_ID = 'maintenance';

  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }

  function renderMaintenance(inst){
    return api('/automation/status/'+inst.id).then(function(lData){
      lData = lData || {};
      var settings = lData.settings || {};
      var state = lData.state || {};
      var paused = !!lData.paused;
      var equipment = Array.isArray(state.equipment) ? state.equipment : [];

      var tracked = state.tracked_count != null ? Number(state.tracked_count) : equipment.length;
      var dueCount = state.due_count != null ? Number(state.due_count) : equipment.filter(function(eq){ return !!(eq.minor_due || eq.major_due || eq.due); }).length;
      var runningCount = state.running_count != null ? Number(state.running_count) : equipment.filter(function(eq){ return !!eq.on; }).length;

      var statusRaw = String(state.status || (dueCount > 0 ? 'service_due' : (tracked ? 'monitoring' : 'idle'))).toLowerCase();
      var statusLabel = statusRaw === 'service_due' ? 'SERVICE DUE' : statusRaw.toUpperCase().replace(/_/g, ' ');
      var statusColor = paused ? '#f59e0b'
        : (statusRaw === 'service_due' || dueCount > 0) ? '#ff6b6b'
        : statusRaw === 'monitoring' ? '#22d97a'
        : 'var(--muted2)';
      var statusBorder = statusColor === '#ff6b6b' ? 'rgba(255,107,107,.35)'
        : statusColor === '#f59e0b' ? 'rgba(245,158,11,.35)'
        : statusColor === '#22d97a' ? 'rgba(34,217,122,.35)'
        : 'var(--line)';

      var h = '';
      h += W.cardHeader('Maintenance Tracker', statusLabel, statusColor,
        state.last_reason || 'No activity', '');

      var chips = [];
      chips.push({ label: statusLabel, color: statusColor, borderColor: statusBorder });
      if (dueCount > 0) chips.push({ label: 'DUE ' + dueCount, color: '#ff6b6b', borderColor: 'rgba(255,107,107,.35)' });
      if (runningCount > 0) chips.push({ label: 'RUNNING ' + runningCount, color: '#22d97a', borderColor: 'rgba(34,217,122,.35)' });
      if (paused) chips.push({ label: 'PAUSED', color: '#f59e0b', borderColor: 'rgba(245,158,11,.35)' });
      if (String(settings.test_mode || '0') === '1') chips.push({ label: 'TEST MODE', color: '#ffd978', borderColor: 'rgba(255,201,71,.35)' });
      h += W.chipRow(chips);

      h += W.statGrid([
        { label: 'Tracked', value: String(tracked) },
        { label: 'Running', value: String(runningCount), highlight: runningCount > 0 },
        { label: 'Due', value: String(dueCount), highlight: dueCount > 0 }
      ]);

      if (equipment.length) {
        h += '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px">';
        equipment.forEach(function(eq){
          var due = !!(eq.minor_due || eq.major_due || eq.due);
          var on = !!eq.on;
          var since = Number(eq.hours_since_service != null ? eq.hours_since_service : 0);
          var name = eq.name || ('Equipment ' + eq.idx);
          var sub = eq.io_name || eq.key || ('equipment_' + eq.idx);
          var border = due ? 'rgba(255,107,107,.28)' : (on ? 'rgba(34,217,122,.28)' : 'var(--line)');
          var bg = due ? 'rgba(255,107,107,.08)' : (on ? 'rgba(34,217,122,.06)' : 'rgba(255,255,255,.03)');
          h += '<div title="' + esc(name) + ' \u2014 ' + (due ? 'DUE' : (on ? 'ON' : 'OFF')) + '" style="border:1px solid ' + border + ';background:' + bg + ';border-radius:10px;padding:8px">';
          h += '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px"><strong style="font-size:11px">' + esc(name) + '</strong><span style="font-size:10px;font-weight:800;color:' + (due ? '#ff6b6b' : (on ? '#22d97a' : 'var(--muted2)')) + '">' + (due ? 'DUE' : (on ? 'ON' : 'OFF')) + '</span></div>';
          h += '<div style="font-size:10px;color:var(--muted2);margin-top:3px">' + esc(sub) + '</div>';
          h += '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">';
          h += '<span class="pill" style="font-size:10px">' + since.toFixed(0) + 'h since service</span>';
          if (Number(eq.minor_interval) > 0) h += '<span class="pill" style="font-size:10px">INT ' + Number(eq.minor_interval) + 'h</span>';
          h += '</div>';
          if (typeof canEngineerUI === 'function' && canEngineerUI() && typeof markMaintenanceServiced === 'function' && eq.idx != null) {
            h += '<button onclick="markMaintenanceServiced(' + inst.id + ',' + Number(eq.idx) + ',' + Number(eq.hours || 0) + ')" style="width:100%;margin-top:6px;padding:7px;border-radius:8px;border:1px solid ' + (due ? 'rgba(255,107,107,.3)' : 'var(--line2)') + ';background:' + (due ? 'rgba(255,107,107,.08)' : 'rgba(255,255,255,.03)') + ';color:' + (due ? '#ff6b6b' : 'var(--muted2)') + ';font-size:11px;font-weight:800;cursor:pointer">Mark serviced</button>';
          }
          h += '</div>';
        });
        h += '</div>';
      }

      if (typeof canEngineerUI === 'function' && canEngineerUI()) h += W.pauseBtn(inst.id, paused);

      return h;
    }).catch(function(e){
      return '<div style="color:var(--muted);font-size:12px;text-align:center;padding:12px">Error loading: '+esc(e.message)+'</div>';
    });
  }

  window.renderMaintenanceModule = renderMaintenance;

})();
